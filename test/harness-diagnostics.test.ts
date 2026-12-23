import assert from 'node:assert/strict';
import test from 'node:test';
import {sha256} from '../src/docx.ts';
import {LegalHarness} from '../src/harness/service.ts';
import {harnessUnverifiedReasons, type HarnessUnverifiedReason} from '../src/harness/reasons.ts';

const caller={owner:'owner',agent:'agent',line:'line',auth:'signed' as const,messageId:'latest'};
const workId='a'.repeat(64);
const question={task:'task',text:'Sensitive question',choices:['Sensitive choice','Other choice']};
const questionId=sha256(JSON.stringify([caller.owner,workId,'prior',question.task,question.text,question.choices]));

function fixture(text:string, questionStatus?:'offered'|'unknown'){
  const state={planned:1,scope:{question,tasks:[]},questionStatus,results:[],
    turns:[{id:'prior',text:'Private history',createdAt:'2026-01-01T10:00:00Z'}]};
  const prohibited=()=>{throw Error('Rejected input changed work or started a job.');};
  const harness=new LegalHarness({
    ledger:{read:async()=>({revision:1,state}),workForOwner:async()=>[],
      jobOutcome:async()=>({status:'queued',taskContinuityFailed:false}),
      update:prohibited,claim:prohibited},
    history:{latest:async()=>({id:'latest',text,createdAt:'2026-01-02T10:00:00Z'})},
  } as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  return harness;
}

async function rejects(harness:LegalHarness,input:unknown,expected:HarnessUnverifiedReason,hint:RegExp){
  const reported:HarnessUnverifiedReason[]=[];
  const result=await harness.submit(caller,input,undefined,reason=>reported.push(reason));
  assert.deepEqual(reported,[expected]);
  assert.ok(harnessUnverifiedReasons.includes(expected));
  assert.equal(result.status,'unverified');
  assert.equal('reason' in result&&result.reason,expected);
  assert.match(String(result.instruction),hint);
  assert.doesNotMatch(JSON.stringify(result),/Sensitive|Private history|customer-private|[0-9a-f]{64}/);
}

test('invalid input diagnostics expose only allowlisted field categories and safe corrections',async()=>{
  const harness=fixture('Private history');
  await rejects(harness,'customer-private','arguments_not_object',/JSON object/);
  await rejects(harness,{workflow:'legal-v1',new_work:true,'customer-private':'customer-private'},
    'arguments_unknown_field',/Omit keys outside/);
  await rejects(harness,{workflow:'customer-private'},'invalid_workflow',/workflow to legal-v1/);
  await rejects(harness,{workflow:'legal-v1',new_work:'customer-private'},'invalid_new_work',/JSON boolean/);
  await rejects(harness,{workflow:'legal-v1',work_id:'customer-private'},'invalid_work_id',/verified tool result/);
  await rejects(harness,{workflow:'legal-v1',status_only:'customer-private'},'invalid_status_only',/verified status lookup/);
  await rejects(harness,{workflow:'legal-v1',status_only:true,work_id:workId,reply_to:questionId},
    'status_only_extra_binding',/keep status_only=true/);
});

test('poll diagnostics distinguish binding, choice and dispatch without admitting a vote',async()=>{
  const harness=fixture('[Poll option selected: Sensitive choice]','offered');
  const input={workflow:'legal-v1',work_id:workId};
  await rejects(harness,input,'reply_missing_question_id',/status_only=true/);
  await rejects(harness,{...input,reply_to:'b'.repeat(64)},'reply_question_mismatch',/Never match by a choice alone/);
  await rejects(fixture('[Poll option selected: customer-private]','offered'),
    {...input,reply_to:questionId},'reply_option_mismatch',/Do not convert it to another choice/);
  await rejects(fixture('[Poll option selected: Sensitive choice]','unknown'),
    {...input,reply_to:questionId},'reply_question_unconfirmed',/Do not retry/);
  const lookup=await harness.submit(caller,{...input,status_only:true});
  assert.equal('question_id' in lookup&&lookup.question_id,questionId);
  assert.deepEqual('pending' in lookup&&lookup.pending,question);
});
