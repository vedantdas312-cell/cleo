import {workerNotices} from '../src/harness/worker-notice.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {sha256} from '../src/docx.ts';
import {History} from '../src/handoff/history.ts';
import {HarnessLedger} from '../src/harness/ledger.ts';
import {LegalHarness} from '../src/harness/service.ts';

const database=process.env.INTAKE_TEST_DATABASE_URL;

test('native poll recovery ignores option substrings but fails closed on malformed older polls',async()=>{
  const now=Date.now(),stamp=(seconds:number)=>new Date(now-seconds*1000).toISOString();
  const anchor={id:'a',direction:'inbound' as const,text:'Original request',createdAt:stamp(30)};
  const rendered='[Poll: Which option? — 1. California only, 2. Other]';
  const poll={id:'p',direction:'outbound' as const,text:rendered,createdAt:stamp(20),deliveryStatus:'delivered'};
  const latest={id:'v',direction:'inbound' as const,text:'[Poll option selected: California only]',createdAt:stamp(5)};
  const history=new History('synthetic','line',async()=>'+15555550199');
  let messages=[{id:'old',direction:'outbound' as const,text:'[Poll: Prior — 1. California only maybe, 2. Other]',createdAt:stamp(50),deliveryStatus:'delivered'},anchor,poll,latest];
  history.messages=async()=>messages;
  assert.ok(await history.verifiedPoll('owner',latest,'California only'));
  messages=[{id:'old',direction:'outbound' as const,text:'[Poll: malformed California only',createdAt:stamp(50),deliveryStatus:'delivered'},anchor,poll,latest];
  assert.equal(await history.verifiedPoll('owner',latest,'California only'),undefined);
  messages=[{id:'old',direction:'outbound' as const,text:'[Poll: Prior — 1. California only, 2. Other]',createdAt:stamp(50),deliveryStatus:'delivered'},anchor,poll,latest];
  assert.equal(await history.verifiedPoll('owner',latest,'California only'),undefined);
});

test('numbered recovery requires the exact delivered prompt and adjacent authenticated turns',async()=>{
  const now=Date.now(),stamp=(seconds:number)=>new Date(now-seconds*1000).toISOString();
  const anchor={id:'a',direction:'inbound' as const,text:'Original request',createdAt:stamp(30)};
  const latest={id:'v',direction:'inbound' as const,text:'2',createdAt:stamp(5)};
  const rendered='Coverage — Which option?\n1. California only\n2. Other\nReply with a number or in your own words.';
  const prompt={id:'p',direction:'outbound' as const,text:rendered,createdAt:stamp(20),deliveryStatus:'delivered'};
  const history=new History('synthetic','line',async()=>'+15555550199');
  history.messages=async()=>[anchor,prompt,latest];
  const evidence=await history.verifiedPoll('owner',latest,undefined);
  assert.equal(evidence?.anchor.id,'a');
  assert.equal(evidence?.rendered,rendered);
  history.messages=async()=>[anchor,{...prompt,deliveryStatus:'accepted'},latest];
  assert.equal(await history.verifiedPoll('owner',latest,undefined),undefined);
  history.messages=async()=>[anchor,prompt,{...prompt,id:'p2',createdAt:stamp(10)},latest];
  assert.equal(await history.verifiedPoll('owner',latest,undefined),undefined);
});

const caller={agent:'agent',line:'line',auth:'signed' as const,owner:'owner',messageId:'3'};
const matter='c'.repeat(64);
const question={task:'policy',text:'Which state privacy laws should this policy address, if any beyond California?',
  choices:['California and other applicable US states','California only','No specific states; mark applicability for review']};
const choice=question.choices[0];
const request='Write our privacy policy.';
const vote='[Poll option selected: '+choice+']';
const rendered='[Poll: '+question.text+' — '+question.choices.map((option,i)=>(i+1)+'. '+option).join(', ')+']';
const questionId=sha256(JSON.stringify([caller.owner,matter,'1',question.task,question.text,question.choices]));
const connection='line_'+Buffer.from(caller.line).toString('base64url');
const number='+15555550199';
const destination='dest_'+Buffer.from(connection+'\n'+number).toString('base64url');

