import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Access, hash, schema, transaction } from '../src/intake/access.ts';
import { chunkSize } from '../src/intake/storage.ts';
import { Intake, type Hooks } from '../src/intake/index.ts';
import { Uploads } from '../src/intake/uploads.ts';

const database = process.env.INTAKE_TEST_DATABASE_URL;

test('one-use OTP, resumable receipt, ownership, approval, pinned versions, expiry and revocation', { skip: !database }, async t => {
  const namespace = 'test_intake_' + randomUUID().replaceAll('-','');
  const pool = new Pool({ connectionString:database, options:'-c search_path=' + namespace, max:2 });
  await pool.query('CREATE SCHEMA ' + namespace);
  t.after(async () => {
    await pool.query('DROP SCHEMA ' + namespace + ' CASCADE');
    await pool.end();
  });
  await pool.query(schema);
  const lawyer = { id:'alex', name:'Alex Example', organization:'Example Firm', owner:'verified-line' };
  const env = { PUBLIC_URL:'https://example.invalid', INTAKE_SECRET:'x'.repeat(48),
    INTAKE_VERIFIED_LAWYERS_JSON:JSON.stringify([lawyer]), INTAKE_SCAN_URL:'https://scan.invalid', INTAKE_SCAN_TOKEN:'test' };
  const access = new Access(pool,env);
  const room = randomUUID();
  await pool.query("INSERT INTO intake_workspaces(owner,principal,request_id,shared_drive) VALUES('client','admin@workspace.invalid',$1,'shared')",[randomUUID()]);
  await pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned) VALUES($1,'client','matter','folder','shared',true)",[room]);
  const invite = await transaction(pool,db=>access.issue(db,room,'client'));
  const token = new URL(invite.url).hash.slice(1);
  let code = '';
  await access.challenge(token,async (owner,c) => { assert.equal(owner,'client'); code=c; });
  await assert.rejects(() => access.challenge(token,async () => {}));
  await assert.rejects(() => access.authenticate(token));
  await assert.rejects(() => access.verify(token,code === '11111111'?'22222222':'11111111'));
  const cookie = await access.verify(token,code);
  await assert.rejects(() => access.verify(token,code));
  const client = await access.authenticate(cookie);
  const first = Buffer.alloc(chunkSize,65), tail = Buffer.from('Z');
  const bytes = Buffer.concat([first,tail]);
  const calls:string[] = [];
  const intake = new Uploads(pool,{
    sendCode:async()=>{},status:async()=>({}),done:async()=>{},
    received:async(owner,matter,file)=>{calls.push([owner,matter,file.sha256].join(':'));},
  },env);
  // The byte allowance covers current receipts only.
  for(let i=0;i<4;i++) await pool.query(
    'INSERT INTO intake_receipts(id,room,name,size,mime,stage) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(),room,'discarded.txt',512*chunkSize,'text/plain',i%2?'discarded':'rejected']);
  const { id } = await intake.begin(client,{ name:'draft.txt', size:bytes.length });
  await assert.rejects(() => intake.chunk({...client,room:randomUUID()},id,0,first));
  await assert.rejects(() => intake.chunk(client,id,chunkSize,tail));
  await intake.chunk(client,id,0,first);
  await intake.chunk(client,id,0,first);
  await assert.rejects(() => intake.chunk(client,id,0,Buffer.alloc(chunkSize,66)));
  const partial = await intake.resume(client,id);
  assert.equal(partial.position,chunkSize);
  assert.deepEqual(partial.digests,[hash(first)]);
  await intake.chunk(client,id,chunkSize,tail);
  let clean = false;
  t.mock.method(globalThis,'fetch',async (_url:string | URL | Request,init:RequestInit={})=>{
    const data = Buffer.from(await new Response(init.body).arrayBuffer());
    assert.deepEqual(data,bytes);
    return Response.json(clean ? { clean:true, mime:'text/plain', sha256:hash(data), safeStructure:true, encrypted:false } : {});
  });
  const allocate = t.mock.method(intake.vault,'allocate',async ()=>'fake-id');
  t.mock.method(intake.vault,'transfer',async ()=>'fake-revision');
  await assert.rejects(() => intake.finish(client,id));
  assert.equal(allocate.mock.callCount(),0);
  clean=true;
  await intake.finish(client,id);
  await intake.finish(client,id);
  assert.deepEqual(calls,['client:matter:'+hash(bytes)]);
  assert.equal((await pool.query('SELECT 1 FROM intake_blocks')).rowCount,0);

  t.mock.method(intake.vault,'folder',async()=>client.folder);
  t.mock.method(intake.vault,'check',async()=> 'fake-revision');
  let sealed=false;
  intake.hooks.done=async(_,__,q)=>{
    // A competing begin must wait until the confirmation and its audit row commit.
    const other=await pool.connect();
    try {
      await assert.rejects(other.query('SELECT id FROM intake_rooms WHERE id=$1 FOR UPDATE NOWAIT',[room]), {code:'55P03'});
      assert.equal((await q.query('SELECT 1')).rowCount,1);
      sealed=true;
    }finally{other.release();}
  };
  await intake.done(client);
  assert.ok(sealed);
  const later=await intake.begin(client,{name:'next.txt',size:2});
  await assert.rejects(intake.done(client));
  await intake.chunk(client,later.id,0,Buffer.from('hi'));
  await pool.query("UPDATE intake_receipts SET stage='retry',drive_id='incomplete',transfer='encrypted' WHERE id=$1",[later.id]);
  await intake.discard(client,later.id);
  assert.equal((await pool.query('SELECT 1 FROM intake_blocks WHERE receipt=$1',[later.id])).rowCount,0);
  assert.equal((await pool.query("SELECT 1 FROM intake_receipts WHERE id=$1 AND drive_id='incomplete' AND transfer IS NULL AND stage='discarded'",[later.id])).rowCount,1);
  await assert.rejects(intake.discard(client,id));
  await intake.done(client);
  const request = { approved:true, hours:24, lawyer:lawyer.id, name:lawyer.name, organization:lawyer.organization,
    binding:access.lawyers(client.owner)[0].binding, files:[id] };
  await assert.rejects(() => access.approve(client,{...request,binding:'changed'}));
  await assert.rejects(() => access.approve(client,{...request,approved:false}));
  await assert.rejects(() => access.approve(client,{...request,files:[randomUUID()]}));
  const grant = await access.approve(client,request);
  const link = new URL(grant.url).hash.slice(1);
  await access.challenge(link,async(owner,c)=>{ assert.equal(owner,lawyer.owner);code=c; });
  const secondCookie = await access.verify(link,code);
  const recipient = await access.authenticate(secondCookie);
  await assert.rejects(() => access.approve(recipient,request));
  await assert.rejects(() => intake.shared(recipient,randomUUID()));
  await assert.rejects(() => intake.shared({...recipient,room:randomUUID()},id));
  const download = t.mock.method(intake.vault,'download',async (file: { revision: string }) => {
    assert.equal(file.revision,'fake-revision');
    return new ReadableStream<Uint8Array>();
  });
  await assert.rejects(intake.download('someone-else','matter','fake-id'));
  await assert.rejects(intake.download('client','another-matter','fake-id'));
  assert.equal(download.mock.callCount(),0);
  await intake.shared(recipient,id);
  assert.equal(download.mock.callCount(),1);
  await transaction(pool,db=>access.invalidate(db,room,grant.id));
  await assert.rejects(() => access.authenticate(secondCookie));
  await assert.rejects(() => access.challenge(link,async()=>{}));
  assert.equal((await pool.query("SELECT 1 FROM intake_audit WHERE event='download_denied'")).rowCount,1);
  await pool.query("UPDATE intake_passes SET expires=now()-interval '1 second' WHERE id=$1",[client.id]);
  await assert.rejects(() => access.authenticate(cookie));
});

