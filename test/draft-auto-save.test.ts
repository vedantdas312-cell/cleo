import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setup } from './handoff-fixture.ts';
import { Vault, type ReadBlock } from '../src/intake/storage.ts';
import { hash } from '../src/intake/access.ts';
import { PostgresStore } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';
import { GoogleRedline, type GooglePublishResult } from '../src/google-redline.ts';
import { createApp } from '../src/server.ts';
import { createDraftDocx } from '../src/draft-docx.ts';
import { draftDriveOptOut } from '../src/review/draft-auto-save.ts';

test('direct Drive opt-outs match ordinary text and punctuation',()=>{
  for(const text of ['No Drive.','Please don’t save this to Drive!',"Don't upload the draft.",'Please keep this in chat.', 'Chat-only, please.',
    'Keep this out of Google Drive.',"Don't save this version."])
    assert.equal(draftDriveOptOut(undefined,text),true,text);
  assert.equal(draftDriveOptOut(undefined,'Revise the price for the confirmed matter.'),false);
});

test('new private drafts and revisions save exact bytes once, only to the confirmed connected matter',
  {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const {pool,review,db,close} = await setup();
  t.after(close);
  const store=Object.assign(Object.create(PostgresStore.prototype) as PostgresStore,{pool});
  await store.migrate();
  const identity={agentId:'teya',line:'dedicated'};
  const config={webhookKey:'a'.repeat(32),downloadSecret:'b'.repeat(32),publicUrl:'https://test.invalid',
    keikiIdentity:identity,attachmentOrigins:['https://media.invalid']};
  const sourceBytes=(await createDraftDocx({title:'Agreement',blocks:[{kind:'paragraph',text:'Notice is sixty days.'}]})).bytes;
  let googleCalls=0;
  const google=Object.create(GoogleRedline.prototype) as GoogleRedline;
  t.mock.method(google,'publish',async():Promise<GooglePublishResult>=>{googleCalls++;return {status:'needs_inspection'};});
  const workflow=new Workflow(store,config,async()=>new Response(new Uint8Array(sourceBytes)),undefined,google);
  const phone='+15555550101',other='+15555550102';
  const owner=workflow.ownerForSender(phone);
  const {id}=await db.create(owner,'Test','one',false);
  const unrelated=await db.create(owner,'Another matter','two',false);
  const foreign=await db.create(workflow.ownerForSender(other),'Other owner','one',false);
  const room=randomUUID();
  await pool.query("INSERT INTO intake_workspaces(owner,principal,request_id,shared_drive) VALUES($1,'owner@workspace.test',gen_random_uuid(),'my-drive')",[owner]);
  await pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned,client_email,sync_due) VALUES($1,$2,$3,'mine','my-drive',true,'client@example.com',now())",[room,owner,id]);
  await pool.query("INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'client','inbox',true),($1,'draft','drafts',true)",[room]);
  let latest='one', latestText='Draft the agreement.', lost=false, failed=false;
  review.history!.latest=async()=>({id:latest,text:latestText,direction:'inbound',createdAt:new Date().toISOString()});
  const files=new Map<string,Buffer>();
  const idsForFile=new Map<string,Set<string>>();
  const allocate=t.mock.method(Vault.prototype,'allocate',async()=>randomUUID());
  const check=t.mock.method(Vault.prototype,'check',async(file:Parameters<Vault['check']>[0])=>{
    assert.equal(file.revision,'pinned');
    assert.equal(hash(files.get(file.driveId)!),file.sha256);
    if(failed)throw Error('Drive unavailable');
    return 'pinned';
  });
  const release=t.mock.method(Vault.prototype,'releaseDraft',async(file:Parameters<Vault['releaseDraft']>[0],block:ReadBlock,current:()=>Promise<boolean>)=>{
    assert.deepEqual([file.sharedDrive,file.folder,file.matterFolder],['my-drive','drafts','mine']);
    assert.match(file.name,/^Teya (draft|redline) - [a-f0-9]{64}\.docx$/);
    assert.equal(await current(),true);
    const bytes=await block(0);
    assert.equal(hash(bytes),file.sha256);
    const prior=files.get(file.driveId);
    if(prior)assert.deepEqual(bytes,prior);
    else files.set(file.driveId,bytes);
    const ids=idsForFile.get(file.name)??new Set<string>();
    ids.add(file.driveId);
    idsForFile.set(file.name,ids);
    if(lost){lost=false;throw Error('acknowledgement lost');}
    return 'pinned';
  });
  const share=t.mock.method(Vault.prototype,'share',async()=>assert.fail('automatic save must not grant access'));
  review.handle=async()=>false;
  const server=createApp(workflow,undefined,review,'s'.repeat(48));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const payload=(text:string,extras:object={})=>({destination:'standalone',draft:{title:'Non-Disclosure Agreement',blocks:[{kind:'paragraph',text}]},...extras});
  type Envelope={turn?:string;from?:string;direct?:boolean;preflight?:boolean;text?:string;
    approval?:{actionId:string;decidedVia:string}};
  const post=async(name:string,input:object,{turn=latest,from=phone,direct=true,preflight=false,text,approval}:Envelope={})=>{
    const res=await fetch(base+'/tools/'+name,{method:'POST',headers:{'content-type':'application/json','x-orchid-api-key':config.webhookKey},
      body:JSON.stringify({input,context:{agentId:identity.agentId,phone:from,preflight,approval,
        channel:{userId:from,channel:'sms',gateway:identity.line,isDirect:direct,messageId:turn,inboundText:text},
        attachments:{a1:{filename:'Agreement.docx',url:'https://media.invalid/source'}}}})});
    return {code:res.status,...await res.json()};
  };
  const create=async(text:string,extra?:object,context?:Envelope)=>{
    const draft_type='nda';
    const {required_skill_ids}=await post('list_review_skills',{draft_type},context);
    const draft_skill_receipts=[];
    for (const skill_id of required_skill_ids??[]) {
      draft_skill_receipts.push((await post('get_review_skill',{skill_id},context)).draft_skill_receipt);
    }
    return post('create_legal_draft',payload(text,{draft_type,draft_skill_receipts,...extra}),context);
  };
  assert.equal((await post('review_status',{for_draft_save:true})).drive_scope,undefined);
  assert.equal((await post('review_status',{matter_id:id,for_draft_save:true},{from:other})).code,422);
  const newScope=async()=>(await post('review_status',{matter_id:id,for_draft_save:true})).drive_scope;
  let drive_scope=await newScope();
  assert.ok(drive_scope.token);
  const noToken=(await post('review_status',{matter_id:id,for_draft_save:true},{preflight:true})).drive_scope;
  assert.equal(noToken.token,undefined);
  const standalone=await create('No connected matter applies.');
  assert.equal(standalone.drive_save.status,'not_saved');
  assert.match(standalone.drive_save.instruction,/Do not regenerate, bind or upload/);
  assert.equal((await store.getDraft(standalone.draft_id,owner))?.driveKey,null);
  assert.equal((await create('No connected matter applies.',{drive_scope})).drive_save.status,'not_saved');
  const omitted=await create('Matter work whose worker omitted Drive scope.');
  assert.equal(omitted.drive_save.status,'not_saved');
  assert.match(omitted.drive_save.instruction,/report that it was not saved/);
  assert.equal((await create('Matter work whose worker omitted Drive scope.',{drive_scope})).drive_save.status,'not_saved');
  for(const bad of [{from:other},{direct:false}]){
    const denied=await create('This is somebody else’s content.',{drive_scope},bad);
    assert.equal(denied.code,bad.direct===false?422:200);
    assert.notEqual(denied.drive_save?.status,'saved_to_drive');
  }
  for(const matter_id of [foreign.id,unrelated.id]){
    const wrong=await create('Do not move this draft to that matter.',{drive_scope:{...drive_scope,matter_id}});
    assert.equal(wrong.drive_save.status,'not_saved');
  }
  assert.equal((await create('Keep this out of Drive.',{drive_scope,skip_drive:true})).drive_save.status,'opted_out');
  assert.equal((await create('This stays in chat.',{drive_scope},{text:'Please do not save this to Drive.'})).drive_save.status,'opted_out');
  assert.equal((await create('No preflight saves.',{drive_scope},{preflight:true})).drive_save.status,'not_saved');
  latestText='Please keep this out of Drive.';
  assert.equal((await create('History only opt-out.',{drive_scope})).drive_save.status,'opted_out');
  latestText='';
  assert.equal((await create('Drive proof has no inbound text.',{drive_scope})).drive_save.status,'not_saved');
  latestText='Draft the agreement.';
  assert.equal(allocate.mock.callCount(),0);

  const same=()=>create('Payment is due on Monday.',{drive_scope});
  const recall={matter_id:id,recall_context:true};
  const before=await post('review_evidence',recall);
  assert.ok(before.context_snapshot);
  assert.deepEqual(before.draft_versions,[]);
  const copies=await Promise.all([same(),same()]);
  assert.ok(copies.every(result=>result.drive_save?.status==='saved_to_drive'));
  assert.equal(allocate.mock.callCount(),1);
  assert.equal(release.mock.callCount(),1);
  assert.equal(check.mock.callCount(),1);
  const concurrentRows=await pool.query('SELECT drive_id FROM intake_outputs WHERE published AND room=$1',[room]);
  assert.deepEqual(concurrentRows.rows.map(r=>r.drive_id),[...files.keys()]);
  const original=await workflow.download(new URL(copies[0].download_url));
  assert.deepEqual([...files.values()][0],original.bytes);
  const continuation={...recall,context_snapshot:before.context_snapshot,draft_offset:0};
  assert.equal((await post('review_evidence',continuation)).context_status,'restart');
  const after=await post('review_evidence',recall);
  assert.notEqual(after.context_snapshot,before.context_snapshot);
  assert.equal(after.draft_versions.length,1);
  assert.equal(after.draft_versions[0].digest,original.outputSha256);
  for(const envelope of [{from:other},{direct:false}]){
    const denied=await post('review_evidence',recall,envelope);
    assert.equal(denied.code,422);
    assert.equal(denied.draft_versions,undefined);
  }
  assert.equal(copies[0].filename,'Cleo-draft.docx');
  assert.equal(copies[0].delivery_status,'not_sent');
  assert.match(copies[0].instruction,/Return download_url as the exact temporary download link/);
  assert.equal((await create('Payment is due on Monday.')).drive_save.status,'publication_unconfirmed');

  latest='revision';
  assert.equal((await same()).drive_save.status,'publication_unconfirmed');
  drive_scope=await newScope();
  assert.equal((await same()).drive_save.status,'not_saved');
  lost=true;
  const revise=()=>create('Payment is due on Tuesday.',{drive_scope});
  assert.equal((await revise()).drive_save.status,'publication_unconfirmed');
  const resumed=await revise();
  assert.equal(resumed.drive_save.status,'saved_to_drive');
  assert.equal(allocate.mock.callCount(),2);
  assert.notEqual(resumed.draft_id,copies[0].draft_id);
  assert.deepEqual([...files.values()][1],(await workflow.download(new URL(resumed.download_url))).bytes);
  assert.ok([...idsForFile.values()].every(ids=>ids.size===1));
  assert.deepEqual([...files.values()][0],original.bytes);
  failed=true;
  assert.equal((await revise()).drive_save.status,'publication_unconfirmed');
  failed=false;

  latest='disconnected';
  await pool.query('UPDATE intake_rooms SET sync_due=NULL WHERE id=$1',[room]);
  drive_scope=await newScope();
  assert.equal(drive_scope.token,undefined);
  const missing=()=>create('Payment is due on Wednesday.',{drive_scope});
  const pending=await missing();
  assert.equal(pending.drive_save.status,'not_saved');
  const pendingBytes=(await workflow.download(new URL(pending.download_url))).bytes;
  assert.equal(allocate.mock.callCount(),2);
  await pool.query('UPDATE intake_rooms SET sync_due=now() WHERE id=$1',[room]);
  drive_scope=await newScope();
  const recovered=await missing();
  assert.equal(recovered.drive_save.status,'saved_to_drive');
  assert.equal(recovered.draft_id,pending.draft_id);
  assert.deepEqual([...files.values()].at(-1),pendingBytes);
  assert.equal((await missing()).drive_save.status,'saved_to_drive');
  assert.equal(allocate.mock.callCount(),3);

  latest='changed-matter';
  const needsFreshRevision='Do not save these bytes against a newer factual record.';
  assert.equal((await create(needsFreshRevision,{drive_scope:{matter_id:id}})).drive_save.status,'not_saved');
  await pool.query('UPDATE cr_matters SET revision=revision+1 WHERE id=$1',[id]);
  drive_scope=await newScope();
  assert.equal((await create(needsFreshRevision,{drive_scope})).drive_save.status,'not_saved');
  assert.equal(allocate.mock.callCount(),3);

  latest='redline';
  drive_scope=await newScope();
  const read=await post('read_contract',{attachment_id:'a1'});
  const paragraph=read.paragraphs.find((p:{text:string})=>p.text==='Notice is sixty days.');
  assert.ok(paragraph);
  const unboundRedline={source_id:read.source_id,source_sha256:read.source_sha256,
    changes:[{paragraphId:paragraph.id,original:'sixty days',replacement:'forty days',reason:'The client chose forty days.'}]};
  const omittedRedline=await post('redline_contract',unboundRedline);
  assert.equal(omittedRedline.drive_save?.status,'not_saved');
  assert.equal((await post('redline_contract',{...unboundRedline,drive_scope})).drive_save.status,'not_saved');
  const approval={actionId:randomUUID(),decidedVia:'keiki_vault'};
  const beforePreflight=googleCalls;
  for(const envelope of [{preflight:true},{preflight:true,approval}]){
    const preview=await post('redline_contract',unboundRedline,envelope);
    assert.equal(preview.code,200);
    assert.equal(preview.delivery_status,'not_sent');
    assert.ok(preview.download_url&&preview.preview_download_url);
    assert.deepEqual(preview.google_doc,{status:'not_published',reason:'preflight'});
    assert.equal(googleCalls,beforePreflight,'preflight must not publish a Google review copy');
  }
  const approved=await post('redline_contract',unboundRedline,{approval});
  assert.equal(approved.code,200);
  assert.equal(approved.google_doc.status,'needs_inspection');
  assert.equal(googleCalls,beforePreflight+1,'non-preflight approved redline keeps its existing Google path');
  const beforeOptOut=googleCalls;
  latestText='Please keep this out of Drive.';
  const optOutRedline=await post('redline_contract',{...unboundRedline,drive_scope,
    changes:[{...unboundRedline.changes[0],replacement:'fifty days'}]});
  assert.equal(optOutRedline.drive_save?.status,'opted_out');
  assert.equal(googleCalls,beforeOptOut);
  for(const scope of [{},{drive_scope:{...drive_scope,token:'invalid'}},{drive_scope:{matter_id:id}}]){
    const response=await post('redline_contract',{...unboundRedline,...scope,
      changes:[{...unboundRedline.changes[0],replacement:'fifty-five days'}]});
    assert.equal(response.drive_save?.status,'opted_out');
    assert.equal(googleCalls,beforeOptOut);
    assert.equal(response.delivery_status,'not_sent');
    assert.ok(response.download_url&&response.preview_download_url);
  }
  latestText='Draft the agreement.';
  const redline=await post('redline_contract',{drive_scope,source_id:read.source_id,source_sha256:read.source_sha256,
    changes:[{paragraphId:paragraph.id,original:'sixty days',replacement:'thirty days',reason:'The client chose thirty days.'}]});
  assert.equal(redline.drive_save?.status,'saved_to_drive');
  assert.match(redline.instruction,/Return BOTH files to this same conversation/);
  assert.deepEqual([...files.values()].at(-1),(await workflow.download(new URL(redline.download_url))).bytes);
  assert.ok(redline.preview_download_url);
  const again=await post('redline_contract',{drive_scope,source_id:read.source_id,source_sha256:read.source_sha256,
    changes:[{paragraphId:paragraph.id,original:'sixty days',replacement:'twenty days',reason:'The client chose twenty days.'}]});
  assert.equal(again.drive_save?.status,'saved_to_drive');
  assert.notEqual(again.output_id,redline.output_id);
  const published=await pool.query('SELECT drive_id FROM intake_outputs WHERE published AND room=$1',[room]);
  assert.equal(published.rowCount,5);
  assert.equal(share.mock.callCount(),0);
});
