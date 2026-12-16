import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Access, hash, schema, transaction } from '../src/intake/access.ts';
import { initializeSections } from '../src/intake/workspace.ts';
import { listGenerated, publish } from '../src/intake/matter-files.ts';
import { chunkSize, Vault, type Stored, type ReadBlock } from '../src/intake/storage.ts';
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
  await pool.query("INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'client','client-folder',true)",[room]);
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
  t.mock.method(intake.vault,'transfer',async (file:Omit<Stored,'revision'>)=>{
    assert.equal(file.folder,'client-folder');
    assert.equal(file.matterFolder,'folder');
    return 'fake-revision';
  });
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
  const download = t.mock.method(intake.vault,'download',async (file: Stored) => {
    assert.equal(file.revision,'fake-revision');
    assert.equal(file.folder,'client-folder');
    assert.equal(file.matterFolder,'folder');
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
  const folders = new Map<string,{id:string;parents:string[];mimeType:string;name:string}>();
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
    return Response.json({...folder,driveId:folders.get(folder.parents[0])?.parents[0]??folder.parents[0],trashed:false});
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
  assert.equal(folders.size,12);
  const {rows}=await pool.query('SELECT * FROM intake_rooms ORDER BY owner,matter');
  assert.equal(rows.length,3);
  assert.notEqual(rows[0].shared_drive,rows[1].shared_drive);
  assert.equal(rows[1].shared_drive,rows[2].shared_drive);
  for(const row of rows){
    assert.deepEqual(folders.get(row.folder)?.parents,[row.shared_drive]);
    const sections=[...folders.values()].filter(f=>f.parents[0]===row.folder);
    assert.deepEqual(sections.map(f=>f.name).sort(),['01 Client Documents','02 Cleo Review & Findings','03 Drafts & Revisions']);
  }
  assert.equal((await pool.query('SELECT 1 FROM intake_passes WHERE revoked IS NULL')).rowCount,3);
  const legacy=randomUUID();
  await pool.query(`INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned)
    VALUES($1,'tester-two','old','legacy-root',$2,true)`,[legacy,rows[1].shared_drive]);
  folders.set('legacy-root',{id:'legacy-root',name:'legacy-root',parents:[rows[1].shared_drive],mimeType:'application/vnd.google-apps.folder'});
  await initializeSections(pool,new Vault(env),'tester-two','old',legacy);
  assert.equal((await pool.query('SELECT 1 FROM intake_sections WHERE room=$1 AND ready',[legacy])).rowCount,3);
  assert.equal(folders.size,16);
  injected=true;
  await assert.rejects(intake.invite('tester-one','matter-a'),/storage unavailable/);
  assert.equal(drives.size,2);
  assert.equal((await pool.query('SELECT 1 FROM intake_passes WHERE revoked IS NULL')).rowCount,3);
});

