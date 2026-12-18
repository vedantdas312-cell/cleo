import assert from 'node:assert/strict';
import test from 'node:test';
import { Narration, NarrationError, type NarrationCue } from '../src/speech/narration.ts';

const TTL = 15 * 60_000;
const DAY = 24 * 60 * 60_000;
const cues = [0, 1, 2, 3, 4, 5] as const;
const lines = [
  'You start with twenty of the one hundred shares.',
  'The company adds twenty-five shares. You still hold twenty.',
  'You now hold sixteen percent.',
  'The next step makes the change visible.',
  'A final comparison confirms the result.',
  'That is the complete explanation.',
] as const;
const status = (expected: number) => (error: unknown) =>
  error instanceof NarrationError && error.status === expected;
const pcm = (size = 12_000) => {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i + 1 < size; i += 2) bytes.writeInt16LE(i % 48 < 24 ? 1000 : -1000, i);
  return bytes;
};
function deferred() {
  let resolve!: (bytes: Buffer) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Buffer>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

test('disabled without a key; each cue produces a separate mono 24 kHz PCM WAV', async () => {
  assert.equal(Narration.withKey(), undefined);
  assert.equal(Narration.withKey('  '), undefined);
  assert.ok(Narration.withKey('synthetic-only') instanceof Narration); // no clip or provider call
  const scripts: string[] = [];
  const input = pcm();
  const expires = Date.now() + TTL;
  const narration = new Narration(async (line, deadline) => {
    assert.equal(deadline, expires);
    scripts.push(line);
    return input;
  });
  for (const cue of cues) {
    const wav = await narration.clip('example', expires, cue, lines[cue]);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.equal(wav.readUInt32LE(16), 16);
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 24_000);
    assert.equal(wav.readUInt32LE(28), 48_000);
    assert.equal(wav.readUInt16LE(32), 2);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.toString('ascii', 36, 40), 'data');
    assert.equal(wav.readUInt32LE(40), input.length);
    assert.deepEqual(wav.subarray(44), input);
    wav.fill(0);
    const cached = await narration.clip('example', expires, cue, lines[cue]);
    assert.equal(cached.toString('ascii', 0, 4), 'RIFF');
    assert.deepEqual(cached.subarray(44), input);
  }
  assert.deepEqual(scripts, lines);
  await narration.clip('another-example', expires, 0, lines[0]);
  assert.equal(scripts.length, cues.length + 1);
});

test('rejects invalid input and cannot extend the original deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const now = Date.now();
  let calls = 0;
  const narration = new Narration(async () => { calls++; return pcm(); });
  for (const expires of [now, now - 1, now + TTL + 1, Infinity, NaN, now + 0.5])
    await assert.rejects(narration.clip('link', expires, 0, lines[0]), status(410));
  for (const token of ['', 'a/b', 'a'.repeat(129)])
    await assert.rejects(narration.clip(token, now + TTL, 0, lines[0]), status(503));
  for (const line of [' ', '123', 'x'.repeat(321), 'a\nb', 'a@example.test', 'See https://example.test'])
    await assert.rejects(narration.clip('link', now + TTL, 0, line), status(503));
  await assert.rejects(narration.clip('link', now + TTL, 6 as NarrationCue, lines[0]), status(503));
  assert.equal(calls, 0);

  const expires = now + TTL - 10;
  await narration.clip('link', expires, 0, lines[0]);
  await assert.rejects(narration.clip('link', expires + 1, 0, lines[0]), status(410));
  await assert.rejects(narration.clip('link', expires + 1, 1, lines[1]), status(410));
  t.mock.timers.tick(expires - now);
  await assert.rejects(narration.clip('link', expires, 0, lines[0]), status(410));
  assert.equal(calls, 1);
});

test('invalid recordings and provider failures are terminal for the cue only', async () => {
  const click = Buffer.alloc(12_000);
  click.writeInt16LE(32_767, 1000);
  const dc = Buffer.alloc(12_000);
  for (let i = 0; i < dc.length; i += 2) dc.writeInt16LE(1000, i);
  for (const result of [
    Buffer.alloc(0), pcm(11_998), pcm(12_001), pcm(960_002), Buffer.alloc(12_000), click, dc,
    new Error('provider diagnostic must not be surfaced'),
  ]) {
    let calls = 0;
    const narration = new Narration(async () => {
      if (++calls > 1) return pcm();
      if (result instanceof Error) throw result;
      return result;
    });
    const expires = Date.now() + TTL;
    for (let retry = 0; retry < 2; retry++) {
      await assert.rejects(narration.clip('link', expires, 0, lines[0]), error =>
        status(503)(error) && (error as Error).message === 'Narration unavailable.');
    }
    assert.equal(calls, 1);
    await narration.clip('link', expires, 1, lines[1]);
    assert.equal(calls, 2);
  }
});

