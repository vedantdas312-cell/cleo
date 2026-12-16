import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { hash, schema } from '../src/intake/access.ts';
import { provision,initializeSections } from '../src/intake/workspace.ts';
import { publish } from '../src/intake/matter-files.ts';
import { chunkSize, Vault, type Stored, type ReadBlock } from '../src/intake/storage.ts';



const database = process.env.INTAKE_TEST_DATABASE_URL;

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
  const vault=new Vault(env);
  await pool.query(schema);
  await pool.query(schema);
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
  await assert.rejects(provision(pool,vault,'tester-one','matter-a'),/lost drive response/);
  await assert.rejects(provision(pool,vault,'tester-one','matter-a'),/lost folder response/);
  assert.equal(requests[0],requests[1]);
  const urls=await Promise.all([
    provision(pool,vault,'tester-one','matter-a'),provision(pool,vault,'tester-one','matter-a'),
    provision(pool,vault,'tester-two','matter-a'),provision(pool,vault,'tester-two','matter-b')
  ]);
  assert.equal(new Set(urls.map(x=>x.id)).size,3);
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
  const legacy=randomUUID();
  await pool.query(`INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned)
    VALUES($1,'tester-two','old','legacy-root',$2,true)`,[legacy,rows[1].shared_drive]);
  folders.set('legacy-root',{id:'legacy-root',name:'legacy-root',parents:[rows[1].shared_drive],mimeType:'application/vnd.google-apps.folder'});
  await initializeSections(pool,new Vault(env),'tester-two','old',legacy);
  assert.equal((await pool.query('SELECT 1 FROM intake_sections WHERE room=$1 AND ready',[legacy])).rowCount,3);
  assert.equal(folders.size,16);
  injected=true;
  await assert.rejects(provision(pool,vault,'tester-one','matter-a'),/storage unavailable/);
  assert.equal(drives.size,2);
});

test('packet publication is replayable and only publishes a complete packet', {skip:!database}, async t=>{
  const namespace='test_packet_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+namespace,max:3});
  await pool.query('CREATE SCHEMA '+namespace);
  t.after(async()=>{
    await pool.query('DROP SCHEMA '+namespace+' CASCADE');
    await pool.end();
  });
  await pool.query(schema);
  const email='admin@workspace.invalid';
  const env={PUBLIC_URL:'https://example.invalid',INTAKE_SECRET:'x'.repeat(48),INTAKE_DRIVE_ADMINS:email,
    INTAKE_DRIVE_OAUTH_JSON:JSON.stringify({email,client_id:'client',client_secret:'placeholder',refresh_token:'refresh'})};
  const room=randomUUID();
  await pool.query("INSERT INTO intake_workspaces(owner,principal,request_id,shared_drive) VALUES('founder',$1,$2,'drive')",[email,randomUUID()]);
  await pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned) VALUES($1,'founder','round','root','drive',true)",[room]);
  await pool.query("INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'review','review',true),($1,'draft','draft',true)",[room]);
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
  assert.equal((await pool.query("SELECT FROM intake_outputs WHERE published")).rowCount,0);
  await Promise.all([put(),put()]);
  assert.equal(allocate.mock.callCount(),2);
  assert.equal(transfer.mock.callCount(),3);
  assert.equal(ids[1],ids[2]);
  assert.equal((await pool.query("SELECT FROM intake_outputs WHERE published")).rowCount,2);
});