test('packet publication is replayable and only whole-matter grants follow later documents', {skip:!database}, async t=>{
  const namespace='test_packet_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+namespace,max:3});
  await pool.query('CREATE SCHEMA '+namespace);
  t.after(async()=>{
    await pool.query('DROP SCHEMA '+namespace+' CASCADE');
    await pool.end();
  });
  await pool.query(schema);
  const email='admin@workspace.invalid';
  const counsel={id:'alex',name:'Alex Example',organization:'Example Firm',owner:'lawyer@example.invalid'};
  const env={PUBLIC_URL:'https://example.invalid',INTAKE_SECRET:'x'.repeat(48),INTAKE_DRIVE_ADMINS:email,
    INTAKE_VERIFIED_LAWYERS_JSON:JSON.stringify([counsel]),
    INTAKE_DRIVE_OAUTH_JSON:JSON.stringify({email,client_id:'client',client_secret:'placeholder',refresh_token:'refresh'})};
  const access=new Access(pool,env), uploads=new Uploads(pool,{} as Hooks,env);
  const room=randomUUID();
  await pool.query("INSERT INTO intake_workspaces(owner,principal,request_id,shared_drive) VALUES('founder',$1,$2,'drive')",[email,randomUUID()]);
  await pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned) VALUES($1,'founder','round','root','drive',true)",[room]);
  await pool.query("INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'review','review',true),($1,'draft','draft',true)",[room]);
  const receive=async (stage='received')=>{
    const id=randomUUID();
    await pool.query(`INSERT INTO intake_receipts(id,room,name,size,mime,drive_id,revision,sha256,stage)
      VALUES($1,$2,'Original.pdf',2,'application/pdf',$3,'pin','digest',$4)`,[id,room,randomUUID(),stage]);
    return id;
  };
  const verify=async (url:string,recipient:string)=>{
    const token=new URL(url).hash.slice(1);
    let code='';
    await access.challenge(token,async(to,c)=>{ assert.equal(to,recipient);code=c; });
    return access.authenticate(await access.verify(token,code));
  };
  const owner=await verify((await transaction(pool,db=>access.issue(db,room,'founder'))).url,'founder');
  const original=await receive();
  const request={approved:true,hours:24,lawyer:counsel.id,name:counsel.name,organization:counsel.organization,
    binding:access.lawyers(owner.owner)[0].binding};
  const selected=await verify((await access.approve(owner,{...request,files:[original]})).url,counsel.owner);
  await pool.query("UPDATE intake_passes SET sent=now()-interval '61 seconds' WHERE id=$1",[selected.id]);
  await assert.rejects(access.approve(owner,{...request,whole:true}));
  await assert.rejects(access.approve(owner,{...request,whole:true,includeFuture:true,files:[original]}));
  const invite=await transaction(pool,db=>access.approve(owner,{...request,whole:true,includeFuture:true},db));
  const attorney=await verify(invite.url,counsel.owner);
  assert.ok(attorney.whole && !selected.whole && !owner.whole);
  assert.ok(attorney.expires.getTime()-Date.now()<=24*60*60*1000+1000);
  assert.equal(attorney.files,null);

  const docs=[{category:'review' as const,name:'Review v1.pdf',bytes:Buffer.from('summary')},
    {category:'draft' as const,name:'Preliminary draft v1.docx',bytes:Buffer.from('draft')}];
  const allocate=t.mock.method(Vault.prototype,'allocate',async()=>randomUUID());
  const ids:string[]=[];
  let fail=true;
  const transfer=t.mock.method(Vault.prototype,'transfer',async(file:Omit<Stored,'revision'>,block:ReadBlock)=>{
    assert.equal(file.matterFolder,'root');
    assert.equal(file.sharedDrive,'drive');
    const doc=docs.find(d=>d.category===file.folder)!;
    assert.deepEqual(await block(0),doc.bytes);
    assert.equal(file.sha256,hash(doc.bytes));
    ids.push(file.driveId);
    if(fail&&file.folder==='draft'){fail=false;throw Error('timeout');}
    return 'pinned-'+file.folder;
  });
  const put=()=>publish(pool,env,'founder','round',1,docs);
  await assert.rejects(publish(pool,env,'other-founder','round',1,docs));
  await assert.rejects(put(),/timeout/);
  assert.deepEqual(await listGenerated(pool,owner),[]);
  assert.deepEqual(await listGenerated(pool,attorney),[]);
  await Promise.all([put(),put()]);
  assert.equal(allocate.mock.callCount(),2);
  assert.equal(transfer.mock.callCount(),3);
  assert.equal(ids[1],ids[2]);
  await assert.rejects(publish(pool,env,'founder','round',1,[{...docs[0],bytes:Buffer.from('changed')}]),{status:409});
  const visible=await listGenerated(pool,owner);
  assert.equal(visible.length,2);
  assert.deepEqual(await listGenerated(pool,attorney),visible);
  assert.deepEqual(await listGenerated(pool,selected),[]);
  assert.deepEqual(await listGenerated(pool,{...attorney,room:randomUUID()}),[]);
  const draft=visible.find(f=>f.category==='draft')!;
  assert.deepEqual(draft,{id:draft.id,name:docs[1].name,size:docs[1].bytes.length,category:'draft',revision:1,sha256:hash(docs[1].bytes)});
  const download=t.mock.method(uploads.vault,'download',async(file:Stored)=>{
    if(file.folder==='draft'){
      assert.equal(file.matterFolder,'root');
      assert.equal(file.driveId,ids[1]);
      assert.equal(file.revision,'pinned-draft');
    }else{
      // Originals received before per-section routing retain their original location.
      assert.equal(file.folder,'root');
      assert.equal(file.revision,'pin');
    }
    return new ReadableStream<Uint8Array>();
  });
  const late=await receive(), pending=await receive('checking');
  await uploads.shared(selected,original);
  await uploads.shared(attorney,late);
  await uploads.shared(owner,draft.id);
  await uploads.shared(attorney,draft.id);
  await assert.rejects(uploads.shared(selected,draft.id));
  await assert.rejects(uploads.shared(selected,late));
  await assert.rejects(uploads.shared(attorney,pending));
  await assert.rejects(uploads.shared({...attorney,room:randomUUID()},draft.id));
  await pool.query("UPDATE intake_passes SET expires=now()-interval '1 second' WHERE id=$1",[attorney.id]);
  assert.deepEqual(await listGenerated(pool,attorney),[]);
  await assert.rejects(uploads.shared(attorney,late));
  await assert.rejects(uploads.shared(attorney,draft.id));
  await pool.query("UPDATE intake_passes SET expires=now()+interval '1 hour' WHERE id=$1",[attorney.id]);
  await transaction(pool,db=>access.invalidate(db,room,attorney.id));
  assert.deepEqual(await listGenerated(pool,attorney),[]);
  await assert.rejects(uploads.shared(attorney,late));
  await assert.rejects(uploads.shared(attorney,draft.id));
  assert.equal(download.mock.callCount(),4);
});
