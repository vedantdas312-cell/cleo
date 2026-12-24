import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import type {Message} from '../src/handoff/history.ts';
import type {HarnessJob} from '../src/harness/ledger.ts';
import {validateScope, type RecordOfWork, type Scope, type Task} from '../src/harness/plan.ts';
import {clarification, questionText} from '../src/harness/question-relay.ts';
import {LegalHarness} from '../src/harness/service.ts';

const matter='a'.repeat(64);
const caller={owner:'owner',agent:'agent',line:'line',auth:'signed' as const};
const binding={workflow:'legal-v1',work_id:matter};
const seed=0x5eeda11;
const anchorText='Draft a freelance agreement and an NDA.';
const messages=(...texts:string[]):Message[]=>texts.map((text,index)=>({
  id:'message-'+index,text,direction:'inbound',createdAt:new Date(Date.UTC(2026,1,1,0,index)).toISOString(),
}));
const task=(key:string,type:Task['type']):Task=>({
  key,group:key,type,action:'prepare',delivery:'here',objective:'Draft the '+key+'.',
  authority:null,immediate:null,gaps:[],decision:'Requested.',specialists:[],
});
const scope:Scope={goal:'Agreement and NDA',depth:'Short',facts:[],question:null,
  tasks:[task('agreement','commercial_agreement'),task('nda','nda')]};
const question={task:'agreement',text:'What should the agreement cover?',choices:[]};
const waitingScope:Scope={...scope,question,tasks:[
  {...scope.tasks[0],action:'wait',gaps:[question.text]},scope.tasks[1],
]};

