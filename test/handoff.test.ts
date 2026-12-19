import test from 'node:test';
import assert from 'node:assert/strict';
import {setup} from './handoff-fixture.ts';
import {card} from '../src/handoff/index.ts';
import {publishReview} from '../src/handoff/reports.ts';
const opts={skip:!process.env.INTAKE_TEST_DATABASE_URL};
import {WebApprovals} from '../src/review/web-approvals.ts';
import {schema as intakeSchema} from '../src/intake/access.ts';
import {schema as reviewSchema} from '../src/review/ledger.ts';
import {Vault} from '../src/intake/storage.ts';
import {randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
const proof=()=>({channel:{channel:'imessage',isDirect:true},approval:{actionId:randomUUID(),decidedVia:'keiki_vault'}});

async function ready(t:TestContext,expectedExpiry:Date|null=null,worker?:typeof fetch,transcript?:string){
  const f=await setup(undefined,worker);
  t.after(f.close);
  if(transcript!==undefined)f.review.history!.messages=async()=>[
    {id:'start',direction:'inbound',text:transcript,createdAt:'2026-01-01T10:02:00Z'},
  ];
  const permissions:string[]=[];
  t.mock.method(Vault.prototype,'folder',async()=> 'folder');
  t.mock.method(Vault.prototype,'share',async (folder:string,email:string,role:string,expires:Date|null)=>{
    assert.equal(folder,'folder');assert.equal(role,'reader');assert.equal(email,card.email);
    assert.deepEqual(expires,expectedExpiry);
    permissions.push(email);
    return 'perm';
  });
  t.mock.method(Vault.prototype,'remove',async()=>permissions.pop());
  const {review,owner,m,h}=f;
  const proposal=await review.tool(owner,'show_review_card',{matter_id:m.id,topic:'lawyer',expected_revision:m.revision}) as any;
  const b=proposal.approval_input;
  const view=()=>h.view(owner,m.id);
  const web=new WebApprovals(f.db,f.env.INTAKE_SECRET,{agentId:'test',line:'test'},review['execute'].bind(review),async()=>'queued');
  const link=await web.offer(m,b,{channel:proof().channel});
  const token=new URL(link.web_url).hash.slice(1);
  const unlock:any=await web.submit({token,step:'unlock',code:link.unlock_code});
  web.verify=async()=>({nonce:unlock.nonce,email_verified:true,email:f.email,sub:'one'});
  const page:any=await web.submit({token,step:'google',jwt:'test',session:unlock.session});
  const approve=()=>web.submit({token,step:'introduce',session:page.session});
  return {...f,b,permissions,view,approve};
}

test('A single tap binds the exact review in direct iMessage, only private authenticated questions receive private replies',opts,async t=>{
  const {review,h,owner,m,b,permissions,view,drain,notices,inbound,check,sent,approve}=await ready(t);
  const run=(input:any,context:any)=>review.tool(owner,'approve_review_action',input,context);
  assert.match(b.details,/until you revoke/);
  await assert.rejects(run(b,{...proof(),preflight:true}));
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
  assert.ok(!sent[0].attachments);
  const text=Buffer.from(sent[1].attachments![0].content,'base64').toString();
  assert.match(text,/Check payment/);assert.doesNotMatch(text,/earlier discussion|12345678|#private/);
  inbound('1','Copied?',{cc:['other@example.test']});
  inbound('2','Spoof?',{authentication_results:{dmarc:'fail'}});
  inbound('3','Joint?',{in_reply_to:'sent-1'});
  inbound('4','Why is the payment uncertain?');
  inbound('5','Other client?',{thread_id:'other'});
  await check();await check();await drain();
  assert.equal(notices.length,1);assert.match(notices[0],/transcript.*accepted/);
  assert.equal(sent.length,3);assert.equal(sent[2].reply_all,false);
  assert.deepEqual(sent[2].to,[card.email]);assert.match(sent[2].text,/unverified/);
  assert.doesNotMatch(JSON.stringify(await view()),/Why is|unverified/);
  inbound('6','Anything else?',{in_reply_to:'sent-3'});await check();
  const revoke=()=>review.tool(owner,'revoke_handoff',{matter_id:m.id},{channel:proof().channel});
  await assert.rejects(review.tool(owner,'revoke_handoff',{matter_id:m.id}));
  await revoke();await revoke();await drain();await check();
  assert.equal(sent.length,4);assert.match(sent[3].subject,/Access ended/);
  assert.equal(notices.length,1);assert.equal((await view()).current,undefined);
  assert.equal(permissions.length,0);assert.ok(grant.id);
});

test('only grounded complete length-stop handoffs send once; invalid length replies remain unsent',opts,async t=>{
  const exact='Confirm the second payment against the signed schedule.';
  const normal='The signed schedule is needed to confirm the second payment.';
  const unavailable='The approved material does not answer this question. Please confirm the facts with the founder.';
  const attempts:string[]=[];
  const {pool,approve,drain,check,inbound,sent}=await ready(t,null,async(_,init)=>{
    const request=JSON.parse(String(init?.body));
    assert.equal(request.tool_choice,'none');
    assert.equal(request.response_format.json_schema.name,'private_explanation');
    const input=JSON.parse(request.messages[1].content);
    assert.ok(input.brief.includes(exact));
    attempts.push(input.question);
    const variant=String(input.question).split(' ')[0];
    const quote=variant==='fragment'?'Confirm the second payment':variant==='invented'?'The payment is final.':exact;
    const answer=variant==='normal'?normal:variant==='paraphrase'?'The payment has been made.':quote;
    const content=variant==='partial'?'{"answer":':variant==='unknown'?JSON.stringify({
      question:input.question,answer:unavailable,status:'unavailable',evidence:[],
    }):JSON.stringify({
      question:input.question,answer,status:'supported',evidence:[{source:'brief',quote}],
    });
    const message={role:'assistant',content,...(variant==='tool'?{tool_calls:[{id:'unexpected'}]}:{})};
    return Response.json({status:'completed',choices:[{finish_reason:variant==='normal'?'stop':'length',message}]});
  });
  await approve();await drain();
  const variants=['normal','complete','unknown','partial','fragment','invented','paraphrase','tool'];
  for(const label of variants)inbound('worker-length-'+label,label+' question about when payment can be confirmed?');
  await check();await drain(20);await drain();await check();await drain();
  const replies=sent.filter(letter=>letter.reply_all===false);
  assert.deepEqual(replies.map(letter=>letter.text).sort(),[normal,unavailable,'From the approved material:\n“'+exact+'”'].sort());
  assert.ok(replies.every(letter=>letter.reply_all===false&&letter.to.length===1&&letter.to[0]===card.email));
  const {rows}=await pool.query(`SELECT split_part(l.question,' ',1) AS variant,l.state AS letter_state,
    j.state,j.length_stops,j.failure_reason FROM cr_letters l JOIN cr_jobs j ON j.ref=l.id::text
    WHERE l.kind='analysis'`);
  assert.equal(rows.length,variants.length);
  for(const variant of variants){
    const row=rows.find(r=>r.variant===variant)!;
    const good=['normal','complete','unknown'].includes(variant);
    assert.equal(row.state,good?'done':'blocked');
    assert.equal(row.letter_state,good?'accepted':'queued');
    assert.equal(row.failure_reason,good?null:'length');
    assert.equal(row.length_stops,variant==='normal'?0:good?1:3);
    assert.equal(attempts.filter(q=>q.startsWith(variant+' ')).length,good?1:3);
  }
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
test('expiration blocks queued analysis and revocation waits for actual removal',opts,async t=>{
  const {pool,approve,drain,check,inbound,h,owner,m,sent}=await ready(t);
  await approve();await drain();inbound('q','What is uncertain?');await check();
  await pool.query("UPDATE drive_grants SET expires=now()-interval '1 second'");
  await drain();assert.equal(sent.length,2);
  assert.equal((await h.revoke(owner,m.id)).email,'none');
  await pool.query("UPDATE drive_grants SET expires=now()+interval '1 hour'");
  const remove=t.mock.method(Vault.prototype,'remove',async()=>{throw Error('unavailable')});
  assert.equal((await h.revoke(owner,m.id)).drive,'removal pending');
  await drain();assert.equal(sent.length,2);
  remove.mock.restore();await check();await drain();assert.equal(sent.length,3);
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
  inbound('rapid','Was the second payment received?');
  await check();
  assert.equal((await pool.query("SELECT FROM cr_letters WHERE kind='analysis'")).rowCount,0);
  await pool.query("UPDATE cr_letters SET state='accepted' WHERE kind='brief'");
  await check();await check();
  assert.equal((await pool.query("SELECT FROM cr_letters WHERE kind='analysis'")).rowCount,1);
});

test('upgrade preserves queued timed access and its wording, then offers ongoing access only on a fresh card',opts,async t=>{
  const expiry=new Date(Date.now()+3600000);
  const {pool,approve,h,m,owner,view,sent,drain,review}=await ready(t,expiry);
  await approve();
  // Restore pre-upgrade constraints, already queued email and unused legacy cards.
  await pool.query('UPDATE drive_grants SET expires=$1',[expiry]);
  await pool.query(`
    ALTER TABLE drive_grants ALTER COLUMN expires SET NOT NULL;
    UPDATE cr_handoffs SET brief='Sign in to Google Drive within 24 hours of approval.';
    ALTER TABLE review_web ADD COLUMN pending jsonb, ADD COLUMN challenge text;
    CREATE TABLE review_keys(account text PRIMARY KEY,subject text,credential text,public_key bytea,counter bigint);
    INSERT INTO review_keys VALUES('legacy','subject','credential','public',1);
    ALTER TABLE cr_visual_cards ADD COLUMN request_state text;
    INSERT INTO cr_visual_cards(id,matter,revision,ref,expires,request_state)
      SELECT 'old',id,revision,'lawyer',now()+interval '10 minutes','pending' FROM cr_matters;
    INSERT INTO drive_decisions(id,owner,matter,kind,revision,payload,expires)
      SELECT gen_random_uuid(),owner,id,'intro',revision,'{}',now()+interval '10 minutes' FROM cr_matters;
    INSERT INTO review_web(decision,token_hash,binding,pending)
      SELECT id,'old-token','old-binding','{}' FROM drive_decisions WHERE used IS NULL;
  `);
  await pool.query(reviewSchema);
  await pool.query(intakeSchema);
  await h.migrate();
  assert.deepEqual((await view()).current.expires,expiry);
  await drain();
  assert.equal(sent.length,2);
  assert.match(sent[0].text,/time-limited file access/);
  assert.match(sent[1].text,/within 24 hours/);
  assert.equal((await h.revoke(owner,m.id)).drive,'removed');
  await drain();
  assert.equal(sent.length,3);
  const proposal:any=await review.tool(owner,'show_review_card',{matter_id:m.id,topic:'lawyer',expected_revision:m.revision});
  assert.match(proposal.approval_input.details,/until you revoke/);
  assert.equal((await view()).current,undefined);
});

test('Runner delivers one grounded handoff after losslessly checking an oversized transcript in slices',opts,async t=>{
  const inputs:{brief:string;transcript:string;question:string}[]=[];
  const worker:typeof fetch=async(_url,init)=>{
    const body=JSON.parse(String(init?.body));
    const input=JSON.parse(body.messages[1].content) as {brief:string;transcript:string;question:string};
    assert.ok(Buffer.byteLength(body.messages[1].content)<=48_000);
    inputs.push(input);
    const source=input.brief?'brief':'transcript',text=input.brief||input.transcript;
    const quotes=[...new Intl.Segmenter('en',{granularity:'sentence'}).segment(text)]
      .map(item=>item.segment.trim()).filter(item=>item.length>0&&/[.!?]["'”’)]*$/u.test(item));
    const value=quotes.length?{question:input.question,answer:'Relevant excerpts found.',status:'supported',
      evidence:quotes.map(quote=>({source,quote}))}
      :{question:input.question,answer:'The approved material does not answer this question. Please confirm the facts with the founder.',status:'unavailable',evidence:[]};
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(value)}}]});
  };
  const transcript=Array.from({length:5},(_,i)=>`Transcript clause ${i} states a distinct payment qualification: ${'x '.repeat(8_000)} Marker-${i}.`).join('\n');
  const f=await ready(t,null,worker,transcript);
  await f.approve();await f.drain();
  assert.equal(f.sent.length,2);
  f.inbound('long-question','Would the payment be deferred?');await f.check();
  assert.equal((await f.pool.query("SELECT FROM cr_letters WHERE kind='analysis'")).rowCount,1);
  const {rows:[saved]}=await f.pool.query('SELECT brief,transcript FROM cr_handoffs');
  await f.drain();await f.drain();
  assert.ok(inputs.length>1);
  assert.equal(inputs.map(input=>input.brief).join(''),saved.brief);
  assert.equal(inputs.map(input=>input.transcript).join(''),saved.transcript);
  assert.ok(inputs.every(input=>input.question==='Would the payment be deferred?'));
  assert.equal(f.sent.length,3,'one completed Runner handoff produces one private response');
  for(let i=0;i<5;i++)assert.ok(f.sent[2].text.includes(`Marker-${i}`),`slice ${i} evidence is retained`);
  const {rows:[letter]}=await f.pool.query("SELECT state FROM cr_letters WHERE kind='analysis'");
  assert.equal(letter.state,'accepted');
});

test('an indivisible handoff sentence blocks once without model calls or a send',opts,async t=>{
  let workerCalls=0;
  const worker:typeof fetch=async()=>{workerCalls++;throw Error('Indivisible source must fail before the worker.');};
  const transcript='Indivisible clause: '+'x '.repeat(26_000)+'.';
  const f=await ready(t,null,worker,transcript);
  await f.approve();await f.drain();
  f.inbound('overflow-question','Would the payment be deferred?');await f.check();
  await f.drain();await f.drain();
  assert.equal(workerCalls,0);
  assert.equal(f.sent.length,2,'no analysis response is sent');
  const {rows:[job]}=await f.pool.query(`SELECT state,attempts,failure_reason FROM cr_jobs
    WHERE kind='handoff' AND ref=(SELECT id::text FROM cr_letters WHERE kind='analysis')`);
  assert.equal(job.state,'blocked');assert.equal(job.attempts,1);assert.equal(job.failure_reason,'input_limit');
});
