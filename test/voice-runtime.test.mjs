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
    const promise = mark.invoke({}, JSON.stringify({ snapshotID: 's1', lineIDs: ['0'] }), { toolCall: { callId: 'c1' } });
    await tick();
    const action = events.find(e => e.action === 'mark_passage');
    assert.ok(action);
    voice.event({ type: 'input_audio_buffer.speech_started', item_id: 'two' });
    voice.input({ type: 'result', id: action.id, result: { ok: true } });
    const result = await promise;
    assert.equal(result.content.error, 'Turn interrupted.');
  } finally { voice.close(); }
});
