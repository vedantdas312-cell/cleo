import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {agentId,inbox} from '../scripts/external-test/inbox.mjs';
import {testTools} from '../scripts/external-test/brain.mjs';

const api='https://onkeiki.com/api/v1';
const turn={agentId,turnId:'turn-1',turnToken:'ht_fixture',heldBack:true,
  keiki:{turnUrl:api+'/turns/turn-1'},messages:[{messageId:'m1',text:'Hi'},{messageId:'m2',text:'Wait',replyToMessageId:'m1'}]};
const signal=new AbortController().signal;
const setup=(config={agent_id:agentId,name:'Teya External Test',harness:'external',harness_config:{mode:'inbox'}})=>{
  const calls=[];
  const worker=inbox('fixture',async(url,options)=>{
    assert.equal(options.redirect,'error');
    calls.push({url,auth:options.headers.authorization,body:options.body&&JSON.parse(options.body)});
    return Response.json(url.endsWith('/config')?config:{ok:true});
  });
  return {worker,calls};
};
test('pull refuses production and uses only the bound key to claim',async()=>{
  await assert.rejects(setup({agent_id:'live'}).worker.verify());
  const {worker,calls}=setup();
  await worker.verify();await worker.poll(signal);
  assert.equal(calls[1].url,api+'/harness/inbox/next?wait=25&leaseMs=60000');
  assert.equal(calls[1].auth,'Bearer fixture');
});
test('wrong agent, credential or turn URL never receives a token',async()=>{
  const {worker,calls}=setup();
  for(const patch of [{agentId:'live'},{turnToken:null},{turnId:'..'},{keiki:{turnUrl:'https://example.org'}}])
    await assert.rejects(worker.handle({...turn,...patch},assert.fail,signal));
  assert.deepEqual(calls,[]);
});
test('non-held, silent, flagged and expired turns fail closed without inference',async()=>{
  for(const patch of [{heldBack:false},{heldBack:undefined},{silent:true},{quietLoop:true},{screening:{flagged:true}},
    {deadline:new Date(1).toISOString()},{messages:[{silent:true,text:'notice',messageId:'n'}]}]){
    const {worker,calls}=setup();
    await assert.rejects(worker.handle({...turn,...patch},assert.fail,signal));
    assert.deepEqual(calls.map(c=>[c.url,c.body.status]),[[turn.keiki.turnUrl+'/complete','failed']]);
  }
});
test('structured messages and a single stable answer survive a reclaimed turn',async()=>{
  const {worker,calls}=setup();
  for(const turnToken of ['ht_first','ht_second']){
    await worker.handle({...turn,turnToken},async({current})=>{
      assert.deepEqual(current.map(m=>[m.text,m.replyTo]),[['Hi',undefined],['Wait','m1']]);
      return 'Hello';
    },signal);
  }
  assert.deepEqual(calls.map(c=>c.url.split('/').pop()),['messages','complete','messages','complete']);
  assert.equal(calls[0].body.idempotencyKey,calls[2].body.idempotencyKey);
  assert.equal(calls[2].auth,'Bearer ht_second');
  assert.equal(calls[3].body.status,'completed');
});
test('failed or cancelled inference never yields a successful answer',async()=>{
  for(const fail of [true,false]){
    const {worker,calls}=setup();
    const abort=new AbortController();
    await assert.rejects(worker.handle(turn,async()=>{if(fail)throw Error();abort.abort();return 'stale';},abort.signal));
    assert.deepEqual(calls.map(c=>c.body.status),['failed']);
  }
});
const config=JSON.parse(readFileSync('config/cleo-skill-tools.json','utf8'));
const bundle={tools:[...config.tools,...config.code_tools,config.legal_harness.tool],skills:{sample:'fixture'}};
test('intake receives all original messages once, ignoring model-provided IDs and preserving the exact question',async()=>{
  let runs=0;
  const t=testTools(bundle,turn,async input=>{
    assert.equal(input,turn);runs++;return {question:{text:'What should the agreement cover?',choices:[]}};
  });
  for(let i=0;i<2;i++)await t.handlers.manage_legal_work({workflow:'legal-v1',work_id:'wrong'});
  assert.equal(await t.reply('Started!'),'What should the agreement cover?');
  assert.equal(runs,1);
});
test('private actions are disabled even when requested through a valid tool schema',async()=>{
  const t=testTools(bundle,turn,assert.fail);
  assert.equal(t.tools.length,23);
  assert.equal((await t.handlers.read_skill({slug:'sample'})).reference,'fixture');
  await assert.rejects(t.handlers.read_skill({slug:'constructor'}));
  assert.equal((await t.handlers.review_invitation({})).status,'unavailable');
  assert.match(await t.reply('Sent!'),/unavailable/);
});
test('the two recorded handoff scenarios preserve the same client inputs including the later hold',()=>{
  const read=file=>JSON.parse(readFileSync('evals/'+file+'.json','utf8')).turns.filter(t=>t.role==='user').map(t=>t.content);
  const control=read('passing_control');
  assert.deepEqual(read('failed_retry'),control);
  assert.ok(control.some(text=>text.includes('Hold the NDA')));
});
