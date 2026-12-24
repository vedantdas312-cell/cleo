import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {Pool} from 'pg';
import {PostgresStore} from '../src/store.ts';
import {LegalSkillLibrary} from '../src/legal-skills.ts';
import {DraftSkillGate} from '../src/draft-skill-gate.ts';
import {HarnessLedger} from '../src/harness/ledger.ts';
import {LegalHarness} from '../src/harness/service.ts';
import {requiredSkills,validateScope,type RecordOfWork,type Run,type Scope,type Task} from '../src/harness/plan.ts';
import {plainFact} from '../src/harness/recovery.ts';
import {workerNotices} from '../src/harness/worker-notice.ts';
import type {Message} from '../src/handoff/history.ts';
import type {Outgoing} from '../src/harness/transport.ts';
import {inspectDocx} from '../src/docx.ts';

// Slice 2 interruption matrix. Keiki steering may batch a burst into one
// turn or queue a correction behind a running turn, and Maru passes
// corrections to the worker (onkeiki.com/blog/maru.md,
// onkeiki.com/docs/slack-agents.md), so the backend must treat separate
// fact messages, mid-draft corrections, holds, releases, cancels and
// side questions as first-class bound turns. Fixtures are synthetic.
const notices=workerNotices('synthetic');
const matter='a'.repeat(64);
const caller={owner:'owner',agent:'agent',line:'line',auth:'signed' as const,messageId:'1'};
const row=(id:number,text:string,direction:Message['direction']='inbound'):Message=>({
  id:String(id),text,direction,createdAt:new Date(Date.UTC(2026,1,1,12,id)).toISOString(),
  ...(direction==='outbound'?{deliveryStatus:'delivered'}:{}),
});
const task=(key:string,type:string,action:string,delivery='here'):Task=>({
  key,group:key,type:type as Task['type'],action:action as Task['action'],delivery:delivery as Task['delivery'],
  objective:'Draft the '+key+'.',authority:null,immediate:null,gaps:[],
  decision:'Client request.',specialists:[],
});
const draftingScope:Scope={goal:'Agreement and NDA',depth:'Short',facts:[],
  tasks:[task('agreement','commercial_agreement','prepare'),task('nda','nda','prepare')],
  question:null};

