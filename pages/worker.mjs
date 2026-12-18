// Allow only Teya cards, walkthroughs and the isolated approval endpoint.
const site = 'https://pages.teyalaw.com';
const server = 'https://b259077e-1eff-426b-8f36-2289b6f445e2.mtm.sh';
const titles = {
  lawyer: 'Jesse Strauss',
  payment: 'What changes when “shall” becomes “may”?',
  upload: 'Your upload checklist',
  review: 'Your private review'
};
const privacy = {
  'Cache-Control': 'private, no-store, no-transform',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff'
};
const reject = (status = 404) => new Response('This page is unavailable. Ask Teya in Messages.', {status, headers: privacy});

export async function serve(request, env, load = fetch) {
  const url = new URL(request.url);
  const { pathname } = url;
  if (url.origin !== site || url.search || url.hash) return reject();
  const post = request.method === 'POST';
  if (!post && !['GET','HEAD'].includes(request.method)) return reject(405);
  if (!post && /^\/(lawyer|payment|upload|review)\.png$/.test(pathname)) {
    return env.PREVIEWS.fetch(new Request(url, {method:request.method}));
  }
  if (pathname === '/approve') {
    const headers = new Headers();
    let body;
    if (post) {
      if (request.headers.get('Origin') !== site || request.headers.get('Content-Type') !== 'application/json') return reject(403);
      const reader = request.body?.getReader();
      if (!reader) return reject(400);
      const bytes = new Uint8Array(32768);
      let offset = 0;
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        if (offset+value.length > bytes.length) { await reader.cancel(); return reject(413); }
        bytes.set(value,offset); offset += value.length;
      }
      body = bytes.slice(0,offset);
      const device=request.headers.get('Cookie')?.split(/;\s*/).find(c=>/^__Host-teya-device=[\w-]{43}$/.test(c));
      if(device)headers.set('Cookie',device);
      headers.set('Origin',site);
      headers.set('Content-Type','application/json');
    }
    const result = await load(server+pathname,{method:post?'POST':'GET',headers,body,redirect:'manual',cache:'no-store'});
    const type = post?'application/json':'text/html';
    if (!result.ok || !result.headers.get('Content-Type')?.startsWith(type)) return reject(result.status===403?403:502);
    const out = new Headers({...privacy,'Content-Type':type+'; charset=utf-8','Cross-Origin-Opener-Policy':'same-origin-allow-popups'});
    const cookie=result.headers.get('Set-Cookie');
    if(post&&cookie&&/^__Host-teya-device=[\w-]{43}; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Strict$/.test(cookie))
      out.set('Set-Cookie',cookie);
    if (!post) {
      const policy = result.headers.get('Content-Security-Policy');
      if (!policy?.includes("frame-ancestors 'none'")) return reject(502);
      out.set('Content-Security-Policy',policy);
      out.set('Referrer-Policy','strict-origin');
    }
    return new Response(request.method==='HEAD'?null:result.body,{headers:out});
  }
  // A separate capability namespace. Never forward cookies, user text, or
  // review PINs here. Only the server can choose what the voice reads.
  const instant = /^\/examples\/[A-Za-z0-9_-]{43}(\/narration)?$/.exec(pathname);
  const privateAudio = /^\/walk\/([A-Za-z0-9_-]{43})\/narration$/.exec(pathname);
  if (instant?.[1] || privateAudio) {
    // A non-billable release probe, independent of backend health and token validity.
    if (request.method==='HEAD') return new Response(null,{status:405,headers:{...privacy,'X-Teya-Board':'cues-0-5'}});
    if (!post) return reject(405);
    if (request.headers.get('Origin') !== site || request.headers.get('Content-Type') !== 'application/json') return reject(403);
    const reader = request.body?.getReader();
    if (!reader) return reject(400);
    let body = '';
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (body.length + value.length > 32) { await reader.cancel(); return reject(413); }
      body += String.fromCharCode(...value);
    }
    if (!/^\{"cue":[0-5]\}$/.test(body)) return reject(400);
    const cueHeaders = {Origin:site,'Content-Type':'application/json'};
    if (privateAudio) {
      // Only this walkthrough's own unlock cookie may cross the gateway.
      const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(privateAudio[1]));
      const key = '__Host-teya-' + Array.from(new Uint8Array(hash).slice(0,10),b=>b.toString(16).padStart(2,'0')).join('') + '=';
      const cookie = (request.headers.get('Cookie') || '').split(/;\s*/).find(c=>c.startsWith(key));
      if (!cookie || !/^[\w-]{43}$/.test(cookie.slice(key.length))) return reject(403);
      cueHeaders.Cookie = cookie;
      cueHeaders.Origin = server;
    }
    const audio = await load(server + pathname, {
      method:'POST', headers:cueHeaders, body,
      redirect:'manual', cache:'no-store'
    });
    if (audio.status !== 200 || audio.headers.get('Content-Type') !== 'audio/wav')
      return reject([400,403,404,410,429,503].includes(audio.status) ? audio.status : 502);
    return new Response(audio.body, {headers:{...privacy, 'Content-Type':'audio/wav'}});
  }
  if (instant && post) return reject(405);
  const walk = /^\/walk\/[A-Za-z0-9_-]{43}$/.test(pathname);
  if (!instant && !walk && !/^\/cards\/(lawyer|payment|upload|[A-Za-z0-9_-]{43})$/.test(pathname)) return reject();
  const headers = new Headers();
  const purpose = ['Sec-Purpose','Purpose','X-Purpose','X-Moz'].map(name => request.headers.get(name)).join(' ');
  const unfurl = /preview/i.test(purpose) || (/prefetch/i.test(purpose) && !/prerender/i.test(purpose))
    || /bot\b|crawler|spider|facebookexternalhit|linkpreview/i.test(request.headers.get('User-Agent') || '');
  // Never send Cloudflare cookies, credentials or identity headers upstream.
  if (walk && request.method !== 'HEAD' && !unfurl) {
    const cookie = (request.headers.get('Cookie') || '').split(/;\s*/)
      .filter(c => /^__Host-teya-[0-9a-f]{20}=[\w-]{43}$/.test(c)
        || (request.method === 'GET' && /^__Host-teya-device=[\w-]{43}$/.test(c))).join('; ');
    if (cookie) headers.set('Cookie', cookie);
  }
  let body;
  if (post) {
    if (!walk || request.headers.get('Origin') !== site ||
        request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return reject(403);
    if (Number(request.headers.get('content-length')) > 100) return reject(413);
    const reader = request.body?.getReader();
    if (!reader) return reject(400);
    const decoder = new TextDecoder();
    body = '';
    for (let size = 0;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 100) { await reader.cancel(); return reject(413); }
      body += decoder.decode(value);
    }
    if (!/^pin=\d{8}$/.test(body)) return reject(400);
    // Keep the backend's same-origin form rule after verifying the browser's real Origin above.
    headers.set('Origin', server);
    headers.set('Content-Type','application/x-www-form-urlencoded');
  }
  const topic = pathname.match(/^\/cards\/(lawyer|payment|upload)$/)?.[1];
  // Public profiles and examples are compiled from the same renderer as Vault.
  // Expiring snapshots and private walkthroughs always require a live origin.
  let upstream;
  if (topic) {
    const asset = await env.PREVIEWS.fetch(new Request(site+'/'+topic+'.json'));
    if (!asset.ok) return reject(502);
    const {html,policy} = await asset.json();
    upstream = new Response(html,{headers:{'Content-Type':'text/html','Content-Security-Policy':policy}});
  } else {
    upstream = await load(server + pathname, {
      method:post ? 'POST' : 'GET', headers, body, redirect:'manual', cache:'no-store'
    });
  }
  if (instant && upstream.status === 410) return reject(410);
  const policy = upstream.headers.get('Content-Security-Policy');
  if ((!upstream.ok && ![403,410,503].includes(upstream.status)) || !policy || !upstream.headers.get('Content-Type')?.startsWith('text/html')) {
    return reject(upstream.status >= 400 ? upstream.status : 502);
  }
  const out = new Headers({...privacy, 'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy});
  const session = upstream.headers.get('Set-Cookie');
  if (post && session && /^__Host-teya-[0-9a-f]{20}=[\w-]{43}; Max-Age=900; Path=\/; HttpOnly; Secure; SameSite=Strict$/.test(session)) {
    out.set('Set-Cookie',session);
  }
  // Only public, pre-rendered artwork. Never include a client, PIN, token or finding in metadata.
  const key = topic || 'review';
  const title = instant ? 'Teya · Illustrative example' : titles[key];
  // A preview renderer may run JS in a focused, visible web view. Pass only
  // a boolean to the player, never the incoming headers or identity.
  const preview = instant && unfurl;
  const meta = (preview ? '<meta name="teya-preview" content="1">' : '') +
    '<meta property="og:site_name" content="Teya"><meta property="og:title" content="'+title+
    '"><meta property="og:image" content="'+site+'/'+key+'.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">';
  let html = null;
  if (request.method !== 'HEAD') {
    const source = await upstream.text();
    // The renderer owns the HTML. Fail closed if it starts emitting its own preview data.
    const head = source.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
    if (!head || /<meta\b[^>]*(?:property\s*=|description|twitter:)/i.test(head[1])) return reject(502);
    html = source.replace(/<head\b[^>]*>/i, tag => tag + meta);
  }
  return new Response(html, {status:upstream.status,headers:out});
}
export default { async fetch(request,env) {
  try { return await serve(request,env); } catch { return reject(502); }
}};