test('duplicate requests share a provider attempt and receive identical WAV bytes', async () => {
  const provider = deferred();
  let calls = 0;
  const narration = new Narration(() => { calls++; return provider.promise; });
  const expires = Date.now() + TTL;
  const waiters = Array.from({ length: 16 }, () => narration.clip('link', expires, 0, lines[0]));
  await assert.rejects(narration.clip('link', expires, 0, lines[0]), status(429));
  assert.equal(calls, 1);
  const input = pcm();
  provider.resolve(input);
  const copies = await Promise.all(waiters);
  for (const copy of copies) assert.deepEqual(copy.subarray(44), input);
  assert.notEqual(copies[0], copies[1]);
  assert.equal(calls, 1);
});

test('all waiting requests expire and late recordings still hold active slots', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const first = deferred(), second = deferred();
  let calls = 0;
  const narration = new Narration(() => [first.promise, second.promise][calls++] ?? Promise.resolve(pcm()));
  const soon = Date.now() + 50;
  const later = Date.now() + TTL;
  const started = narration.clip('link', soon, 0, lines[0]);
  const duplicate = narration.clip('link', soon, 0, lines[0]);
  const other = narration.clip('other', later, 0, lines[0]);
  const expires = Promise.all([assert.rejects(started, status(410)), assert.rejects(duplicate, status(410))]);
  const others = Promise.all([
    assert.rejects(other, status(503)),
    assert.rejects(narration.clip('other', later, 0, lines[0]), status(503)),
  ]);
  await assert.rejects(narration.clip('link', soon, 1, lines[1]), status(429));
  assert.equal(calls, 2);

  t.mock.timers.tick(50);
  await expires;
  await assert.rejects(narration.clip('link', soon, 0, lines[0]), status(410));
  await assert.rejects(narration.clip('fresh', later, 0, lines[0]), status(429));
  first.resolve(pcm());
  second.reject(new Error('synthetic failure'));
  await others;
  await assert.rejects(narration.clip('other', later, 0, lines[0]), status(503));
  await narration.clip('fresh', later, 0, lines[0]);
  await assert.rejects(narration.clip('link', soon, 0, lines[0]), status(410));
  assert.equal(calls, 3);
});

test('live links, including failed attempts, are capped without evicting retry markers', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  let calls = 0;
  const narration = new Narration(async () => { calls++; throw Error('unavailable'); });
  const short = Date.now() + 10, long = Date.now() + TTL;
  for (let i = 0; i < 32; i++)
    await assert.rejects(narration.clip('link-' + i, i === 0 ? short : long, 0, lines[0]), status(503));
  await assert.rejects(narration.clip('extra', long, 0, lines[0]), status(429));
  await assert.rejects(narration.clip('link-1', long, 0, lines[0]), status(503));
  assert.equal(calls, 32);
  t.mock.timers.tick(10);
  await assert.rejects(narration.clip('extra', long, 0, lines[0]), status(503));
  assert.equal(calls, 33);
});

test('cached WAV bytes are globally capped and released at each original deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const short = Date.now() + 10, long = Date.now() + TTL;
  const input = pcm(960_000);
  let calls = 0;
  const narration = new Narration(async () => { calls++; return input; });
  // 17 full-size WAVs fit in 16 MiB; the next does not.
  for (let i = 0; i < 17; i++)
    await narration.clip('link-' + i, i === 0 ? short : long, 0, lines[0]);
  await assert.rejects(narration.clip('overflow', long, 0, lines[0]), status(429));
  assert.equal(calls, 17);
  t.mock.timers.tick(10);
  assert.equal((await narration.clip('overflow', long, 0, lines[0])).length, 960_044);
  assert.equal(calls, 18);
});

test('rolling spend budget counts failures, survives link expiry, and does not block cached audio', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const input = pcm();
  let calls = 0;
  const narration = new Narration(async () => {
    if (++calls === 60 || calls === 61) return input;
    throw Error('unavailable');
  });
  const expires = Date.now() + TTL;
  for (let i = 0; i < 20; i++) {
    for (const cue of cues.slice(0, 3)) {
      const result = narration.clip('link-' + i, expires, cue, lines[cue]);
      if (i === 19 && cue === 2) await result;
      else await assert.rejects(result, status(503));
    }
  }
  await assert.rejects(narration.clip('new', expires, 0, lines[0]), status(429));
  assert.deepEqual((await narration.clip('link-19', expires, 2, lines[2])).subarray(44), input);
  t.mock.timers.tick(DAY - 1);
  const next = Date.now() + TTL;
  await assert.rejects(narration.clip('new', next, 0, lines[0]), status(429));
  assert.equal(calls, 60);
  t.mock.timers.tick(1);
  await narration.clip('new', next, 0, lines[0]);
  assert.equal(calls, 61);
});
