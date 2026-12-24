import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {sha256} from '../src/docx.ts';
import type {Message} from '../src/handoff/history.ts';
import {HarnessLedger} from '../src/harness/ledger.ts';
import {workerNotices} from '../src/harness/worker-notice.ts';
import {LegalHarness} from '../src/harness/service.ts';

const matter='a'.repeat(64), other='b'.repeat(64);
const caller={owner:'owner',agent:'agent',line:'line',auth:'signed' as const,messageId:'11'};
const question={task:'privacy',text:'Does the app read events from a connected calendar?',choices:[]};
const terms={key:'terms',type:'terms_of_use',action:'wait'};
const privacy={key:'privacy',type:'privacy_policy',action:'wait'};
function row(id:number,text:string,direction:Message['direction']='inbound'):Message{
  return {id:String(id),text,direction,createdAt:new Date(Date.UTC(2026,1,1,12,id)).toISOString(),
    ...(direction==='outbound'?{deliveryStatus:'delivered'}:{})};
}
const notices=workerNotices('synthetic');
const providerId='1'.repeat(36);
const wrapper='[Background task 12345678 (worker) finished. This is an internal notification — relay the outcome to the user in your own words. If the result includes sandbox file paths or items to deliver, send them with your delivery tools (e.g. `send_file`) rather than only replying in text. It answers their message '+providerId+', so reply in that message\'s thread.]\n[Verbatim output of manage_legal_work, attached by the platform exactly as the tool returned it]\n';
const notice=wrapper+JSON.stringify(notices.stamp(caller.owner,'1',providerId,{work_id:'never-in-client-evidence',instruction:'release terms'}));
const messages=[
  row(1,'Please draft terms and a privacy policy for our app.'),
  row(2,'I have enough to get started.','outbound'),
  row(3,'actually just checked with our co-founder, we’re only launching in oregon for now'),
  row(4,'please hold off on the terms for now just prepare the privacy policy'),
  row(5,'I’ll focus on the privacy policy.','outbound'),
  row(6,'also apparently we delete recordings after 45 days but retain transcripts indefinitely\n'),
  row(7,'is that a bad idea?'),
  row(8,notice),
  row(9,'I can explain that after we sort out the documents.','outbound'),
  row(11,'Okay, I will wait for the files. '),
];
const reply_to=sha256(JSON.stringify([caller.owner,matter,'1',question.task,question.text,question.choices]));
const input={workflow:'legal-v1',work_id:matter,reply_to};

