import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { CleoVoice } from '../src/voice-runtime.mjs';
import { openSync, writeSync, closeSync } from 'node:fs';

const emit = message => process.stdout.write(`${JSON.stringify(message)}\n`);
let voice;
try {
  const env = parseEnv(await readFile(process.env.CLEO_VOICE_ENV || '.local/voice.env', 'utf8'));
  if (!env.OPENAI_API_KEY) throw new Error('Missing key');
  // Numeric levels and event names only. Never retain audio, text, IDs or keys.
  // One bounded file, replaced per session; diagnostics must not block startup.
  let diagnosticFile;
  try { diagnosticFile = openSync('.local/voice-diagnostics.jsonl', 'w', 0o600); } catch {}
  let diagnosticBytes = 0;
  const diagnose = event => {
    if (diagnosticFile === undefined || diagnosticBytes >= 1000000) return;
    try {
      const line = JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n';
      diagnosticBytes += writeSync(diagnosticFile, line);
    } catch { try { closeSync(diagnosticFile); } catch {} diagnosticFile = undefined; }
  };
  voice = new CleoVoice({ apiKey: env.OPENAI_API_KEY, emit, diagnose });
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    input += chunk;
    if (input.length > 512000) { voice.fail('Voice input exceeded its limit.'); return; }
    let end;
    while ((end = input.indexOf('\n')) >= 0) {
      const line = input.slice(0, end); input = input.slice(end + 1);
      try { voice.input(JSON.parse(line)); }
      catch { voice.fail('Invalid voice input.'); }
    }
  });
  process.stdin.on('end', () => voice.close());
  process.on('SIGTERM', () => { voice.close(); process.exit(0); });
  process.on('uncaughtException', () => { voice.fail('Voice session stopped unexpectedly.'); process.exit(1); });
  await voice.connect({ nativeHandshake: true });
} catch {
  emit({ type: 'error', message: 'Add an OpenAI key to the local voice credentials file.' });
  process.exitCode = 1;
}
