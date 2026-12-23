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

for(const mode of ['no IDs','known work','known question','signed worker'] as const)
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
  const anchor={id:'1',direction:'inbound',text:request,createdAt:stamp(30)};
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
  const result=await submit(mode==='known work'?{work_id:matter}:mode==='known question'?{reply_to:questionId}:{});
  assert.equal(result.status,'queued');
  assert.equal('work_id' in result&&result.work_id,matter);
  const stored=await ledger.read(caller.owner,matter);
  assert.equal(stored.revision,2);
  assert.equal((stored.state as {turns:{pollId?:string}[]}).turns.at(-1)?.pollId,questionId);
  assert.equal((await submit()).status,'unverified');
  assert.equal((await ledger.read(caller.owner,matter)).revision,2);
});
