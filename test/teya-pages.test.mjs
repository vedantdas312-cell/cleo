import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {serve} from '../pages/worker.mjs';
import {__run} from '../config/show_teya_card.mjs';
import {routeVisual} from '../src/review/cards.ts';
import {renderGuide,cardPolicy} from '../src/review/card-layout.ts';
import {target} from '../scripts/deploy-maritime.mjs';

const site='https://pages.teyalaw.com',dm={channel:'imessage',isDirect:true};
const token='a'.repeat(43), walk='/walk/'+token;
const req=(path,init)=>new Request(site+path,init);
const page=(html,policy=cardPolicy('lawyer'),headers={})=>new Response(html,{headers:{
  'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy,...headers
}});

test('public cards default to a preview link and retain that fallback with Vault',async()=>{
  for(const topic of ['lawyer','payment','upload']){
    const web=await __run({topic});
    assert.equal(web.presentation,undefined);
    assert.equal(web.web_url,site+'/cards/'+topic);
    const vault=await __run({topic,delivery:'vault'});
    assert.equal(web.web_url,vault.web_url);
    assert.equal(vault.presentation.url,target.origin+'/cards/'+topic);
    const html=renderGuide(topic);
    const r=await serve(new Request(web.web_url),{PREVIEWS:{fetch(request){
      assert.equal(request.url,site+'/'+topic+'.json');
      return Response.json({html,policy:cardPolicy(topic)});
    }}},()=>assert.fail('Public cards should work with the origin offline'));
    const text=await r.text();
    assert.ok(text.includes('content="'+site+'/'+topic+'.png"'));
    assert.equal(text.replace(/<meta property="og:[^>]+>/g,''),html);
    assert.equal(r.headers.get('Content-Security-Policy'),cardPolicy(topic));
  }
  await assert.rejects(__run({topic:'../files'}));
});
test('four preview images are 1200 by 630, served without forwarding cookies',async()=>{
  for(const key of ['payment','lawyer','review','upload']){
    const path='/'+key+'.png';
    const out=await serve(req(path,{headers:{cookie:'secret=value'}}),{PREVIEWS:{fetch(request){
      assert.equal(request.headers.get('cookie'),null);
      assert.equal(request.url,site+path);
      return new Response(readFileSync('pages/previews'+path));
    }}});
    const bytes=Buffer.from(await out.arrayBuffer());
    assert.equal(bytes.readUInt32BE(16),1200);assert.equal(bytes.readUInt32BE(20),630);
  }
});
test('only approved direct visuals receive branded URLs, with code outside the URL',()=>{
  for(const path of [walk,'/cards/upload','/cards/'+token]){
    const card={presentation:{url:target.origin+path,type:'app'},unlock_code:'12345678'};
    const web=routeVisual(card,target.origin,'web',dm);
    assert.equal(web.web_url,site+path);assert.equal(web.unlock_code,path===walk?card.unlock_code:undefined);
    if(path==='/cards/upload')assert.match(web.delivery_instruction,/Checklist.*Never call this an upload link.*No code/);
    if(path==='/cards/'+token)assert.match(web.delivery_instruction,/progress snapshot now.*No code/);
    assert.equal(web.presentation,undefined);
    assert.equal(routeVisual(card,target.origin,undefined,dm).web_url,web.web_url);
    const native=routeVisual(card,target.origin,'vault',dm);
    assert.equal(native.presentation,card.presentation);assert.equal(native.web_url,web.web_url);
    for(const ch of [null,{...dm,isDirect:false},{...dm,channel:'sms'}])
      assert.equal(routeVisual(card,target.origin,'web',ch),card);
    for(const item of [{...card,approval_input:{}},{...card,error:true},{presentation:{type:'app',url:'https://other.invalid'+path}},{presentation:{type:'app',url:target.origin+'/tools/approve_review_action'}}])
      assert.equal(routeVisual(item,target.origin,'web',dm),item);
  }
});
test('crawler reads never submit a form, set cookies, or expose a token in the preview',async()=>{
  for (const method of ['GET','HEAD']){
    const out=await serve(req(walk,{method,headers:{Authorization:'secret'}}),{},(url,init)=>{
      assert.equal(url,target.origin+walk);assert.equal(init.method,'GET');
      assert.equal(init.body,undefined);assert.equal(init.headers.has('authorization'),false);
      return page('<head></head>Enter your code',undefined,{'set-cookie':'other=1'});
    });
    assert.equal(out.headers.get('set-cookie'),null);
    assert.match(out.headers.get('cache-control'),/no-store/);
    const text=await out.text();
    assert.ok(!text.includes(token));
    if(method==='HEAD')assert.equal(text,'');
    else assert.match(text,/review\.png/);
  }
});
test('only an ordinary same-browser walk view forwards a bounded device grant',async()=>{
  const device='__Host-teya-device='+'d'.repeat(43);
  const card='__Host-teya-'+'e'.repeat(20)+'='+token;
  const cookie='other=secret; '+device+'; '+card;
  const check=async(path,init,expected)=>{
    await serve(req(path,{...init,headers:{cookie,...init?.headers}}),{},(url,upstream)=>{
      assert.equal(upstream.headers.get('cookie'),expected);
      return page('<head></head>Enter your code');
    });
  };
  await check(walk,{},device+'; '+card);
  await check(walk,{method:'HEAD'},null);
  await check(walk,{headers:{'Sec-Purpose':'preview'}},null);
  await check(walk,{headers:{'User-Agent':'Applebot'}},null);
  await check('/cards/'+token,{},null);
  await check('/examples/'+token,{},null);
});
test('only same-origin private forms and scoped unlock cookies can reach the card handler',async()=>{
  const cookie='__Host-teya-'+'e'.repeat(20)+'='+token;
  const form=(body,origin=site)=>({method:'POST',body,headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded',cookie:'unrelated=secret; '+cookie}});
  const deny=()=>assert.fail('unexpected upstream call');
  for(const path of ['/tools/open_review','/health','/cards/../speech/a','/walk/invalid',walk+'?code=x','/cards/lawyer%2F..'])
    assert.equal((await serve(req(path),{},deny)).status,404);
  assert.equal((await serve(req(walk,form('request=intro','https://other.invalid')),{},deny)).status,403);
  assert.equal((await serve(req('/cards/lawyer',form('request=intro')),{},deny)).status,403);
  assert.equal((await serve(req(walk,form('request=approve')),{},deny)).status,400);
  assert.equal((await serve(req(walk,form('x'.repeat(102))),{},deny)).status,413);
  assert.equal((await serve(req(walk,form('request=intro')),{},deny)).status,400);
  {
    const body='pin=12345678';
    const out=await serve(req(walk,form(body)),{},(url,init)=>{
      assert.equal(url,target.origin+walk);assert.equal(init.method,'POST');
      assert.equal(init.headers.get('origin'),target.origin);
      assert.equal(init.headers.get('cookie'),cookie);assert.equal(init.body,body);
      return page('<head></head>',undefined,{'set-cookie':cookie+'; Max-Age=900; Path=/; HttpOnly; Secure; SameSite=Strict'});
    });
    assert.match(out.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
  }
});

test('unexpected preview data and malformed session cookies fail closed',async()=>{
  const noisy=await serve(req(walk),{},()=>page('<HEAD><meta property="og:title" content="private"></HEAD>'));
  assert.equal(noisy.status,502);
  const form=req(walk,{method:'POST',body:'pin=12345678',headers:{Origin:site,'Content-Type':'application/x-www-form-urlencoded'}});
  const out=await serve(form,{},()=>page('<HEAD lang="en"></HEAD>',undefined,{'set-cookie':'__Host-teya-secret=value; Path=/'}));
  assert.equal(out.headers.has('set-cookie'),false);
  assert.match(await out.text(),/review.png/);
});

test('approval proxy isolates the browser, caps requests and strips credentials',async()=>{
  const {approvalPage}=await import('../src/review/approval-page.ts');
  const {html,policy}=approvalPage();
  const out=await serve(req('/approve'),{},()=>page(html,policy));
  assert.match(out.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(out.headers.get('cache-control'),/no-store/);
  assert.equal(await out.text(),html);
  assert.doesNotMatch(html,/founder@example|passkey|drive.google.com\/drive\/folders\/folder/);
  const post=(body,origin=site)=>req('/approve',{method:'POST',body,headers:{'Content-Type':'application/json',origin,Cookie:'secret',Authorization:'secret'}});
  const deny=()=>assert.fail('unexpected forwarding');
  assert.equal((await serve(post('{}','https://other.invalid'),{},deny)).status,403);
  assert.equal((await serve(post('z'.repeat(32769)),{},deny)).status,413);
  assert.equal((await serve(req('/approve?token=bad'),{},deny)).status,404);
  const response=await serve(post('{}'),{},(url,init)=>{
    assert.equal(url,target.origin+'/approve');
    assert.deepEqual(Object.fromEntries(init.headers),{'content-type':'application/json',origin:site});
    return Response.json({ok:true});
  });
  assert.deepEqual(await response.json(),{ok:true});
});

test('the private card forwards only its own pinned secure device cookie on same-origin POST',async()=>{
  const token='__Host-teya-device='+'a'.repeat(43);
  const cookie=token+'; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict';
  const post=()=>req('/approve',{method:'POST',headers:{Origin:site,'Content-Type':'application/json',Cookie:'other=test; '+token},body:'{}'});
  for(const value of [cookie,'other=unsafe',token+'; Path=/']){
    const response=await serve(post(),{},(_,init)=>{
      assert.equal(init.headers.get('Cookie'),token);
      return Response.json({locked:true},{headers:{'Set-Cookie':value}});
    });
    assert.equal(response.headers.get('Set-Cookie'),value===cookie?cookie:null);
  }
});
