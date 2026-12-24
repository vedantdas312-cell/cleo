import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { Pool } from 'pg';
import { HarnessLedger } from '../src/harness/ledger.ts';
import { privateMessenger, SupersededBeforeSend } from '../src/harness/transport.ts';
import type { Message } from '../src/handoff/history.ts';

const database = process.env.INTAKE_TEST_DATABASE_URL;
const request: Message = {id:'request', direction:'inbound', text:'Draft the policy.', createdAt:'2026-01-01T10:00:00Z'};
const followUp = (text: string, createdAt = '2026-01-01T10:01:00Z'): Message =>
  ({id:'follow-up', direction:'inbound', text, createdAt});
const output = {text:'Reviewed working copy.', bytes:Buffer.from('synthetic file'), filename:'policy.docx'};
const job = {kind:'test', payload:{}};
const owner = 'test-owner';
const matter = 'test-matter';
const resultKey = 'result-policy';
const requestFingerprint = 'synthetic-fingerprint';
const destination = 'verified-private-thread';

async function setup(t: TestContext) {
  const namespace = 'test_teya_delivery_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({connectionString:database, options:'-c search_path=' + namespace});
  t.after(async () => {
    try { await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE'); }
    finally { await pool.end(); }
  });
  await pool.query('CREATE SCHEMA ' + namespace);
  const ledger = new HarnessLedger(pool);
  await ledger.init();
  assert.equal(await ledger.update(owner,matter,request.id,0,{},job),'applied');
  const first = await ledger.claim();
  assert.ok(first);
  return {ledger,pool,first};
}

test('a later bare acknowledgement never masks a change, answer or ambiguous turn', async () => {
  let latest = followUp('Thanks!');
  let between:Message[]=[];
  let posts = 0;
  const send = privateMessenger({destination:async()=>destination, messages:async()=>[request,...between,latest]},
    'test-only', async () => {
      posts++;
      return Response.json({status:'accepted',conversationId:destination,operationId:'op'},{status:201});
    });
  const attempt = () => send(owner,request.id,resultKey,output,new AbortController().signal);
  await attempt();
  latest=followUp('Alright,');
  await attempt();
  latest=followUp('Okay!');
  await attempt();
  for(const text of ['Should I hold this?', 'Should I hold this', 'Want me to pause it', 'Do you want me to wait',
    '[Poll: Proceed]', null]){
    between=[{...request,id:'prompt',direction:'outbound',text,createdAt:'2026-01-01T10:00:15Z'}];
    await assert.rejects(attempt(),SupersededBeforeSend);
  }
  between=[{...followUp('Hold the file.','2026-01-01T10:00:15Z'),id:'edit'}];
  await assert.rejects(attempt(),SupersededBeforeSend);
  between.push({...request,id:'reply',direction:'outbound',text:'I will hold the file.',createdAt:'2026-01-01T10:00:20Z'});
  await assert.rejects(attempt(),SupersededBeforeSend);
  between=[];
  for (const text of ['Alright, wait', 'Alright?', 'Yes', 'Thanks, hold the draft.', 'Thank you. Stop.', 'Thanks?', 'Actually, use 15 days.', 'Stop.', 'Hold.']) {
    latest = followUp(text);
    await assert.rejects(attempt(),SupersededBeforeSend);
  }
  latest = followUp('Thanks!',request.createdAt);
  await assert.rejects(attempt(),SupersededBeforeSend);
  assert.equal(posts,3);
});

test('a provider-accepted file stays accepted when a later stop prevents its separate caption', {skip:!database}, async t => {
  const {ledger,pool,first} = await setup(t);
  const messages = [request];
  let posts = 0;
  const send = privateMessenger({destination:async()=>destination, messages:async()=>messages}, 'test-only', async () => {
    posts++;
    messages.push(followUp('Stop.'));
    return Response.json({status:'accepted',conversationId:destination,operationId:'op',captionDelivered:false},{status:201});
  });
  assert.equal(await ledger.deliver(first,resultKey,(signal,receipt)=>
    send(owner,request.id,resultKey,output,signal,receipt),requestFingerprint),'unknown');
  assert.equal(posts,1);
  const {rows:[row]} = await pool.query('SELECT receipt FROM teya_harness_deliveries');
  assert.equal(row.receipt.fileAccepted,true);
  assert.equal(row.receipt.supersededBeforeSend,undefined);
  assert.deepEqual((await ledger.jobOutcome(owner,matter,first.revision)).acceptedFileKeys,['policy']);
});

test('prior upload reconciliation preserves backoff and only clears a bound rejection', {skip:!database}, async t => {
  const {ledger,pool,first} = await setup(t);
  const correction=followUp('Use 15 days.');
  const keys:string[]=[];
  const send=privateMessenger({destination:async()=>destination, messages:async()=>[request]},'test-only',async (_url,init)=>{
    keys.push(new Headers(init?.headers).get('idempotency-key')!);
    const body={conversationId:destination,operationId:'op'};
    if(keys.length===1)return Response.json({...body,status:'queued'},{status:202});
    if(keys.length===2)return Response.json({code:'operation_in_progress'},{status:409,headers:{'Retry-After':'60'}});
    if(keys.length===3)return Response.json({...body,operationId:'different',status:'rejected'},{status:502});
    return Response.json({...body,status:'rejected'},{status:502});
  });
  const dispatch=(signal:AbortSignal,receipt:Record<string,unknown>,reconcile=false)=>
    send(owner,request.id,resultKey,output,signal,receipt,reconcile);
  assert.equal(await ledger.deliver(first,resultKey,dispatch,requestFingerprint),'unknown');
  assert.equal(await ledger.update(owner,matter,correction.id,first.revision,{},job),'applied');
  const corrected=await ledger.claim();
  assert.ok(corrected);
  const reconcile=()=>ledger.reconcilePrior(corrected,first.revision,resultKey,requestFingerprint,
    receipt=>dispatch(new AbortController().signal,receipt,true));
  const firstCheck=await reconcile();
  assert.equal(firstCheck.status,'unknown');
  assert.ok(firstCheck.status==='unknown'&&firstCheck.retryAfter!>Date.now());
  assert.deepEqual(await reconcile(),firstCheck);
  assert.equal(keys.length,2);
  await pool.query(`UPDATE teya_harness_deliveries SET receipt=receipt-'retryAfter' WHERE revision=$1`,[first.revision]);
  assert.equal((await reconcile()).status,'unknown');
  assert.equal((await reconcile()).status,'unsent');
  assert.equal((await reconcile()).status,'unsent');
  assert.equal(keys.length,4);
  assert.equal(new Set(keys).size,1);
  const {rows:[row]}=await pool.query('SELECT status,receipt FROM teya_harness_deliveries');
  assert.equal(row.status,'unknown');
  assert.equal(row.receipt.operationId,'op');
  assert.equal(row.receipt.rejected,true);
});
