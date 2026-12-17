import test from 'node:test';
import assert from 'node:assert/strict';
import {setup} from './handoff-fixture.ts';
import {card} from '../src/handoff/index.ts';
import {publishReview} from '../src/handoff/reports.ts';
const opts={skip:!process.env.INTAKE_TEST_DATABASE_URL};
import {Vault} from '../src/intake/storage.ts';
import {randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
const proof=()=>({channel:{channel:'imessage',isDirect:true},approval:{actionId:randomUUID(),decidedVia:'keiki_vault'}});

async function ready(t:TestContext){
  const f=await setup();
  t.after(f.close);
  const permissions:string[]=[];
  t.mock.method(Vault.prototype,'folder',async()=> 'folder');
  t.mock.method(Vault.prototype,'share',async (folder:string,email:string,role:string,expires:Date)=>{
    assert.equal(folder,'folder');assert.equal(role,'reader');assert.equal(email,card.email);
    assert.ok(expires.getTime()>Date.now()&&expires.getTime()<=Date.now()+86401000);
    permissions.push(email);
    return 'perm';
  });
  t.mock.method(Vault.prototype,'remove',async()=>permissions.pop());
  const {review,owner,m,h}=f;
  const proposal=await review.tool(owner,'prepare_handoff',{matter_id:m.id,expected_revision:m.revision}) as any;
  const b=proposal.approval_input;
  const view=()=>h.view(owner,m.id);
  const approve=()=>review.tool(owner,'approve_review_action',b,proof());
  return {...f,b,permissions,view,approve};
}

test('Face ID binds the exact review in direct iMessage, only marked questions cross channels',opts,async t=>{
  const {review,h,owner,m,b,permissions,view,drain,notices,inbound,check,sent,approve}=await ready(t);
  const run=(input:any,context:any)=>review.tool(owner,'approve_review_action',input,context);
  assert.match(b.details,/24 hours/);
  assert.deepEqual(await run(b,{...proof(),preflight:true}),{valid:true});
  for(const ctx of [{}, {...proof(),channel:{channel:'sms',isDirect:true}}, {...proof(),approval:{decidedVia:'chat',actionId:'fake'}}]){
    await assert.rejects(run({...b,approved:true},ctx));
  }
  await assert.rejects(run({...b,details:'Other text'},proof()));
  await assert.rejects(review.tool('other','approve_review_action',b,proof()));
  assert.equal(permissions.length,0);assert.equal(sent.length,0);
  const results=await Promise.allSettled([approve(),approve()]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  await drain();await drain();
  assert.equal(sent.length,2);assert.equal(permissions.length,1);
  assert.deepEqual(sent[0].cc,['founder@example.com']);assert.ok(!sent[0].text.includes('drive.google.com'));
  assert.ok(!sent[1].cc);assert.match(sent[1].text,/second payment/);
  assert.match(sent[1].text,/drive.google.com\/drive\/folders\/folder/);
  const grant=(await view()).current;
  inbound('1','Private note.');
  inbound('2','Ask founder: Spoof?',{authentication_results:{dmarc:'fail'}});
  inbound('3','Ask founder: Joint?',{in_reply_to:'sent-1'});
  inbound('4','Ask founder: Was payment received?\nPrivate counsel only.');
  inbound('5','Ask founder: Other client?',{thread_id:'other'});
  await check();await check();await drain();
  assert.equal(notices.length,2);
  assert.match(notices[0],/sent the email to Jesse and copied you/);
  assert.doesNotMatch(notices[1],/Private counsel|payment received/);
  assert.deepEqual(await h.questions('wrong',m.id),[]);
  const questions=await h.questions(owner,m.id);
  assert.equal(questions.length,1);assert.equal(questions[0].question,'Was payment received?');
  const reply={matter_id:m.id,question_id:questions[0].id,answer:'Only the first payment.',approved:true,recipient:card.email};
  const proposal=await review.tool(owner,'draft_lawyer_reply',reply) as any;
  await drain();assert.equal(sent.length,2);
  await assert.rejects(h.answer('wrong',m.id,reply,true));
  await assert.rejects(h.answer(owner,m.id,{...reply,answer:'different'},true));
  await review.tool(owner,'approve_review_action',proposal.approval_input,proof());
  await assert.rejects(h.answer(owner,m.id,reply,true));
  await drain();assert.equal(sent.length,3);
  assert.deepEqual(sent[2].to,[card.email]);assert.equal(sent[2].text,reply.answer);assert.equal(sent[2].reply_all,false);
  inbound('6','Ask founder: Anything else?',{in_reply_to:'sent-3'});await check();
  const revoke=await review.tool(owner,'revoke_handoff',{matter_id:m.id}) as any;
  assert.equal(permissions.length,1);
  await review.tool(owner,'approve_review_action',revoke.approval_input,proof());
  await drain();assert.equal(notices.length,2);assert.deepEqual(await h.questions(owner,m.id),[]);
  assert.equal((await view()).current,undefined);assert.equal(permissions.length,0);assert.ok(grant.id);
});
test('ambiguous send is held, never duplicated or followed by a briefing',opts,async t=>{
  const {approve,provider,drain,sent,view,notices}=await ready(t);
  await approve();provider.status=502;await drain();await drain();
  assert.equal(sent.length,1);assert.equal(notices.length,0);
  assert.equal((await view()).letters[0].state,'unknown');
});
test('retry-safe publication pins identical draft bytes after interruption',opts,async t=>{
  const {m,pool,env}=await ready(t);
  let attempts=0,writes=0;
  const prepare=async()=>({summary:'s',lawyerBrief:'b',documents:[{category:'review' as const,name:'draft.docx',bytes:Buffer.from('attempt '+(++attempts))}]});
  const write:typeof import('../src/intake/matter-files.ts').publish=async(_p,_e,_o,_id,_r,docs)=>{
    assert.equal(docs[0].bytes.toString(),'attempt 1');if(!writes++)throw Error('interruption');
  };
  await assert.rejects(publishReview(pool,env,m,prepare,write));
  await publishReview(pool,env,m,prepare,write);
  assert.equal(attempts,1);assert.equal(writes,2);
});
test('a later read of the labeled outbox recovers acceptance without resending the introduction',opts,async t=>{
  const {provider,drain,h,approve,view,b,sent,inbound,check}=await ready(t);
  await approve();provider.status=503;await drain();
  const letter=(await view()).letters[0];
  provider.found=true;provider.status=200;
  inbound('recovered','',{labels:['sent','cleo-'+letter.id],from:'agent@example.test',to:[card.email],cc:['founder@example.com'],in_reply_to:undefined,thread_id:'joint'});
  await check();await drain();
  assert.equal(sent.filter(l=>l.subject?.startsWith('Teya introduction')).length,1);
  assert.equal(sent.filter(l=>l.subject?.startsWith('Private')).length,1);
  assert.equal((await view()).letters[0].state,'accepted');
});
test('a confirmed rejection requires fresh approval and a changed recipient is never allowed',opts,async t=>{
  const {provider,h,m,owner,drain,approve,view,b,sent,inbound,check}=await ready(t);
  await approve();await drain();
  inbound('q','Ask founder: Was it signed?');await check();await drain();
  const question=(await h.questions(owner,m.id))[0];
  const reply={answer:'Not signed.',question_id:question.id,recipient:card.email,approved:true};
  await h.answer(owner,m.id,reply);await h.answer(owner,m.id,reply,true);
  provider.status=400;await drain();
  assert.equal((await view()).letters.find(x=>x.kind==='question').reply_status,'refused');
  assert.equal((await h.questions(owner,m.id))[0].id,reply.question_id);
  provider.status=200;
  await assert.rejects(h.answer(owner,m.id,reply,true));
  await h.answer(owner,m.id,reply);
  await assert.rejects(h.answer(owner,m.id,{...reply,recipient:'x@example.org'},true));
  await h.answer(owner,m.id,reply,true);await drain();
  assert.equal(sent.length,4);
});
test('old reports and checks cannot confer readiness on a new revision',opts,async t=>{
  const {review,owner,m,pool}=await ready(t);
  await pool.query("UPDATE cr_jobs SET revision=0 WHERE matter=$1 AND kind='report'",[m.id]);
  const status=await review.status(owner,m.id);
  assert.equal(status.ready,false);
  assert.equal(status.summary,null);
});

test('a fast lawyer response is retried until the parent message is acknowledged',opts,async t=>{
  const {pool,approve,drain,check,inbound,h,owner,m}=await ready(t);
  await approve();await drain();
  await pool.query("UPDATE cr_letters SET state='sending' WHERE kind='brief'");
  inbound('rapid','Ask founder: Was the second payment received?');
  await check();
  assert.equal((await h.questions(owner,m.id)).length,0);
  await pool.query("UPDATE cr_letters SET state='accepted' WHERE kind='brief'");
  await check();await check();
  assert.equal((await h.questions(owner,m.id)).length,1);
});