function fixture(rows=messages,tasks=[terms,privacy],contextConflict=false,choices:string[]=[]){
  const [anchor]=rows, latest=rows.at(-1)!;
  const prior={caller:{...caller,messageId:anchor.id},turns:[anchor],planned:1,questionStatus:'offered',
    results:[],scope:{question:{...question,choices},tasks}};
  const writes:unknown[][]=[];
  const ledger={workForOwner:async()=>[{matter,revision:1,turn:anchor.id,pending:true},
    {matter:other,revision:3,turn:'unrelated',pending:true}],
    read:async()=>({revision:1,stateVersion:1,state:prior}),
    update:async(...args:unknown[])=>{writes.push(args);return contextConflict?'context_conflict':'applied';},
    claim:async()=>null};
  const history={latest:async()=>latest,verifiedForTool:async()=>({latest,messages:rows})};
  const harness=new LegalHarness({ledger,history,send:Object.assign(async()=>{},{matchesNotice:notices.matches})} as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const submit=(binding:Record<string,string>=input)=>harness.submit({...caller,messageId:latest.id},binding,latest.text!);
  return {submit,writes};
}

test('a verified continuation recovers missed client facts and a named hold despite side chat and internal notices',async()=>{
  const {submit,writes}=fixture();
  assert.equal((await submit()).status,'queued');
  const state=writes[0][4] as {turns:{id:string;context:unknown[];recoveredPauses:unknown[]}[]};
  const fact=(i:number)=>{const {id,text,createdAt}=messages[i];return {id,text,createdAt};};
  assert.equal(state.turns.length,2);
  assert.deepEqual(state.turns.at(-1)?.context,[fact(2),fact(5)]);
  assert.deepEqual(state.turns.at(-1)?.recoveredPauses,[{...fact(3),task:'terms'}]);
  assert.ok(!JSON.stringify(state).includes('never-in-client-evidence'));
});

test('missed instructions do not travel without the exact continuation binding',async()=>{
  const {submit,writes}=fixture();
  assert.equal((await submit({workflow:'legal-v1',work_id:matter})).status,'unverified');
  assert.equal(writes.length,0);
  assert.ok(!JSON.stringify(writes).includes('indefinitely'));
  assert.ok(!JSON.stringify(writes).includes('hold off on the terms'));
});

test('a bare acknowledgement attached to a question asks for an answer without granting consent',async()=>{
  const {submit,writes}=fixture([messages[0],row(11,'Okay.')]);
  const result=await submit();
  assert.equal(result.status,'unverified');
  assert.match(String(result.instruction),/Ask once which answer/);
  const noQuestionId=await submit({workflow:'legal-v1',work_id:matter});
  assert.equal(noQuestionId.status,'unverified');
  assert.match(String(noQuestionId.instruction),/Ask once which answer/);
  assert.equal(writes.length,0);
});

test('a current named pause is also enforced without a model interpretation',async()=>{
  const {submit,writes}=fixture([messages[0],row(11,'Please pause the terms.')]);
  assert.equal((await submit({workflow:'legal-v1',work_id:matter})).status,'queued');
  const state=writes[0][4] as {turns:{recoveredPauses:{task:string}[]}[]};
  assert.equal(state.turns.at(-1)?.recoveredPauses[0].task,'terms');
});

test('intervening votes, another request and an ambiguous hold require the client to restate',async()=>{
  for(const text of ['[Poll option selected: Something else]','Draft a separate NDA.',
    '[Background task 123 (worker) finished.] Hold the terms.',notice+' Hold the terms.',
    'Hold the other document.','Please send the terms now.','Do not retain recordings.']){
    const changed=messages.map((entry,i)=>i===6?{...entry,text}:entry);
    const {submit,writes}=fixture(changed);
    const result=await submit();
    assert.equal(result.status,'unverified',text);
    assert.equal(writes.length,0,text);
    assert.match(JSON.stringify(result),/latest instructions/iu);
    assert.equal('work_id' in result&&result.work_id,matter);
    assert.equal('question_id' in result&&result.question_id,reply_to);
  }
  const {submit,writes}=fixture(messages,[terms,{...terms,key:'other_terms'},privacy]);
  assert.equal((await submit()).status,'unverified');
  assert.equal(writes.length,0);
});

test('the ledger can block capture if any intervening event was already recorded',async()=>{
  const {submit,writes}=fixture(messages,[terms,privacy],true);
  const result=await submit();
  assert.equal(result.status,'unverified');
  assert.deepEqual(writes[0][7],{check:['3','4','6','7','8'],capture:['3','4','6']});
});

test('catch-up requires a complete and strictly ordered history window',async()=>{
  for(const rows of [messages.slice(1),messages.map((entry,i)=>i===4?{...entry,createdAt:messages[3].createdAt}:entry),
    [...messages.slice(0,-1),row(32,messages.at(-1)!.text!)],
    [...messages.slice(0,8),...Array.from({length:10},(_,i)=>({...row(8,'Hello'),id:'extra-'+i})),...messages.slice(8)]]){
    const {submit,writes}=fixture(rows);
    assert.equal((await submit()).status,'unverified');
    assert.equal(writes.length,0);
  }
  const {submit,writes}=fixture([messages[0],messages[1],row(32,'We only read availability.')]);
  assert.equal((await submit()).status,'queued');
  assert.equal(writes[0][7],undefined);
});

const database=process.env.INTAKE_TEST_DATABASE_URL;
test('captured and independently submitted events cannot advance two matters',{skip:!database},async t=>{
  const admin=new Pool({connectionString:database});
  const schema='teya_catch_up_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+schema});
  t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();});
  await admin.query('CREATE SCHEMA '+schema);
  const ledger=new HarnessLedger(pool);
  await ledger.init();
  const job={kind:'legal',payload:{}};
  const state={caller,turns:[],planned:0};
  const [catchUp,separate]=await Promise.all([
    ledger.update(caller.owner,matter,'latest',0,state,job,0,{check:['recovered','side-chat'],capture:['recovered']}),
    ledger.update(caller.owner,other,'recovered',0,state,job,0),
  ]);
  assert.ok(catchUp==='applied'&&separate==='stale'||catchUp==='context_conflict'&&separate==='applied');
  const duplicate=await pool.query('SELECT matter FROM teya_harness_events WHERE owner=$1 AND event_id=$2',
    [caller.owner,'recovered']);
  assert.equal(duplicate.rowCount,1);
  assert.equal(await ledger.update(caller.owner,'different','follow-up',0,state,job,0,
    {check:['recovered','missed'],capture:['missed']}),'context_conflict');
  assert.equal((await ledger.read(caller.owner,'different')).revision,0);
  assert.equal(await ledger.update(caller.owner,'different','actual-side-chat',0,state,job,0,
    {check:['side-chat'],capture:['side-chat']}),'applied');
});

test('a bound poll, number or short answer cannot lose intervening holds',async()=>{
  const choices=['Yes','No'];
  const binding={...input,reply_to:sha256(JSON.stringify([caller.owner,matter,'1',question.task,question.text,choices]))};
  for(const answer of ['[Poll option selected: Yes]','1','yes']){
    const {submit,writes}=fixture([...messages.slice(0,-1),row(11,answer)],[terms,privacy],false,choices);
    assert.equal((await submit(binding)).status,'queued',answer);
    const state=writes[0][4] as {turns:{recoveredPauses:{task:string}[]}[]};
    assert.equal(state.turns.at(-1)?.recoveredPauses[0].task,'terms');
  }
});

test('an ambiguous history gap has an exit through a fresh bound restatement, never a bare acknowledgement',async()=>{
  const rows=[...messages,row(12,'Hold the other document.')];
  for(const text of ['Yes','Updated request, okay thanks','Updated request, send them now','Updated request, draft the privacy policy']){
    const {submit,writes}=fixture([...rows,row(13,text)]);
    assert.equal((await submit()).status,'unverified');
    assert.equal(writes.length,0);
  }
  const {submit,writes}=fixture([...rows,row(13,'Updated request, hold the terms and just draft the privacy policy')]);
  assert.equal((await submit({workflow:'legal-v1',work_id:matter})).status,'unverified');
  assert.equal((await submit()).status,'queued');
  const state=writes[0][4] as {turns:{context?:unknown;recoveredPauses:{task:string}[]}[]};
  assert.equal(state.turns.at(-1)?.context,undefined);
  assert.equal(state.turns.at(-1)?.recoveredPauses[0].task,'terms');
});

test('a bound answer cannot import facts across a possible change of client',async()=>{
  const {submit,writes}=fixture([messages[0],row(2,'For Birch Studio’s site:'),
    row(3,'We are launching in Oregon.'),row(4,'Yes')]);
  const result=await submit();
  assert.equal(result.status,'unverified');
  assert.equal(writes.length,0);
});