// Only the I/O boundaries are faked. Cleo decides routing, replay, catch-up,
// scope validity and whether a claimed job still owns the current revision.
function fixture(rows:Message[],pending=false){
  const [anchor]=rows;
  let revision=1;
  let state:RecordOfWork={
    caller:{...caller,messageId:anchor.id},turns:[{...anchor,text:anchor.text!}],
    planned:1,results:[],scope:pending?waitingScope:scope,
    ...(pending?{questionStatus:'offered' as const}:{}),
  };
  let reads=0;
  let claimed:HarnessJob|null=null;
  const mutations:string[]=[];
  const claimCalls:string[]=[];
  const effects:string[]=[];
  const ledger={
    workForOwner:async(_owner:string,{eventId}:{eventId:string})=>[{
      matter,revision,turn:state.turns.at(-1)!.id,pending:!!state.scope?.question,
      types:['commercial_agreement','nda'],recorded:state.turns.some(turn=>turn.id===eventId),
    }],
    read:async(_owner:string,id:string)=>{
      reads++;
      assert.equal(id,matter);
      return {revision,stateVersion:revision,state:structuredClone(state)};
    },
    update:async(_owner:string,id:string,event:string,expected:number,next:RecordOfWork)=>{
      mutations.push(event);
      assert.equal(id,matter);
      assert.equal(expected,revision);
      revision++;
      state=structuredClone(next);
      return 'applied' as const;
    },
    claim:async(_lease:number,owner?:string)=>{
      claimCalls.push(owner?'submit':'poll');
      if(owner)return null;
      const job=claimed;
      claimed=null;
      return job;
    },
    jobOutcome:async()=>({status:'queued',taskContinuityFailed:false,
      internalNoticeFailed:false,acceptedFileKeys:[]}),
    noteRecoveryAsk:async()=>{mutations.push('recovery-ask');return 1;},
    save:async()=>{mutations.push('save');return false;},
    finish:async()=>{mutations.push('finish');},
    retry:async()=>{mutations.push('retry');},
    deliver:async()=>{effects.push('deliver');return 'withheld';},
  };
  const latest=rows.at(-1)!;
  const options={
    history:{latest:async()=>latest,verifiedForTool:async()=>({latest,messages:rows})},
    write:async()=>{effects.push('draft-or-plan');throw Error('Unexpected model call');},
    review:async()=>{effects.push('review');throw Error('Unexpected review');},
    send:async()=>{effects.push('send');},
  };
  const worker=(io:typeof ledger)=>new LegalHarness({
    ...options,ledger:io,
  } as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const harness=worker(ledger);
  const staleJob={...caller,matter,revision:1,kind:'legal',payload:{},leaseId:'old-lease',attempt:1};
  return {
    submit:(args:Record<string,unknown>=binding)=>
      harness.submit({...caller,messageId:latest.id},args,latest.text!),
    async pollOldJob(){
      claimed=staleJob;
      const before=reads;
      await harness.poll();
      assert.equal(reads,before+1,'the claimed stale job checked its revision');
    },
    startOldWorker(){
      const loaded=Promise.withResolvers<void>();
      const resume=Promise.withResolvers<void>();
      let checks=0;
      const oldWorker=worker({...ledger,
        claim:async()=>staleJob,
        read:async(...args:Parameters<typeof ledger.read>)=>{
          const snapshot=await ledger.read(...args);
          if(++checks===1){
            loaded.resolve();
            await resume.promise;
          }
          return snapshot;
        },
      });
      const done=oldWorker.poll();
      return {
        loaded:Promise.race([loaded.promise,done.then(()=>assert.fail('Old worker did not load a revision'))]),
        async finish(){
          resume.resolve();
          await done;
          assert.equal(checks,2,'a separate worker rechecked ownership before drafting');
        },
      };
    },
    snapshot:()=>structuredClone({revision,state}),mutations,claimCalls,effects,
  };
}

test('retry regression: an open question stays open after typed assent and borrowed reply IDs',async()=>{
  const rig=fixture(messages(anchorText,'yeah everything'),true);
  const initial=rig.snapshot();
  const status=await rig.submit({...binding,status_only:true});
  assert.ok('question_id' in status && typeof status.question_id==='string');
  const offer=clarification(matter,status.question_id,question);
  assert.deepEqual(offer.choices,[]);
  assert.equal(questionText(question),question.text);
  assert.match(offer.instruction,/With no choices send the entire text once/);

  // The text is not a native poll vote. Without a verified matter binding
  // a worker cannot use it to start independent work.
  assert.equal((await rig.submit({workflow:'legal-v1'})).status,'resolve_work');
  for(const reply_to of ['message-1','ee111111-2222-4333-8444-555555555555']){
    const result=await rig.submit({...binding,reply_to});
    assert.equal(result.status,'unverified');
    assert.ok('reason' in result);
    assert.equal(result.reason,'invalid_reply_to');
  }
  const missingWork=await rig.submit({workflow:'legal-v1',reply_to:offer.question_id});
  assert.equal(missingWork.status,'unverified');
  assert.ok('reason' in missingWork);
  assert.equal(missingWork.reason,'reply_missing_work');

  assert.deepEqual(rig.snapshot(),initial);
  assert.deepEqual(rig.mutations,[]);
  assert.deepEqual(rig.claimCalls,[]);
  assert.deepEqual(rig.effects,[]);
});

test('UUID poll bindings cannot alter open questions or drafting matters',async()=>{
  await fc.assert(fc.asyncProperty(
    fc.uuid(),fc.boolean(),
    fc.constantFrom('yeah everything','[Poll option selected: Agreement only]','2'),
    async(reply_to,pending,text)=>{
      const rig=fixture(messages(anchorText,text),pending);
      const initial=rig.snapshot();
      const result=await rig.submit({...binding,reply_to});
      assert.equal(result.status,'unverified');
      assert.ok('reason' in result);
      assert.equal(result.reason,'invalid_reply_to');
      assert.deepEqual(rig.snapshot(),initial);
      assert.deepEqual(rig.mutations,[]);
      assert.deepEqual(rig.claimCalls,[]);
      assert.deepEqual(rig.effects,[]);
    },
  ),{seed,numRuns:60});
});

test('corrections retain burst facts and NDA hold; replay and stale jobs cannot change work',async()=>{
  const burst=['Payment is 30% upfront, 70% on delivery.','Hold the NDA.',
    'The fee is $5,000.','What does indemnity mean?'];
  const followUps=['replay','poll-stale','invalid-reply'] as const;
  await fc.assert(fc.asyncProperty(
    fc.shuffledSubarray(burst,{minLength:burst.length,maxLength:burst.length}),
    fc.shuffledSubarray([...followUps],{minLength:followUps.length,maxLength:followUps.length}),
    fc.array(fc.constantFrom(...followUps),{maxLength:5}),fc.uuid(),fc.boolean(),
    async(context,ordered,extra,reply_to,alreadyClaimed)=>{
      const correction='Change payment to 50% upfront and 50% on delivery, with two revision rounds.';
      const rows=messages(anchorText,...context,correction);
      const rig=fixture(rows);
      const oldWorker=alreadyClaimed?rig.startOldWorker():undefined;
      const queued=await (async()=>{
        try{
          await oldWorker?.loaded;
          return await rig.submit();
        }finally{
          await oldWorker?.finish();
        }
      })();
      assert.equal(queued.status,'queued');
      assert.ok('work_id' in queued);
      assert.equal(queued.work_id,matter);
      const applied=rig.snapshot();
      assert.equal(applied.revision,2);
      assert.deepEqual(applied.state.turns.map(turn=>turn.id),[rows[0].id,rows.at(-1)!.id]);
      const turn=applied.state.turns.at(-1)!;
      assert.equal(turn.text,correction);
      assert.deepEqual(turn.context?.map(fact=>fact.text),
        context.filter(text=>text.startsWith('Payment ')||text.startsWith('The fee ')));
      assert.deepEqual(turn.recoveredPauses?.map(pause=>pause.task),['nda']);
      assert.throws(()=>validateScope(scope,applied.state),/recovered hold/);
      const agreementOnly:Scope={...scope,tasks:[
        scope.tasks[0],{...scope.tasks[1],action:'pause',delivery:'hold'},
      ]};
      assert.doesNotThrow(()=>validateScope(agreementOnly,applied.state));

      for(const step of [...ordered,...extra]){
        if(step==='replay')assert.equal((await rig.submit()).status,'recorded');
        else if(step==='poll-stale')await rig.pollOldJob();
        else assert.equal((await rig.submit({...binding,reply_to})).status,'unverified');
        assert.deepEqual(rig.snapshot(),applied);
        assert.deepEqual(rig.mutations,[turn.id]);
        assert.equal(rig.claimCalls.filter(call=>call==='submit').length,1);
        assert.deepEqual(rig.effects,[]);
      }
    },
  ),{seed,numRuns:60});
});