for(const mode of ['no IDs','known work','known question','signed worker','following vote','numbered'] as const)
test('only an exact unambiguous delivered native poll can recover missing bindings with '+mode,{skip:!database},async t=>{
  const namespace='teya_poll_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+namespace});
  t.after(async()=>{await pool.query('DROP SCHEMA IF EXISTS '+namespace+' CASCADE');await pool.end();});
  await pool.query('CREATE SCHEMA '+namespace);
  const ledger=new HarnessLedger(pool);
  await ledger.init();
  ledger.claim=async()=>null;
  const now=Date.now();
  const stamp=(seconds:number)=>new Date(now-seconds*1000).toISOString();
  const anchor={id:'1',direction:'inbound',text:mode==='following vote'?'[Poll option selected: Online]':request,createdAt:stamp(30),
    ...(mode==='following vote'?{pollId:'a'.repeat(64),selected:'Online',inReplyTo:{task:'policy',text:'Sales?',choices:['Online','Retail']}}:{})};
  const poll={id:'2',direction:'outbound',text:rendered,createdAt:stamp(20),deliveryStatus:'delivered'};
  const latest={id:'3',direction:'inbound',text:vote,createdAt:stamp(5)};
  const normal=[anchor,poll,latest];
  let messages=normal;
  const fetchHistory:typeof fetch=async input=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith('/connections'))return Response.json({connections:[{id:connection,channel:'imessage'}],nextCursor:null});
    if(url.pathname.endsWith('/destinations'))return Response.json({destinations:[{id:destination,conversationId:destination,placement:'conversation'}],nextCursor:null});
    return Response.json({messages,nextCursor:null});
  };
  const history=new History('synthetic',caller.line,async owner=>owner===caller.owner?number:undefined,fetchHistory);
  const state={caller:{...caller,messageId:anchor.id},turns:[anchor],planned:1,results:[],questionStatus:'offered',
    scope:{question,tasks:[{key:question.task,type:'privacy_policy',action:'wait'}]}};
  await ledger.update(caller.owner,matter,anchor.id,0,state);
  const notices=workerNotices('synthetic');
  const providerId=randomUUID();
  const wrapper='[Background task 12345678 (worker) finished. This is an internal notification — relay the outcome to the user in your own words. If the result includes sandbox file paths or items to deliver, send them with your delivery tools (e.g. `send_file`) rather than only replying in text. It answers their message '+providerId+', so reply in that message\'s thread.]\n[Verbatim output of manage_legal_work, attached by the platform exactly as the tool returned it]\n';
  const notice={id:'21',direction:'inbound',createdAt:stamp(25),text:wrapper+JSON.stringify(
    notices.stamp(caller.owner,anchor.id,providerId,{status:'clarify',question_id:questionId,work_id:matter}))};
  const harness=new LegalHarness({ledger,history,send:{matchesNotice:notices.matches}} as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const submit=(binding:Record<string,unknown>={})=>harness.submit(caller,{workflow:'legal-v1',...binding},vote);
  for(const rows of [
    [anchor,{...notice,text:notice.text+' Stop.'},poll,latest],
    [anchor,{...notice,text:notice.text.replace('clarify','ready')},poll,latest],
    [anchor,{...poll,deliveryStatus:'accepted'},latest],
    [anchor,{...poll,text:rendered.replace('address','cover')},latest],
    [{...poll,id:'0',text:'[Poll: Another question — 1. '+choice+']',createdAt:stamp(50)},...normal],
    [anchor,poll,{id:'22',direction:'inbound',text:'Wait',createdAt:stamp(10)},latest],
    [anchor,poll,latest,{...latest,id:'4',text:'Changed my mind',createdAt:stamp(1)}],
    [anchor,poll,{...latest,createdAt:stamp(600)}],
  ]){
    messages=rows;
    assert.equal((await submit()).status,'unverified');
  }
  messages=normal;
  assert.equal((await submit({work_id:'d'.repeat(64)})).status,'unverified');
  assert.equal((await submit({reply_to:'e'.repeat(64)})).status,'unverified');
  assert.equal((await submit({new_work:true})).status,'unverified');
  assert.equal((await submit({status_only:true,work_id:matter})).status,'unknown');
  assert.equal((await ledger.read(caller.owner,matter)).revision,1);
  if(mode==='signed worker')messages=[anchor,notice,poll,latest];
  if(mode==='numbered'){
    const numbered=[question.text,...question.choices.map((option,i)=>(i+1)+'. '+option),'Reply with a number or in your own words.'].join('\n');
    const reply=()=>harness.submit(caller,{workflow:'legal-v1'},'2');
    messages=[anchor,{...poll,text:numbered.replace('California only','Other')},{...latest,text:'2'}];
    assert.equal((await reply()).status,'unverified');
    messages=[anchor,{...poll,text:numbered},{...latest,text:'2'}];
    assert.equal((await reply()).status,'queued');
    const saved=await ledger.read(caller.owner,matter);
    assert.equal(saved.revision,2);
    assert.deepEqual((saved.state as typeof state).turns.at(-1),{id:'3',text:'2',createdAt:latest.createdAt,inReplyTo:question});
    return;
  }
  const result=await submit(mode==='known work'?{work_id:matter}:mode==='known question'?{reply_to:questionId}:{});
  assert.equal(result.status,'queued');
  assert.equal('work_id' in result&&result.work_id,matter);
  const stored=await ledger.read(caller.owner,matter);
  assert.equal(stored.revision,2);
  assert.equal((stored.state as {turns:{pollId?:string}[]}).turns.at(-1)?.pollId,questionId);
  assert.equal((await submit()).status,'unverified');
  assert.equal((await ledger.read(caller.owner,matter)).revision,2);
});

test('a factual number retries privately and is accepted with its explicit question ID',async()=>{
  const text='How many employees?',q={task:'policy',text,choices:[]};
  const anchor={id:'1',direction:'inbound' as const,text:request,createdAt:new Date(Date.now()-10000).toISOString()};
  const latest={...anchor,id:'3',text:'12',createdAt:new Date().toISOString()};
  const history=new History('synthetic',caller.line,async()=>number);
  history.messages=async()=>[anchor,{id:'2',direction:'outbound',text,createdAt:new Date(Date.now()-3000).toISOString(),deliveryStatus:'delivered'},latest];
  const state={caller:{...caller,messageId:'1'},turns:[anchor],planned:1,results:[],questionStatus:'offered',
    scope:{question:q,tasks:[{key:q.task,type:'privacy_policy',action:'wait'}]}};
  let updates=0;
  const ledger={workForOwner:async()=>[{matter,turn:'1',revision:1}],read:async()=>({revision:1,state,stateVersion:1}),
    update:async()=>{updates++;return 'applied';},claim:async()=>null,jobOutcome:async()=>({status:'done'})};
  const harness=new LegalHarness({ledger,history,send:async()=>{}} as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const input={workflow:'legal-v1',work_id:matter};
  const missing=await harness.submit(caller,input,'12');
  assert.equal('reason' in missing&&missing.reason,'reply_missing_question_id');
  const status=await harness.submit(caller,{...input,status_only:true},'12');
  assert.equal(updates,0);
  assert.equal((await harness.submit(caller,{...input,reply_to:'question_id' in status&&status.question_id},'12')).status,'queued');
  assert.equal(updates,1);
});
