import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Pool } from 'pg';
import { HarnessLedger } from '../src/harness/ledger.ts';

const database = process.env.INTAKE_TEST_DATABASE_URL;
const job = { kind: 'packet', payload: { deliverables: ['review', 'draft'] } };

async function setup(t: TestContext) {
  const namespace = 'test_harness_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({ connectionString: database, options: '-c search_path=' + namespace, max: 5 });
  t.after(async () => {
    try {
      await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    } finally {
      await pool.end();
    }
  });
  await pool.query('CREATE SCHEMA ' + namespace);
  const ledger = new HarnessLedger(pool);
  await Promise.all([ledger.init(), new HarnessLedger(pool).init()]);
  return { ledger, pool };
}

test('ledger serializes edits, deduplicates before checking revision and isolates matter state', { skip: !database }, async t => {
  const { ledger } = await setup(t);
  const initial = await ledger.read('client', 'round');
  assert.deepEqual(initial, { revision: 0, stateVersion: 0, state: {} });
  const put = () => ledger.update('client', 'round', 'message', 0, { goal: 'Review the draft' }, job, 0);
  assert.deepEqual((await Promise.all([put(), put()])).sort(), ['applied', 'duplicate']);
  assert.equal(await ledger.update('client', 'round', 'correction', 0, { goal: 'Revise the draft' }, job), 'stale');
  assert.equal(await ledger.update('second-client', 'round', 'message', 0, { goal: 'Review the evidence' }), 'applied');
  assert.equal(await ledger.update('client', 'other-round', 'message', 0, { goal: 'Standalone letter' }), 'applied');

  const claims = await Promise.all([ledger.claim(), ledger.claim()]);
  const [first] = claims.filter(value => value !== null);
  assert.equal(claims.filter(value => value !== null).length, 1);
  assert.equal(first.owner, 'client');
  assert.equal(first.matter, 'round');
  assert.equal(first.revision, 1);
  assert.deepEqual(first.payload, job.payload);
  assert.deepEqual(await ledger.read('second-client', 'round'), {
    revision: 1, stateVersion: 1, state: { goal: 'Review the evidence' },
  });
  const before = await ledger.read('client', 'round');
  assert.equal(await ledger.save(first, { pendingQuestion: 'Which draft should I use?' }), true);
  assert.equal(await ledger.update('client', 'round', 'correction', 1, {}, job, before.stateVersion), 'stale');
  assert.equal(await ledger.reserveDelivery(first, 'old-review'), 'reserved');
  assert.equal(await ledger.update('client', 'round', 'correction', 1, { goal: 'Revise the draft' }, job, 2), 'applied');
  assert.equal(await put(), 'duplicate');
  assert.equal(await ledger.claim(undefined, 'second-client', 'round'), null);
  const corrected = await ledger.claim(undefined, 'client', 'round');
  assert.ok(corrected);
  assert.equal(corrected.revision, 2);
  assert.equal(await ledger.finish(first, { goal: 'Outdated' }), false);
  assert.equal(await ledger.settleDelivery(first, 'old-review', 'sent'), false);
  assert.equal(await ledger.deliver(first, 'old-review', async () => assert.fail('superseded delivery executed')), 'stale');
  assert.equal(await ledger.finish(corrected, { pendingQuestion: 'Who is the counterparty?' }), true);
  assert.deepEqual(await ledger.read('client', 'round'), {
    revision: 2, stateVersion: 4, state: { pendingQuestion: 'Who is the counterparty?' },
  });
});

test('leased jobs recover across instances and never resend a file with an uncertain send outcome', { skip: !database }, async t => {
  const { ledger, pool } = await setup(t);
  await ledger.update('client', 'round', 'message', 0, { goal: 'Review the draft' }, job);
  const first = await ledger.claim();
  assert.ok(first);
  assert.equal(await ledger.deliver(first, 'review', async () => {}), 'sent');
  assert.equal(await ledger.reserveDelivery(first, 'draft'), 'reserved');
  await pool.query("UPDATE teya_harness_jobs SET due_at = now() - interval '1 second'");
  assert.equal(await ledger.finish(first), false);

  const restarted = new HarnessLedger(pool);
  const reclaimed = await restarted.claim();
  assert.ok(reclaimed);
  assert.notEqual(reclaimed.leaseId, first.leaseId);
  assert.equal(reclaimed.attempt, 2);
  assert.equal(await restarted.settleDelivery(first, 'draft', 'sent'), false);
  const resend = t.mock.fn(async () => {});
  assert.equal(await restarted.deliver(reclaimed, 'review', resend), 'duplicate');
  assert.equal(await restarted.deliver(reclaimed, 'draft', resend), 'unknown');
  assert.equal(await restarted.deliver(reclaimed, 'cover', async () => { throw Error('timeout'); }), 'unknown');
  assert.equal(await restarted.deliver(reclaimed, 'cover', resend), 'unknown');
  assert.equal(resend.mock.callCount(), 0);
  assert.equal(await restarted.finish(reclaimed), true);
  assert.equal(await restarted.claim(), null);
  assert.deepEqual((await pool.query('SELECT file_id, status FROM teya_harness_deliveries ORDER BY file_id')).rows, [
    { file_id: 'cover', status: 'unknown' },
    { file_id: 'draft', status: 'unknown' },
    { file_id: 'review', status: 'sent' },
  ]);
});

