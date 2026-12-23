import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCandidate } from '../src/harness/verify.ts';

const instructions = ['Move the notice period to 15 days.', 'Use 20 days instead. Keep the existing exceptions.'];
const sources = [
  { id: 'base', text: 'Notice must be given\nwithin 30 days.' },
  { id: 'addendum', text: 'Urgent notices may be given immediately.' },
];
const candidate = [{
  key: 'data_privacy',
  draft: { title: 'Working draft', blocks: [{ kind: 'paragraph', text: 'Notice must be given within 20 days. Urgent notices may be given immediately.' }] },
  summary: 'Changes the notice period to 20 days.',
  citations: sources.map(({ id, text }) => ({ id, quote: text })),
}];
const input = { instructions, sources, candidate };
const reading = {
  covered: ['addendum', 'base'],
  expectations: ['Use 20 days and preserve the exception.'],
  findings: [{ observation: 'The notice obligation and exception appear in separate documents.', citations: candidate[0].citations }],
  openItems: [],
};

function reviewer(...outputs: unknown[]) {
  const calls: Parameters<Parameters<typeof checkCandidate>[0]>[0][] = [];
  const run = async (call: (typeof calls)[number]) => {
    calls.push(call);
    assert.ok(outputs.length);
    return JSON.stringify(outputs.shift());
  };
  return { calls, run };
}

test('reads the complete packet independently before comparing the actual deliverables', async () => {
  const { calls, run } = reviewer(reading, { approved: true, issues: [] });
  const { signal } = new AbortController();
  assert.deepEqual(await checkCandidate(run, input, signal), { approved: true, issues: [] });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.signal === signal));
  assert.deepEqual(JSON.parse(calls[0].prompt), { instructions, sources });
  assert.match(calls[0].system, /later corrections or withdrawals/);
  assert.match(calls[0].system, /Read related documents together/);
  assert.deepEqual(JSON.parse(calls[1].prompt), { ...input, reading });
  assert.match(calls[1].system, /Claims about law.*require applicable support/);
  assert.match(calls[1].system, /Working draft may identify genuine material intake gaps/);
});

test('rejects unknown source IDs, changed quotes and partial amounts before reviewer calls', async () => {
  const { calls, run } = reviewer();
  const invalid = [
    { id: 'missing', quote: sources[0].text },
    { id: 'base', quote: sources[0].text.replace('\n', ' ') },
    { id: 'base', quote: 'within 3' },
    { id: 'base', quote: sources[1].text },
  ];
  for (const citation of invalid) {
    const result = await checkCandidate(run, { ...input, candidate: [{ ...candidate[0], citations: [citation] }] });
    assert.equal(result.approved, false);
    assert.match(result.issues[0], /quote one exact passage/);
  }
  assert.equal(calls.length, 0);
});

test('blocks incomplete independent coverage and unsupported independent citations', async () => {
  for (const output of [
    { ...reading, covered: ['base'] },
    { ...reading, covered: ['base', 'base'] },
    { ...reading, findings: [{ observation: 'Incorrect.', citations: [{ id: 'base', quote: 'Notice is optional.' }] }] },
  ]) {
    const { calls, run } = reviewer(output);
    assert.equal((await checkCandidate(run, input)).approved, false);
    assert.equal(calls.length, 1);
  }
});

test('preserves a specific failure from the comparison pass and rejects inconsistent approvals', async () => {
  const result = { approved: false, issues: ['Restore the notice exception in the addendum.'] };
  const { run } = reviewer(reading, result);
  assert.deepEqual(await checkCandidate(run, input), result);
  for (const decision of [
    { approved: true, issues: ['Something is missing.'] },
    { approved: false, issues: [] },
    { approved: 'true', issues: [] },
  ]) {
    assert.equal((await checkCandidate(reviewer(reading, decision).run, input)).approved, false);
  }
});

test('supports straightforward requests with an empty source packet', async () => {
  const { calls, run } = reviewer(
    { covered: [], expectations: ['Ask for the unsigned agreement.'], findings: [], openItems: [] },
    { approved: true, issues: [] },
  );
  const result = await checkCandidate(run, {
    instructions: ['Ask me to attach the unsigned agreement.'],
    sources: [],
    candidate: [{ key: 'intake', answer: 'Please attach the unsigned agreement.', citations: [] }],
  });
  assert.equal(result.approved, true);
  assert.match(calls[1].system, /straightforward request.*without citations/);
});

test('fails closed without leaking provider errors and stops after cancellation', async () => {
  const failed = await checkCandidate(async () => { throw new Error('confidential provider trace'); }, input);
  assert.equal(failed.approved, false);
  assert.doesNotMatch(failed.issues.join(' '), /confidential provider trace/);
  const abort = new AbortController();
  let calls = 0;
  const result = await checkCandidate(async () => {
    calls++;
    abort.abort();
    return JSON.stringify(reading);
  }, input, abort.signal);
  assert.equal(result.approved, false);
  assert.equal(calls, 1);
});
