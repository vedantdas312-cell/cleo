import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CleoVoice } from '../src/voice-runtime.mjs';

class Session extends EventEmitter {
  transport = new EventEmitter(); sent = []; audio = [];
  constructor(agent) { super(); this.agent = agent; this.transport.sendEvent = e => this.sent.push(e); }
  async connect() {}
  sendAudio(data) { this.audio.push(data); }
  sendMessage(message) { this.sent.push({ message }); }
  close() {}
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('older native builds receive one line only; modern builds get requested bounded drawing style', async () => {
  const events = [], voice = new CleoVoice({ apiKey: 'test-only', emit: e => events.push(e), Session });
  try {
    voice.snapshot = { snapshotID: 's', lines: [{ id: '0' }, { id: '9' }] };
    const old = voice.mark({ snapshotID: 's', lineIDs: ['0', '9'], style: 'underline' });
    const action = events.at(-1);
    assert.deepEqual(action.args.lineIDs, ['0']);
    assert.equal(action.args.style, 'circle');
    voice.input({ type: 'result', id: action.id, result: { ok: true } });
    assert.equal((await old).style, 'circle');
    voice.snapshot.markStyles = ['circle', 'underline'];
    const before=events.length;
    assert.match((await voice.mark({snapshotID:'s',lineIDs:['0'],quote:'sixty days',style:'circle'})).error,/cannot mark exact words/);
    assert.equal(events.length,before,'Older native builds must not broaden an exact phrase into a full line');
    voice.snapshot.exactPhraseMarks = true;
    assert.match((await voice.mark({snapshotID:'s',lineIDs:['0'],quote:'sixty days',style:'highlight'})).error,/does not support/);
    voice.snapshot.markStyles.push('highlight');
    const highlighted=voice.mark({snapshotID:'s',lineIDs:['0'],quote:'sixty days',style:'highlight'});
    const highlight=events.at(-1);
    assert.equal(highlight.args.quote,'sixty days');assert.equal(highlight.args.style,'highlight');
    voice.input({type:'result',id:highlight.id,result:{ok:true,quote:'sixty days',style:'highlight'}});
    assert.equal((await highlighted).style,'highlight');
    const modern = voice.mark({ snapshotID: 's', lineIDs: ['0', '9'], style: 'underline' });
    const next = events.at(-1);
    assert.deepEqual(next.args.lineIDs, ['0', '9']);
    assert.equal(next.args.style, 'underline');
    voice.input({ type: 'result', id: next.id, result: { error: 'Disjoint lines' } });
    assert.deepEqual(await modern, { error: 'Disjoint lines' });
    assert.ok((await voice.mark({ snapshotID: 'old', lineIDs: ['0'], style: 'circle' })).error);
  } finally { voice.close(); }
});

test('voice can retrieve the real shared legal library with voice-specific capability boundaries', async () => {
  const voice = new CleoVoice({ apiKey: 'test-only', emit: () => {}, Session });
  try {
    voice.calls.set('skill', voice.epoch);
    const tool = voice.session.agent.tools.find(t => t.name === 'get_review_skill');
    const result = await tool.invoke({}, JSON.stringify({ skill_id: 'cleo-clause-explainer' }), { toolCall: { callId: 'skill' } });
    assert.equal(result.id, 'cleo-clause-explainer');
    assert.ok(result.references[0].content.length > 100);
    assert.ok(result.boundaries.some(text => text.includes('scrolling and delivery are not connected')));
    assert.ok(!result.boundaries.some(text => text.startsWith('Return a checked copy')));
    const rejected = await tool.invoke({}, JSON.stringify({ skill_id: '../../.env' }), { toolCall: { callId: 'skill' } });
    assert.ok(rejected.error);
  } finally { voice.close(); }
});

test('microphone diagnostics expose sample counts and levels, never audio or text', () => {
  const reports = [], voice = new CleoVoice({ apiKey: 'test-only', emit: () => {}, diagnose: e => reports.push(e), Session });
  try {
    voice.event({ type: 'session.updated' });
    const pcm = Buffer.alloc(4800);
    pcm.writeInt16LE(-5000, 10);
    voice.input({ type: 'audio', data: pcm.toString('base64') });
    assert.equal(voice.session.audio.length, 1);
    assert.deepEqual(reports.at(-1), { event: 'microphone_forwarded', seconds: 0.1, peak: 5000 });
    assert.equal(JSON.stringify(reports).includes(pcm.toString('base64')), false);
  } finally { voice.close(); }
});

test('waits for configured connection and fresh screen context; abandoned turn cannot respond', async () => {
  const events = [], voice = new CleoVoice({ apiKey: 'test-only', emit: e => events.push(e), Session });
  try {
    await voice.connect();
    voice.input({ type: 'audio', data: 'AAAA' });
    assert.equal(voice.session.audio.length, 0);
    voice.event({ type: 'session.updated' });
    voice.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
    const first = events.find(e => e.type === 'action');
    voice.event({ type: 'input_audio_buffer.speech_stopped' });
    voice.event({ type: 'input_audio_buffer.committed' });
    assert.deepEqual(voice.session.sent, []);
    voice.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
    voice.input({ type: 'result', id: first.id, result: { snapshotID: 'stale' } });
    await tick();
    assert.deepEqual(voice.session.sent, []);
    voice.event({ type: 'input_audio_buffer.speech_stopped' });
    voice.event({ type: 'input_audio_buffer.committed' });
    const second = events.filter(e => e.type === 'action').at(-1);
    voice.input({ type: 'result', id: second.id, result: { snapshotID: 'fresh', lines: [] } });
    await tick();
    assert.equal(voice.session.sent[0].type, 'conversation.item.create');
    assert.match(voice.session.sent[0].item.content[0].text, /fresh/);
    assert.equal(voice.session.sent[1].type, 'response.create');
  } finally { voice.close(); }
});

test('native tool outputs from an interrupted turn do not trigger another reply', async () => {
  const events = [], voice = new CleoVoice({ apiKey: 'test-only', emit: e => events.push(e), Session });
  try {
    voice.event({ type: 'input_audio_buffer.speech_started', item_id: 'one' });
    voice.event({ type: 'response.created', response: { id: 'r1' } });
    voice.event({ type: 'response.output_item.added', response_id: 'r1', item: { type: 'function_call', call_id: 'c1' } });
    const mark = voice.session.agent.tools.find(t => t.name === 'mark_passage');
    voice.snapshot = { snapshotID: 's1', lines: [{ id: '0', text: 'Clause' }] };
    const promise = mark.invoke({}, JSON.stringify({ snapshotID: 's1', lineIDs: ['0'], style: 'circle' }), { toolCall: { callId: 'c1' } });
    await tick();
    const action = events.find(e => e.action === 'mark_passage');
    assert.ok(action);
    voice.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
    voice.input({ type: 'result', id: action.id, result: { ok: true } });
    const result = await promise;
    assert.equal(result.content.error, 'Turn interrupted.');
  } finally { voice.close(); }
});