test('a correction waits for a dispatch that already started and blocks later old files', { skip: !database }, async t => {
  const { ledger } = await setup(t);
  await ledger.update('client', 'round', 'message', 0, {}, job);
  const first = await ledger.claim();
  assert.ok(first);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const dispatch = ledger.deliver(first, 'review', async () => {
    started.resolve();
    await release.promise;
  });
  const outcome = await Promise.race([started.promise.then(() => 'started'), dispatch]);
  assert.equal(outcome, 'started');

  const correction = ledger.update('client', 'round', 'correction', 1, { goal: 'Correction' }, job);
  try {
    assert.equal(await Promise.race([correction, wait(30, 'waiting')]), 'waiting');
  } finally {
    release.resolve();
  }
  assert.equal(await dispatch, 'sent');
  assert.equal(await correction, 'applied');
  assert.equal(await ledger.deliver(first, 'draft', async () => assert.fail('outdated')), 'stale');
});

test('a guarded legal fork locks the same-owner source and captures events exactly once', { skip: !database }, async t => {
  const { ledger, pool } = await setup(t);
  const legal = {kind:'legal',payload:{}};
  await ledger.update('client','source','root',0,{hold:true},legal,0);
  const source = await ledger.read('client','source');
  const guard = {matter:'source',revision:source.revision,stateVersion:source.stateVersion};
  const fork = (target:string,event:string,fact:string,from=guard,owner='client') =>
    ledger.update(owner,target,event,0,{fresh:true},legal,0,{check:[fact],capture:[fact]},from);
  assert.equal(await fork('foreign','foreign-answer','foreign-detail',guard,'other-client'),'stale');
  assert.equal(await fork('bad-version','version-answer','version-detail',{...guard,stateVersion:0}),'stale');
  assert.equal(await fork('bad-revision','revision-answer','revision-detail',{...guard,revision:0}),'stale');
  assert.deepEqual((await Promise.all([fork('fresh','answer','detail'),fork('fresh','answer','detail')])).sort(),
    ['applied','duplicate']);
  assert.equal(await fork('other','answer','other-detail'),'stale');
  assert.equal(await fork('other','other-answer','detail'),'context_conflict');
  assert.deepEqual(await ledger.read('client','source'),source);

  const tx = await pool.connect();
  let concurrent:ReturnType<typeof fork>|undefined;
  try {
    await tx.query('BEGIN');
    await tx.query("UPDATE teya_harness_matters SET state_version=state_version+1 WHERE owner='client' AND matter='source'");
    concurrent = fork('concurrent','later-answer','later-detail');
    assert.equal(await Promise.race([concurrent,wait(30,'waiting')]),'waiting');
    await tx.query('COMMIT');
  } finally { await tx.query('ROLLBACK'); tx.release(); }
  assert.equal(await concurrent,'stale');
  assert.deepEqual((await pool.query('SELECT matter,event_id FROM teya_harness_events ORDER BY event_id')).rows,
    [{matter:'fresh',event_id:'answer'},{matter:'fresh',event_id:'detail'},{matter:'source',event_id:'root'}]);
  assert.deepEqual((await pool.query('SELECT matter FROM teya_harness_matters ORDER BY matter')).rows,
    [{matter:'fresh'},{matter:'source'}]);
});

test('explicit retries and repeated lease expiry persist bounded failures', { skip: !database }, async t => {
  const { ledger, pool } = await setup(t);
  await ledger.update('client', 'round', 'message', 0, {}, job);
  await ledger.update('client', 'other', 'message', 0, {}, job);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const retried = await ledger.claim(undefined, 'client', 'round');
    assert.ok(retried);
    assert.equal(retried.attempt, attempt);
    assert.equal(await ledger.retry(retried, 0), true);
    assert.equal(await ledger.retry(retried, 0), false);
    const expired = await ledger.claim(undefined, 'client', 'other');
    assert.ok(expired);
    assert.equal(expired.attempt, attempt);
    await pool.query("UPDATE teya_harness_jobs SET due_at = now() - interval '1 second' WHERE matter = 'other'");
  }
  assert.equal(await ledger.claim(), null);
  assert.deepEqual((await pool.query('SELECT matter, status, failure FROM teya_harness_jobs ORDER BY matter')).rows, [
    { matter: 'other', status: 'failed', failure: 'lease_expired' },
    { matter: 'round', status: 'failed', failure: 'worker_error' },
  ]);
});