function fixture(rows:Message[],priorOverrides:Record<string,unknown>={}){
  const [anchor]=rows,latest=rows.at(-1)!;
  const prior={caller:{...caller,messageId:anchor.id},turns:[anchor],planned:1,
    results:[],scope:draftingScope,...priorOverrides};
  const writes:unknown[][]=[];
  const ledger={workForOwner:async()=>[{matter,revision:1,turn:anchor.id,pending:false,
      types:['commercial_agreement','nda']}],
    read:async()=>({revision:1,stateVersion:1,state:prior}),
    update:async(...args:unknown[])=>{writes.push(args);return 'applied';},
    noteRecoveryAsk:async()=>1,
    jobOutcome:async()=>({status:'done',taskContinuityFailed:false,internalNoticeFailed:false,acceptedFileKeys:[]}),
    claim:async()=>null};
  const history={latest:async()=>latest,verifiedForTool:async()=>({latest,messages:rows})};
  const harness=new LegalHarness({ledger,history,
    send:Object.assign(async()=>{},{matchesNotice:notices.matches,stampNotice:notices.stamp}),
  } as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const submit=(binding:Record<string,unknown>={workflow:'legal-v1',work_id:matter})=>
    harness.submit({...caller,messageId:latest.id},binding,latest.text!);
  return {submit,writes,prior};
}

test('plain facts are declarative and carry no authority words',()=>{
  for(const text of ['The price is $5,000.','Payment is 30% upfront, 70% on delivery.',
    'Change the price to $6,000.','The other party is Acme Ltd.','The term runs for 12 months.',
    'Make it monthly instead.'])
    assert.equal(plainFact(text),true,text);
  for(const text of ['Release the NDA.','Send it to them.','Hold the NDA.','Cancel everything.',
    'Draft the NDA too.','I need an NDA.','Can you review my lease?','What does indemnity mean?',
    'Don’t draft the NDA.','The price for my other company is $5,000.','yes','Oregon'])
    assert.equal(plainFact(text),false,text);
});

test('a bound mid-draft correction captures facts sent as separate messages',async()=>{
  const rows=[row(1,'Draft a freelance agreement and an NDA.'),
    row(3,'The price is $5,000.'),
    row(5,'What does indemnity mean?'),
    row(7,'Payment is 30% upfront, 70% on delivery.'),
    row(9,'Change the price to $6,000.')];
  const {submit,writes}=fixture(rows);
  assert.equal((await submit()).status,'queued');
  assert.equal(writes.length,1);
  const state=writes[0][4] as RecordOfWork;
  const turn=state.turns.at(-1)!;
  assert.equal(turn.text,'Change the price to $6,000.');
  // Both facts land on this matter as context; the side question does not.
  assert.deepEqual(turn.context?.map(fact=>fact.text),
    ['The price is $5,000.','Payment is 30% upfront, 70% on delivery.']);
  const events=writes[0][7] as {capture:string[]};
  assert.deepEqual(events.capture,['3','7']);
});

test('an intervening hold is captured deterministically while drafting',async()=>{
  const rows=[row(1,'Draft a freelance agreement and an NDA.'),
    row(3,'Hold the NDA.'),
    row(5,'The price is $6,000.')];
  const {submit,writes}=fixture(rows);
  assert.equal((await submit()).status,'queued');
  const state=writes[0][4] as RecordOfWork;
  assert.equal(state.turns.at(-1)?.recoveredPauses?.[0].task,'nda');
});

test('an intervening release cannot ride in as context',async()=>{
  const rows=[row(1,'Draft a freelance agreement and an NDA.'),
    row(3,'Release the NDA and send it.'),
    row(5,'Change the price to $6,000.')];
  const {submit,writes}=fixture(rows);
  const result=await submit();
  assert.equal(result.status,'unverified');
  assert.equal(writes.length,0);
});

test('facts, holds and releases marked new_work do not fork while drafting',async()=>{
  for(const text of ['The price is $6,000.','Hold the NDA.','Draft the NDA too.',
    'Cancel the NDA.','Payment is 30% upfront.']){
    const rows=[row(1,'Draft a freelance agreement and an NDA.'),row(5,text)];
    const {submit,writes}=fixture(rows);
    const result=await submit({workflow:'legal-v1',new_work:true});
    // Either the fork guard asks Maru to resolve the existing work, or
    // thread recovery binds the turn to that same matter. Never a fork.
    if(result.status==='resolve_work')assert.equal(writes.length,0,text);
    else{
      assert.equal(result.status,'queued',text);
      assert.equal(writes[0][1],matter,text);
    }
  }
});

test('a duplicate correction replay records nothing twice',async()=>{
  const anchor=row(1,'Draft a freelance agreement and an NDA.');
  const correction=row(5,'Change the price to $6,000.');
  const rows=[anchor,correction];
  const {submit,writes}=fixture(rows,{turns:[anchor,correction],planned:2});
  // The ledger read in this fixture reports revision 1; align it with the
  // two recorded turns by replaying against the same matter binding.
  const result=await submit();
  assert.equal(result.status,'recorded');
  assert.equal(writes.length,0);
});

test('thread recovery keeps burst facts on the recovered matter',async()=>{
  const rows=[row(1,'Draft a freelance agreement and an NDA.'),
    row(3,'The price is $5,000.'),
    row(5,'Hold the NDA, draft the freelance agreement.')];
  const latest=rows.at(-1)!;
  const writes:unknown[][]=[];
  const ledger={workForOwner:async()=>[],
    read:async()=>({revision:0,stateVersion:0,state:{}}),
    update:async(...args:unknown[])=>{writes.push(args);return 'applied';},
    claim:async()=>null};
  const history={latest:async()=>latest,verifiedForTool:async()=>({latest,messages:rows})};
  const harness=new LegalHarness({ledger,history,
    send:Object.assign(async()=>{},{matchesNotice:notices.matches,stampNotice:notices.stamp}),
  } as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const result=await harness.submit({...caller,messageId:latest.id},
    {workflow:'legal-v1'},latest.text!);
  assert.equal(result.status,'queued');
  const state=writes[0][4] as RecordOfWork;
  assert.equal(state.turns.length,1);
  assert.deepEqual(state.turns[0].context?.map(fact=>fact.text),
    ['Draft a freelance agreement and an NDA.','The price is $5,000.']);
  assert.deepEqual(state.turns[0].heldDocumentTypes,['nda']);
});

test('naming a held document releases only that document',()=>{
  const state:RecordOfWork={caller,turns:[{id:'a',text:'Draft the NDA too.',createdAt:'2026-01-01'}],
    results:[],scope:{...draftingScope,tasks:[
      task('agreement','commercial_agreement','prepare'),
      task('nda','nda','pause','hold')]}};
  const released:Scope={...draftingScope,tasks:[
    task('agreement','commercial_agreement','prepare'),
    {...task('nda','nda','prepare'),authority:'Draft the NDA too.'}]};
  assert.doesNotThrow(()=>validateScope(released,state));
  const wrongTurn:RecordOfWork={...state,turns:[{id:'a',text:'Draft the agreement too.',createdAt:'2026-01-01'}]};
  assert.throws(()=>validateScope(released,wrongTurn),/hold/);
  const extra:RecordOfWork={...state,turns:[{id:'a',text:'Draft the NDA too and send it to them.',createdAt:'2026-01-01'}]};
  assert.throws(()=>validateScope({...released,tasks:[
    released.tasks[0],{...released.tasks[1],authority:'Draft the NDA too and send it to them.'}]},extra),/hold/);
  // Cancelling a held document stays allowed without a release grant.
  const cancelled:Scope={...draftingScope,tasks:[
    task('agreement','commercial_agreement','prepare'),task('nda','nda','cancel','hold')]};
  assert.doesNotThrow(()=>validateScope(cancelled,state));
});

test('a named release must identify one document and cannot release another hold',()=>{
  const check=(text:string,types:string[],release:number[])=>{
    const held=types.map((type,i)=>task('doc'+i,type,'pause','hold'));
    const state:RecordOfWork={caller,turns:[{id:'a',text,createdAt:'2026-01-01'}],
      results:[],scope:{...draftingScope,tasks:held}};
    validateScope({...draftingScope,tasks:held.map((t,i)=>release.includes(i)?
      {...task(t.key,t.type,'prepare'),authority:text}:t)},state);
  };
  const pair=['nda','terms_of_use'];
  assert.doesNotThrow(()=>check('Unhold the NDA.',pair,[0]));
  assert.doesNotThrow(()=>check('Send the terms now.',pair,[1]));
  assert.throws(()=>check('Release the NDA.',pair,[1]),/hold/);
  assert.throws(()=>check('Send it now.',pair,[0]),/hold/);
  assert.throws(()=>check('Unhold the NDA.',pair,[1]),/hold/);
  assert.throws(()=>check('Unhold the NDA.',pair,[0,1]),/hold/);
  assert.throws(()=>check('Unhold the NDA after approval.',pair,[0]),/hold/);
  assert.throws(()=>check('Unhold it.',pair,[0]),/hold/);
  assert.doesNotThrow(()=>check('Unhold it.',['nda'],[0]));
  assert.throws(()=>check('Draft the NDA too.',['nda','nda'],[0]),/hold/);
  assert.throws(()=>check('Draft the NDA too.',['nda','nda'],[0,1]),/hold/);
  assert.throws(()=>check('Draft the contractor agreement too.',
    ['commercial_agreement','commercial_agreement'],[1]),/hold/);
});

const database=process.env.INTAKE_TEST_DATABASE_URL;
test('changing the price mid-draft supersedes the running job and delivers once',
  {skip:!database},async(t:TestContext)=>{
  const namespace='teya_interrupt_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+namespace});
  const store=new PostgresStore(database!);
  await store.pool.end();
  store.pool=pool;
  t.after(async()=>{await pool.query('DROP SCHEMA IF EXISTS '+namespace+' CASCADE');await pool.end();});
  await pool.query('CREATE SCHEMA '+namespace);
  await store.migrate();
  const ledger=new HarnessLedger(pool);
  await ledger.init();
  const sent:Outgoing[]=[];
  const anchor=row(1,'Draft a freelance agreement for $5,000 and an NDA. Hold the NDA.');
  const fact=row(3,'Payment is 30% upfront, 70% on delivery.');
  const correction=row(5,'Change the price to $6,000.');
  let rows:Message[]=[anchor];
  const history={latest:async()=>rows.at(-1)!,
    verifiedForTool:async()=>({latest:rows.at(-1)!,messages:rows})};
  const scopeFor=(turns:number):Scope=>({goal:'Agreement',depth:'Short',facts:[],
    tasks:[task('agreement','commercial_agreement','prepare'),task('nda','nda','pause','hold')],
    question:null});
  const intakePrompts:string[]=[];
  let composing=0;
  const write:Run=async input=>{
    const data=JSON.parse(input.prompt);
    if(data.catalog){
      intakePrompts.push(input.prompt);
      const scope=scopeFor(data.turns.length);
      return JSON.stringify({...scope,tasks:scope.tasks.map(item=>({...item,immediate:false,authority:false}))});
    }
    composing++;
    if(composing===1){
      // The first draft is still being written when the correction lands.
      await new Promise<void>(resolve=>input.signal!.addEventListener('abort',()=>resolve(),{once:true}));
      throw Error('Superseded while drafting.');
    }
    return JSON.stringify({items:[{key:'agreement',summary:'Price updated.',answer:null,
      draft:{title:'Freelance Agreement',blocks:[{kind:'heading',text:'Fees'},
        {kind:'paragraph',text:'The fee is $6,000, payable 30% upfront and 70% on delivery.'}]},
      skills_applied:requiredSkills('commercial_agreement').map(id=>({id,where:'Fees'})),
      openSections:[],citations:[]}]});
  };
  const review:Run=async({prompt})=>{
    const data=JSON.parse(prompt);
    return JSON.stringify(data.candidate?{approved:true,issues:[]}:
      {covered:data.sources.map((s:{id:string})=>s.id),expectations:['Check latest instructions'],findings:[],openItems:[]});
  };
  const harness=new LegalHarness({ledger,store,history,write,review,
    send:Object.assign(async(_owner:string,_id:string,_key:string,out:Outgoing)=>{sent.push(out);},
      {matchesNotice:notices.matches,stampNotice:notices.stamp}),
    gate:new DraftSkillGate('test-only'),library:new LegalSkillLibrary(),waitMs:150,
  } as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  t.after(()=>harness.stop());
  const first=await harness.submit({...caller,messageId:anchor.id},{workflow:'legal-v1',new_work:true},anchor.text!);
  const work_id=String('work_id' in first&&first.work_id);
  for(let i=0;i<100&&composing<1;i++)await wait(15);
  assert.equal(composing,1);
  rows=[anchor,fact,correction];
  const second=await harness.submit({...caller,messageId:correction.id},
    {workflow:'legal-v1',work_id},correction.text!);
  assert.ok(['queued','recorded'].includes(String(second.status)));
  for(let i=0;i<200;i++){
    const open=await pool.query("SELECT status FROM teya_harness_jobs WHERE status NOT IN ('done','superseded')");
    if(!open.rowCount)break;
    await wait(15);
  }
  // Exactly one delivery: the revised agreement. The held NDA never drafts.
  assert.equal(sent.length,1);
  assert.match(String(sent[0].filename),/agreement/);
  const paragraphs=(await inspectDocx(sent[0].bytes!)).paragraphs.map(p=>p.text).join('\n');
  assert.match(paragraphs,/\$6,000/);
  assert.doesNotMatch(paragraphs,/\$5,000/);
  // The separate payment fact reached the re-plan as context.
  assert.match(intakePrompts.at(-1)!,/30% upfront/);
  const saved=(await ledger.read('owner',work_id)).state as RecordOfWork;
  assert.equal(saved.turns.length,2);
  assert.deepEqual(saved.turns[1].context?.map(item=>item.text),[fact.text]);
  assert.equal(saved.results.filter(result=>result.key==='nda').length,0);
  // Replaying the same correction starts no new work and sends nothing.
  const replay=await harness.submit({...caller,messageId:correction.id},
    {workflow:'legal-v1',work_id},correction.text!);
  assert.equal(replay.status,'recorded');
  assert.equal(sent.length,1);
});
