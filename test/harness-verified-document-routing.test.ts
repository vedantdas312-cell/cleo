import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {Pool} from 'pg';
import {History,type Message} from '../src/handoff/history.ts';
import {HarnessLedger} from '../src/harness/ledger.ts';
import {intake,type RecordOfWork,type Task} from '../src/harness/plan.ts';
import {LegalHarness} from '../src/harness/service.ts';
import {LegalSkillLibrary} from '../src/legal-skills.ts';

const database=process.env.INTAKE_TEST_DATABASE_URL;
const line='+12025550123';
const number='+12025550124';
const caller={agent:'teya',line,auth:'signed' as const,owner:'owner',messageId:null};
const old='b'.repeat(64);
const workflow='legal-v1';
const connection='line_'+Buffer.from(line).toString('base64url');
const destination='dest_'+Buffer.from(connection+'\n'+number).toString('base64url');
const request='hey can u just make us a freelance contract and a confidentiality agreement for them? idk what to include in either';
const scope='They are also providing illustrations, layouts and photos';
const singleProject='One project for now, we can extend the agreement later';
const hold='Hold on the confidentiality agreement for now, j give us the freelance contract for now - ';

// Keep real history binding and database event claims, with no background
// model, credentials, customer messages, or artifact delivery.
class QueuedLedger extends HarnessLedger{
  override async claim(){return null;}
}
async function fixture(t:TestContext){
  const admin=new Pool({connectionString:database});
  const schema='teya_verified_documents_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+schema});
  await admin.query('CREATE SCHEMA '+schema);
  t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();});
  const ledger=new QueuedLedger(pool);
  await ledger.init();
  const now=Date.now()-60_000;
  const messages:Message[]=[];
  const add=(text:string,direction:Message['direction']='inbound')=>{
    const row={id:String(messages.length+10),text,direction,
      createdAt:new Date(now+1000*messages.length).toISOString()};
    messages.push(row);
    return row;
  };
  const stale={id:'8',text:'Please review this other matter tomorrow.',createdAt:new Date(now-86400_000).toISOString()};
  await ledger.update(caller.owner,old,stale.id,0,{caller:{...caller,messageId:stale.id},turns:[stale],
    planned:1,results:[],scope:{tasks:[{key:'scope_request',type:'answer',action:'wait'}],
      question:{task:'scope_request',text:'What should I review?',choices:[]}}});
  const history=new History('synthetic',line,async owner=>owner===caller.owner?number:undefined,async path=>{
    const url=new URL(String(path)).pathname;
    if(url.endsWith('/connections'))return Response.json({connections:[{id:connection,channel:'imessage'}],nextCursor:null});
    if(url.endsWith('/destinations'))return Response.json({destinations:[{id:destination,conversationId:destination,placement:'conversation'}],nextCursor:null});
    assert.ok(url.endsWith('/'+destination+'/messages'));
    return Response.json({messages,nextCursor:null});
  });
  const harness=new LegalHarness({history,ledger,send:async()=>{throw Error('Unexpected send.');}} as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const submit=(binding:Record<string,string|boolean>={},message=messages.at(-1)!)=>
    harness.submit({...caller,messageId:message.id},{workflow,...binding},message.text!);
  return {add,submit,ledger};
}

test('a fresh conversation cannot update a stale placeholder and recovers delayed work on its own ID',{skip:!database},async t=>{
  const {add,submit,ledger}=await fixture(t);
  add('How should I handle designer payments?');
  add('Tell me what you are considering.','outbound');
  add(request);
  add(scope);
  add(singleProject);
  const denied=await submit({work_id:old});
  assert.equal(denied.status,'unverified');
  assert.equal((await ledger.read(caller.owner,old)).revision,1);
  const first=await submit({new_work:true});
  assert.equal(first.status,'queued');
  assert.ok('work_id' in first&&typeof first.work_id==='string'&&first.work_id!==old);
  const workId=first.work_id;
  const saved=async()=>(await ledger.read(caller.owner,workId)).state as RecordOfWork;
  assert.deepEqual((await saved()).turns[0].context?.map(turn=>turn.text),[request,scope]);
  assert.deepEqual((await saved()).turns[0].recoveredDocumentTypes,['commercial_agreement','nda']);
  add('Alright,');
  assert.equal((await submit({work_id:workId})).status,'acknowledgment');
  add(hold);
  const updated=await submit();
  assert.equal(updated.status,'queued');
  assert.equal('work_id' in updated&&updated.work_id,workId);
  assert.deepEqual((await saved()).turns[1].heldDocumentTypes,['nda']);
  assert.equal((await submit()).status,'recorded');
  assert.equal((await ledger.read(caller.owner,workId)).revision,2);
  assert.equal((await ledger.read(caller.owner,old)).revision,1);
});

