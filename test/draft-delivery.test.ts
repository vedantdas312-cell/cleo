import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setup } from './handoff-fixture.ts';
import { Vault, type ReadBlock } from '../src/intake/storage.ts';
import { PostgresStore } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';
import { createApp } from '../src/server.ts';

test('standalone drafts default to a file and transfer URLs stay private',()=>{
  const prompt = readFileSync('config/cleo-instructions.md','utf8');
  const tools = JSON.parse(readFileSync('config/cleo-skill-tools.json','utf8')).tools;
  const create = tools.find((t:{name:string})=>t.name==='create_legal_draft');
  assert.match(prompt,/send the actual Word file to that same sender by default/);
  assert.match(prompt,/For a resend, expired transfer or later upload use get_legal_draft/);
  assert.match(prompt,/Only on the client's own explicit request/);
  assert.match(create.description,/download_url then send_file/);
  assert.doesNotMatch(prompt+create.description,/return (its|the) exact temporary download link/i);
});

test('direct chat retrieves the same draft and only a requested save writes to its shared matter folder',
  {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const {pool,review,db,close} = await setup();
  t.after(close);
  const store = Object.assign(Object.create(PostgresStore.prototype) as PostgresStore,{pool});
  await store.migrate();
  const identity = {agentId:'teya',line:'dedicated'};
  const config = {webhookKey:'a'.repeat(32),downloadSecret:'b'.repeat(32),publicUrl:'https://test.invalid',
    keikiIdentity:identity,attachmentOrigins:['https://media.invalid']};
  const workflow = new Workflow(store,config);
  const phone = '+15555550101', other = '+15555550102';
  const owner = workflow.ownerForSender(phone);
  const {id} = await db.create(owner,'Test','one',false);
  const foreign = await db.create(workflow.ownerForSender(other),'Test','two',false);
  const room = randomUUID();
  await pool.query("INSERT INTO intake_workspaces(owner,principal,request_id,shared_drive) VALUES($1,'owner@workspace.test',gen_random_uuid(),'my-drive')",[owner]);
  await pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned) VALUES($1,$2,$3,'mine','my-drive',true)",[room,owner,id]);
  await pool.query("INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'client','inbox',true),($1,'draft','drafts',true)",[room]);
  t.mock.method(Vault.prototype,'allocate',async()=>randomUUID());
  let uploaded:Buffer|undefined;
  const check = t.mock.method(Vault.prototype,'check',async(file:Parameters<Vault['check']>[0])=>{
    assert.equal(file.revision,'pinned');
    return 'pinned';
  });
  const transfer = t.mock.method(Vault.prototype,'transfer',async(file:Parameters<Vault['transfer']>[0],block:ReadBlock)=>{
    assert.equal(file.sharedDrive,'my-drive');
    assert.equal(file.folder,'drafts');
    assert.equal(file.matterFolder,'mine');
    assert.match(file.name,/^Mutual NDA - [a-f0-9]{16}\.docx$/);
    uploaded = await block(0);
    return 'pinned';
  });
  review.handle = async()=>false;
  const server = createApp(workflow,undefined,review,'s'.repeat(48));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();});
  const base = 'http://127.0.0.1:'+(server.address() as {port:number}).port;
  const post = (name:string,input:object,from=phone,direct=true,preflight=false)=>fetch(base+'/tools/'+name,{
    method:'POST',headers:{'content-type':'application/json','x-orchid-api-key':config.webhookKey},
    body:JSON.stringify({input,context:{agentId:identity.agentId,phone:from,preflight,
      channel:{userId:from,channel:'sms',gateway:identity.line,isDirect:direct}}})
  });
  const created = await (await post('create_legal_draft',{draft:{title:'Mutual / NDA',blocks:[{kind:'paragraph',text:'As provided.'}]}})).json();
  assert.match(created.instruction,/Never paste or forward the URL/);
  const draft_id = created.draft_id;
  const input = {draft_id,matter_id:id};
  const list = await (await post('get_legal_draft',{})).json();
  assert.equal(list.drafts[0].draft_id,draft_id);
  assert.equal(list.drafts[0].title,'Mutual / NDA');
  assert.deepEqual((await (await post('get_legal_draft',{},other)).json()).drafts,[]);
  const recovered = await (await post('get_legal_draft',{draft_id})).json();
  assert.equal(recovered.output_sha256,created.output_sha256);
  const original = await workflow.download(new URL(created.download_url));
  assert.deepEqual((await workflow.download(new URL(recovered.download_url))).bytes,original.bytes);
  const save = 'save_draft_to_drive';
  for (const route of ['get_legal_draft',save]) {
    assert.equal((await post(route,input,other)).status,422);
    assert.equal((await post(route,input,phone,false)).status,422);
    assert.equal((await post(route,input,phone,true,true)).status,403);
  }
  assert.equal((await post(save,{draft_id,matter_id:foreign.id})).status,422);
  assert.equal((await post(save,input)).status,422);
  assert.equal(transfer.mock.callCount(),0);
  await pool.query("UPDATE intake_rooms SET client_email='client@example.com',sync_due=now() WHERE id=$1",[room]);
  for(const result of await Promise.all([post(save,input),post(save,input)])){
    const saved=await result.json();
    assert.equal(saved.status,'saved_to_drive');
    assert.equal(saved.folder,'03 Drafts & Revisions');
    assert.equal(saved.download_url,undefined);
  }
  assert.deepEqual(uploaded,original.bytes);
  assert.equal(transfer.mock.callCount(),1);
  assert.equal(check.mock.callCount(),1);
  assert.equal((await pool.query('SELECT FROM intake_outputs WHERE published AND room=$1',[room])).rowCount,1);
  await pool.query("UPDATE cleo_drafts SET bytes='damaged' WHERE owner=$1",[owner]);
  assert.equal((await post(save,input)).status,422);
  assert.equal((await post('get_legal_draft',{draft_id})).status,422);
});
