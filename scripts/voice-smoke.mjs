import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { CleoVoice } from '../src/voice-runtime.mjs';

// Explicit live API test using a synthetic clause and simulated native tools.
// This proves provider/tool integration, not microphone or on-screen behavior.
if (!process.argv.includes('--live')) throw new Error('Pass --live to run the paid synthetic API check.');
const { OPENAI_API_KEY: apiKey } = parseEnv(await readFile('.local/voice.env', 'utf8'));
const actions = new Set();
let bytes = 0, resolve, reject;
const complete = new Promise((yes, no) => { resolve = yes; reject = no; });
const timeout = setTimeout(() => reject(new Error('Live smoke timed out.')), 45000);
const snapshot = { snapshotID: 'synthetic-one', hoveredLineID: '0', lines: [
  { id: '0', text: 'Either party may terminate this agreement with thirty days of written notice.' }
] };
const voice = new CleoVoice({ apiKey, emit: message => {
  if (message.type === 'ready') voice.session.sendMessage('Explain this synthetic clause. First call refresh_screen, then mark_passage on line 0, then show_notepad with one short explanation and two diagram steps. Finally explain it aloud in one sentence. This is a read-only test.');
  if (message.type === 'action') {
    actions.add(message.action);
    let result = { ok: true };
    if (message.action === 'refresh_screen') result = snapshot;
    if (message.action === 'mark_passage' && (message.args.snapshotID !== snapshot.snapshotID || message.args.lineIDs?.join() !== '0')) {
      reject(new Error('Model selected an invalid synthetic target.'));
      result = { error: 'Invalid target' };
    }
    voice.input({ type: 'result', id: message.id, result });
  }
  if (message.type === 'audio') bytes += Buffer.from(message.data, 'base64').length;
  if (message.type === 'audio_done') {
    voice.input({ type: 'playback_finished', id: message.id });
    if (!message.awaitsToolFollowUp && bytes > 0 && ['refresh_screen', 'mark_passage', 'show_notepad'].every(a => actions.has(a))) resolve();
  }
  if (message.type === 'error') reject(new Error(message.message));
} });
try {
  await voice.connect(); await complete;
  console.log(JSON.stringify({ verified: 'OpenAI Realtime + SDK tools, synthetic native receipts', actions: [...actions], audioSeconds: +(bytes / 48000).toFixed(1), microphoneTested: false, nativeUITested: false }));
} finally { clearTimeout(timeout); voice.close(); }