test('a bare follow-up after unrelated work stays unbound when authenticated history cannot resolve it',{skip:!database},async t=>{
  const {add,submit,ledger}=await fixture(t);
  add(request);
  add('For a different company called Birch Studio.');
  add(singleProject);
  const bindings:Record<string,string|boolean>[]=[{},{new_work:true},{work_id:old}];
  for(const binding of bindings){
    const result=await submit(binding);
    assert.ok(result.status==='resolve_work'||result.status==='unverified');
    assert.ok(!JSON.stringify(result).includes('"work_id":"'+old+'"'));
  }
  assert.equal((await ledger.workForOwner(caller.owner)).length,1);
});

test('a later scope reply cannot import a request across unbound questions or ambiguous restrictions',{skip:!database},async t=>{
  for(const [text,direction] of [
    ['Have you approved the unrelated design invoice?','outbound'],
    ['Terms only.','inbound'],
    ['Other Client only.','inbound'],
  ] as const){
    const {add,submit,ledger}=await fixture(t);
    add('Can you draft a privacy policy and terms of service for our app?');
    add(text,direction);
    add('Vermont only.');
    assert.equal((await submit({new_work:true})).status,'resolve_work',text);
    assert.equal((await ledger.workForOwner(caller.owner)).length,1,text);
  }
});

test('a verified initial request preserves both website documents and a late, named hold',{skip:!database},async t=>{
  const {add,submit,ledger}=await fixture(t);
  add('Can you draft a privacy policy and terms of service for our app?');
  add('Vermont only.');
  add('Hold off on the terms for now, just prepare the privacy policy.');
  const result=await submit();
  assert.equal(result.status,'queued');
  assert.ok('work_id' in result&&typeof result.work_id==='string');
  const state=(await ledger.read(caller.owner,result.work_id)).state as RecordOfWork;
  const [turn]=state.turns;
  assert.deepEqual(turn.recoveredDocumentTypes,['privacy_policy','terms_of_use']);
  assert.deepEqual(turn.heldDocumentTypes,['terms_of_use']);
  assert.equal(turn.context?.[1].text,'Vermont only.');
});

test('intake repairs an omitted requested document and enforces a pre-plan hold on a second turn',async()=>{
  const state:RecordOfWork={caller:{...caller,messageId:'b'},results:[],turns:[
    {id:'a',text:request,createdAt:'2026-01-01',recoveredDocumentTypes:['commercial_agreement','nda']},
    {id:'b',text:hold,createdAt:'2026-01-02',heldDocumentTypes:['nda']},
  ]};
  const task=(key:string,type:Task['type'])=>({key,type,group:key,objective:'Prepare '+key,
    action:'prepare',delivery:'here',authority:false,immediate:true,gaps:['Jurisdiction'],decision:'Prepare a draft.',specialists:[]});
  const agreement=task('agreement','commercial_agreement');
  const nda=task('nda','nda');
  let attempts=0;
  const result=await intake(async({prompt})=>{
    const input=JSON.parse(prompt);
    if(++attempts===2)assert.deepEqual(input.correction,{reason:'requested_documents',taskKeys:['commercial_agreement','nda']});
    return JSON.stringify({goal:'Prepare contracts.',facts:[],depth:'Plain',question:null,
      tasks:attempts===1?[agreement]:[agreement,nda]});
  },new LegalSkillLibrary(),state,[],undefined,AbortSignal.timeout(5000));
  assert.equal(attempts,2);
  assert.deepEqual(result.tasks.map(({key,action,delivery})=>[key,action,delivery]),[
    ['agreement','prepare','here'],['nda','pause','hold'],
  ]);
  assert.equal(result.tasks[1].immediate,null);
});
