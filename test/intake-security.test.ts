import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { createServer } from 'node:http';
import type { Pool } from 'pg';
import { Intake, type Hooks } from '../src/intake/index.ts';
import { hash, uuid } from '../src/intake/access.ts';
import { metadata } from '../src/intake/uploads.ts';
import { chunkSize, Rejected, scan, secureOrigin, Vault } from '../src/intake/storage.ts';

const origin = 'https://cleo.invalid';
const env = { PUBLIC_URL: origin, INTAKE_SECRET: 's'.repeat(48), INTAKE_SCAN_URL: 'https://scanner.invalid/check', INTAKE_SCAN_TOKEN: 'synthetic' };

test('only same-origin intake POSTs reach the database and invitation stays in fragment', async t => {
  let calls = 0;
  const pool = { query: async () => { calls++; throw Error('private database details'); } } as unknown as Pool;
  const intake = new Intake(pool,{} as Hooks,env);
  const server = createServer(async (req,res) => {
    if (!await intake.handle(req,res,new URL(req.url!,origin))) res.writeHead(418).end();
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port;
  const res = await fetch(base + '/intake#synthetic');
  const html = await res.text();
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control')!,/no-store/);
  assert.equal(res.headers.get('referrer-policy'),'no-referrer');
  const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers.get('content-security-policy')!)?.[1];
  assert.ok(nonce && html.includes('<script nonce="' + nonce + '">'));
  assert.doesNotMatch(html,/synthetic|innerHTML|document\.cookie|localStorage|sessionStorage/);
  assert.match(html,/history\.replaceState/);
  new Script(html.split('<script nonce="')[1].split('">').slice(1).join('">').split('</script>')[0]);
  assert.equal((await fetch(base + '/intake-other')).status,418);
  assert.equal((await fetch(base + '/intake?token=x')).status,400);
  const cookie = '__Host-cleo-intake=' + 'x'.repeat(43);
  const post = (origin: string, value: string) => fetch(base + '/intake/status',{ method: 'POST',headers: { origin, cookie: value } });
  assert.equal((await post('https://elsewhere.invalid',cookie)).status,403);
  assert.equal((await post(origin,'')).status,401);
  assert.equal(calls,0);
  const failure = await post(origin,cookie);
  assert.equal(failure.status,503);
  assert.doesNotMatch(await failure.text(),/private database details/);
  assert.equal(calls,1);
});

test('reject unsafe names, unexpected types, oversized files and non-HTTPS invitations', () => {
  for (const name of ['../foo.pdf','a\\a.pdf','file\n.pdf','a\u202edoc.pdf','file.html','file.priv','<b>.pdf','.pdf','pdf','file.ctor','a\ud800.pdf']) {
    assert.throws(() => metadata(name,9),name);
  }
  for (const size of [0,-1,'1',NaN,1.1,512*chunkSize+1]) assert.throws(() => metadata('a.pdf',size));
  assert.equal(metadata('Contract.PDF',1).mime,'application/pdf');
  assert.throws(() => uuid(['uuid']));
  for (const url of ['http://cleo.invalid','https://user@cleo.invalid','https://cleo.invalid/?key=123']) assert.throws(() => secureOrigin(url));
});

test('scanner must attest to exact bytes, file type and safe structure with no encryption', async t => {
  const bytes = Buffer.from('synthetic sample');
  const file = { id: '1', ...metadata('memo.txt',bytes.length) };
  const clean = { sha256: hash(bytes), mime: file.mime, encrypted: false, safeStructure: true, clean: true };
  let reply: unknown = clean;
  const mock = t.mock.method(globalThis,'fetch',async (url: string | URL | Request, init: RequestInit = {}) => {
    assert.ok(url instanceof URL);
    assert.equal(url.href,env.INTAKE_SCAN_URL);
    assert.equal(init.redirect,'error');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic');
    assert.deepEqual(Buffer.from(await new Response(init.body).arrayBuffer()),bytes);
    return Response.json(reply);
  });
  const attempt = () => scan(env,file,async () => bytes);
  await assert.rejects(() => scan({},file,async () => bytes));
  assert.equal(mock.mock.callCount(),0);
  assert.equal(await attempt(),clean.sha256);
  for (const change of [{ clean:false },{ safeStructure:false },{ encrypted:true },{ mime:'text/html' }]) {
    reply = { ...clean,...change };
    await assert.rejects(attempt,Rejected);
  }
  for (reply of [null,{}, { ...clean,sha256:hash('wrong') },{ ...clean,clean:1 },{ ...clean,safeStructure:undefined }]) {
    await assert.rejects(attempt);
  }
});

const email = 'admin@workspace.invalid';
const driveEnv = { ...env, INTAKE_DRIVE_ADMINS:email, INTAKE_DRIVE_OAUTH_JSON:
  JSON.stringify({client_id:'client',client_secret:'dummy',refresh_token:'placeholder',email}) };

test('Drive refuses link sharing and never sends authorization to a redirected host', async t => {
  const vault = new Vault(driveEnv);
  Object.assign(vault,{ access:{ token:'synthetic',email,until:Date.now()+60_000 } });
  const mock = t.mock.method(globalThis,'fetch',async (url: string | URL | Request, init: RequestInit = {}) => {
    assert.ok(url instanceof URL);
    assert.equal(url.origin,'https://www.googleapis.com');
    assert.equal(init.redirect,'manual');
    return url.pathname.endsWith('/permissions') ? Response.json({ permissions:[{ type:'anyone' }] })
      : Response.json({ id:'root', driveId:'shared', trashed:false, mimeType:'application/vnd.google-apps.folder' });
  });
  await assert.rejects(() => vault.folder('shared','folder'));
  assert.equal(mock.mock.callCount(),1);
  mock.mock.mockImplementation(async () => Response.redirect('https://elsewhere.invalid/'));
  await assert.rejects(() => vault.folder('shared','folder'));
  assert.equal(mock.mock.callCount(),2);
});

test('resuming Drive transfer probes acknowledged offset and verifies the pinned revision', async t => {
  const vault = new Vault(driveEnv);
  const bytes = Buffer.concat([Buffer.alloc(chunkSize,65),Buffer.from('Z')]);
  const file = { id:'receipt',driveId:'drive',sharedDrive:'shared',folder:'folder',sha256:hash(bytes),...metadata('demo.txt',bytes.length) };
  const uri = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=test-session';
  Object.assign(vault,{access:{token:'synthetic',email,until:Date.now()+60_000}});
  t.mock.method(vault,'folder',async ()=>'folder');
  let attempts = 0, sealed = '', complete = false;
  t.mock.method(vault,'check',async ()=>complete ? 'revision' : null);
  t.mock.method(globalThis,'fetch',async (url:string | URL | Request,init:RequestInit={})=>{
    assert.ok(url instanceof URL);
    if(init.method==='POST'){
      assert.equal(url.searchParams.get('keepRevisionForever'),'true');
      attempts++;
      return new Response(null,{headers:{Location:uri}});
    }
    assert.equal(url.href,uri);
    const range = new Headers(init.headers).get('Content-Range');
    if(range==='bytes 0-1048575/1048577') throw Error('simulated lost acknowledgement');
    if(range==='bytes */1048577') return new Response(null,{status:308,headers:{Range:'bytes=0-1048575'}});
    assert.equal(range,'bytes 1048576-1048576/1048577');
    assert.equal(await new Response(init.body).text(),'Z');
    complete=true;
    return new Response(null);
  });
  const transfer = () => vault.transfer(file,async pos=>bytes.subarray(pos,pos+chunkSize),sealed,async token=>{sealed=token;});
  await assert.rejects(transfer,/lost acknowledgement/);
  assert.ok(sealed && !Buffer.from(sealed,'base64').toString().includes('test-session'));
  assert.equal(await transfer(),'revision');
  assert.equal(attempts,1);
});

test('Drive refuses mismatched OAuth identity before provisioning or listing any workspace',async t=>{
  const vault = new Vault(driveEnv);
  const calls:string[] = [];
  t.mock.method(globalThis,'fetch',async (input:string | URL | Request,init:RequestInit={})=>{
    const url = new URL(String(input));
    calls.push(url.pathname);
    assert.equal(init.redirect,'error');
    if(url.pathname==='/token') return Response.json({access_token:'synthetic',expires_in:3600});
    return Response.json({user:{emailAddress:'other@example.invalid'}});
  });
  await assert.rejects(vault.createDrive('a'.repeat(36)),/storage unavailable/);
  assert.deepEqual(calls,['/token','/drive/v3/about']);
  await assert.rejects(new Vault({...driveEnv,INTAKE_DRIVE_ADMINS:'someone@example.invalid'}).allocate(),/storage unavailable/);
  assert.equal(calls.length,2);
});

test('Drive recovery blocks ambiguous names and never downloads moved folders or files',async t=>{
  const vault = new Vault(driveEnv);
  Object.assign(vault,{access:{email,token:'synthetic',until:Date.now()+60_000}});
  const requestId='1'.repeat(36);
  const name='Intake '+requestId;
  let wrongFolder=true, downloaded=false;
  t.mock.method(globalThis,'fetch',async (input:string | URL | Request,init:RequestInit={})=>{
    const url = new URL(String(input));
    if(url.pathname.endsWith('/drives')) return init.method==='POST' ? new Response(null,{status:409})
      : Response.json({drives:[{id:'one',name},{id:'two',name}]});
    if(url.pathname.endsWith('/permissions')) return Response.json({permissions:[{type:'user',emailAddress:email,role:'organizer'}]});
    if(url.pathname.endsWith('/folder')) return Response.json({id:'folder',driveId:'shared',trashed:false,
      mimeType:'application/vnd.google-apps.folder',parents:[wrongFolder?'other':'shared']});
    if(url.pathname.endsWith('/section')) return Response.json({id:'section',driveId:'shared',trashed:false,
      mimeType:'application/vnd.google-apps.folder',parents:['another-matter']});
    if(url.pathname.endsWith('/file')) return Response.json({id:'file',driveId:'other',trashed:false,parents:['folder'],
      size:20,sha256Checksum:'digest',headRevisionId:'head'});
    downloaded=true;
    return new Response('private');
  });
  await assert.rejects(vault.createDrive(requestId),/storage unavailable/);
  const file={driveId:'file',sharedDrive:'shared',folder:'folder',revision:'head',size:20,sha256:'digest'};
  await assert.rejects(vault.download(file),/storage unavailable/);
  wrongFolder=false;
  await assert.rejects(vault.download({...file,folder:'section',matterFolder:'folder'}),/storage unavailable/);
  await assert.rejects(vault.download(file),/storage unavailable/);
  assert.equal(downloaded,false);
});
