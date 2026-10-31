import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceReviews } from '../src/voice-review.mjs';

test('accepted review deduplicates, reports actual completion and cancellation suppresses results', async () => {
  let finish;
  const delivered = [];
  const reviews = new VoiceReviews(() => new Promise(resolve => { finish = resolve; }), (...args) => delivered.push(args));
  const snapshot = { lines: [{ id: '0', text: 'Example clause.' }] };
  const first = reviews.start('Explain it', snapshot);
  assert.equal(first.accepted, true);
  assert.equal(reviews.start('Explain it', snapshot).id, first.id);
  assert.equal(reviews.status(first.id).status, 'running');
  await new Promise(resolve => setImmediate(resolve));
  reviews.cancel(first.id); finish('must not be announced');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reviews.status(first.id).status, 'cancelled');
  assert.deepEqual(delivered, []);
  const second = reviews.start('Another question', snapshot);
  await new Promise(resolve => setImmediate(resolve));
  finish('Actual finding');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reviews.status(second.id).status, 'completed');
  assert.deepEqual(delivered, [[second.id, 'Actual finding']]);
  assert.ok(reviews.start('Missing clause', {}).error);
});