test('separate tester drives survive lost acknowledgements, overlapping invites and repeated matters', {skip:!database}, async t=>{
  const namespace = 'test_workspaces_' + randomUUID().replaceAll('-','');
  const pool = new Pool({connectionString:database,options:'-c search_path=' + namespace,max:4});
  await pool.query('CREATE SCHEMA ' + namespace);
  t.after(async()=>{
    await pool.query('DROP SCHEMA ' + namespace + ' CASCADE');
    await pool.end();
  });
  const email='admin@workspace.invalid';
  const env = {PUBLIC_URL:'https://example.invalid',INTAKE_SECRET:'x'.repeat(48),INTAKE_DRIVE_ADMINS:email,
    INTAKE_DRIVE_OAUTH_JSON:JSON.stringify({email,client_id:'client',client_secret:'placeholder',refresh_token:'refresh'})};
  const intake = new Intake(pool,{} as Hooks,env);
  await intake.migrate();
  await intake.migrate();
  const drives = new Map<string,{name:string;id:string}>();
  const folders = new Map<string,{id:string;parents:string[];mimeType:string}>();
  let loseDrive=true, loseFolder=true, injected=false;
  const requests:string[]=[];
  t.mock.method(globalThis,'fetch',async (input:string|URL|Request,init:RequestInit={})=>{
    const url=new URL(String(input));
    if(url.pathname==='/token') {
      assert.equal((init.body as URLSearchParams).get('grant_type'),'refresh_token');
      return Response.json({access_token:'synthetic',expires_in:3600});
    }
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer synthetic');
    if(url.pathname.endsWith('/about'))return Response.json({user:{emailAddress:email}});
    assert.equal(url.searchParams.has('useDomainAdminAccess'),false);
    const path=url.pathname.slice('/drive/v3/'.length);
    if(path==='drives'&&init.method==='POST'){
      const key=url.searchParams.get('requestId')!;
      const body=JSON.parse(String(init.body));
      assert.deepEqual(body,{name:'Intake '+key});
      requests.push(key);
      if(drives.has(key))return new Response(null,{status:409});
      drives.set(key,{name:body.name,id:'workspace-'+drives.size});
      if(loseDrive){loseDrive=false;throw Error('lost drive response');}
      return Response.json(drives.get(key));
    }
    if(path==='drives')return Response.json({drives:[...drives.values()]});
    if(path.endsWith('/permissions'))return Response.json({permissions:[
      {type:'user',emailAddress:email,role:'organizer'},...(injected?[{type:'domain'}]:[])
    ]});
    if(path==='files/generateIds')return Response.json({ids:[randomUUID()]});
    if(path==='files'&&init.method==='POST'){
      const body=JSON.parse(String(init.body));
      if(folders.has(body.id))return new Response(null,{status:409});
      folders.set(body.id,body);
      if(loseFolder){loseFolder=false;throw Error('lost folder response');}
      return Response.json({id:body.id});
    }
    const folder=folders.get(path.split('/')[1]);
    assert.ok(folder);
    return Response.json({...folder,driveId:folder.parents[0],trashed:false});
  });
  await assert.rejects(intake.invite('tester-one','matter-a'),/lost drive response/);
  await assert.rejects(intake.invite('tester-one','matter-a'),/lost folder response/);
  assert.equal(requests[0],requests[1]);
  assert.equal((await pool.query('SELECT 1 FROM intake_passes')).rowCount,0);
  const urls=await Promise.all([
    intake.invite('tester-one','matter-a'),intake.invite('tester-one','matter-a'),
    intake.invite('tester-two','matter-a'),intake.invite('tester-two','matter-b')
  ]);
  assert.equal(new Set(urls).size,4);
  assert.equal(drives.size,2);
  assert.equal(requests.length,3);
  assert.equal(folders.size,3);
  const {rows}=await pool.query('SELECT * FROM intake_rooms ORDER BY owner,matter');
  assert.equal(rows.length,3);
  assert.notEqual(rows[0].shared_drive,rows[1].shared_drive);
  assert.equal(rows[1].shared_drive,rows[2].shared_drive);
  for(const row of rows)assert.deepEqual(folders.get(row.folder)?.parents,[row.shared_drive]);
  assert.equal((await pool.query('SELECT 1 FROM intake_passes WHERE revoked IS NULL')).rowCount,3);
  injected=true;
  await assert.rejects(intake.invite('tester-one','matter-a'),/storage unavailable/);
  assert.equal(drives.size,2);
  assert.equal((await pool.query('SELECT 1 FROM intake_passes WHERE revoked IS NULL')).rowCount,3);
});
