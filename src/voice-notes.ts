import { DatabaseSync } from 'node:sqlite';
import { DocumentError, sha256 } from './docx.ts';
import { generateVoiceNote } from './voice-note-speech.mjs';

type Input = { request_id?: string; text?: string };
type Audio = Awaited<ReturnType<typeof generateVoiceNote>>;
type Row = { hash: string; status: string; bytes: Uint8Array | null; transcript: string | null; seconds: number | null; created: number };
const RETENTION_MS = 24 * 60 * 60 * 1000;

export class VoiceNotes {
  db: DatabaseSync;
  generate: (text: string) => Promise<Audio>;
  timer: ReturnType<typeof setInterval>;
  constructor(path: string, apiKey: string, generate = (text: string) => generateVoiceNote(text, apiKey)) {
    this.generate = generate;
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS voice_notes (owner TEXT, id TEXT, hash TEXT, status TEXT, bytes BLOB, transcript TEXT, seconds REAL, created INTEGER, PRIMARY KEY(owner,id))');
    this.purge();
    this.timer = setInterval(() => this.purge(), 600000); this.timer.unref();
  }
  purge() { this.db.prepare('DELETE FROM voice_notes WHERE created < ?').run(Date.now() - RETENTION_MS); }
  async create(owner: string, input: Input) {
    if (!input || typeof input.request_id !== 'string' || !/^[\w-]{1,180}$/.test(input.request_id)) throw new DocumentError('Provide a stable voice request_id; reuse it for retries.');
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1800) throw new DocumentError('Provide a spoken reply of 1–1800 characters.');
    const text = input.text.trim(), id = input.request_id, hash = sha256(text);
    this.purge();
    const prior = this.db.prepare('SELECT * FROM voice_notes WHERE owner=? AND id=?').get(owner,id) as Row | undefined;
    if (prior) {
      if (prior.hash !== hash) throw new DocumentError('This request_id belongs to different speech. Use a new ID only for a genuinely revised reply.');
      return this.result(id, prior);
    }
    const recent = this.db.prepare('SELECT count(*) AS n FROM voice_notes WHERE owner=? AND created>?').get(owner,Date.now()-3600000)!;
    const active = this.db.prepare("SELECT count(*) AS n FROM voice_notes WHERE status='generating' AND created>?").get(Date.now()-120000)!;
    if (Number(recent.n) >= 20 || Number(active.n) >= 2) return { status: 'busy', instruction: 'Voice generation is busy or at its hourly limit. Answer in text; do not loop retries.' };
    // Claim before the paid call. A restart or retry cannot silently charge again.
    this.db.prepare('INSERT INTO voice_notes VALUES (?,?,?,?,NULL,NULL,NULL,?)').run(owner,id,hash,'generating',Date.now());
    try {
      const audio = await this.generate(text);
      if (!audio.bytes.length || audio.bytes.length > 4320044) throw new Error('Invalid audio.');
      this.db.prepare("UPDATE voice_notes SET status='generated',bytes=?,transcript=?,seconds=? WHERE owner=? AND id=?").run(audio.bytes,audio.transcript,audio.seconds,owner,id);
    } catch {
      this.db.prepare("UPDATE voice_notes SET status='failed' WHERE owner=? AND id=?").run(owner,id);
    }
    return this.result(id, this.db.prepare('SELECT * FROM voice_notes WHERE owner=? AND id=?').get(owner,id) as Row);
  }
  result(id: string, row: Row) {
    if (row.status !== 'generated') return { status: row.status, instruction: 'No audio is ready. Do not generate again with a new ID just to retry; use a text reply. No message has been sent.' };
    return { status: 'generated', id, filename: 'Cleo-voice.wav', mime_type: 'audio/wav', seconds: row.seconds,
      transcript: row.transcript, sha256: sha256(Buffer.from(row.bytes!)), delivery_status: 'not_sent', ai_generated: true };
  }
  get(owner: string, id: string) {
    const row = this.db.prepare("SELECT * FROM voice_notes WHERE owner=? AND id=? AND status='generated' AND created>?").get(owner,id,Date.now()-RETENTION_MS) as Row | undefined;
    if (!row?.bytes) throw new DocumentError('Voice note not found or expired.');
    return Buffer.from(row.bytes);
  }
  close() { clearInterval(this.timer); this.db.close(); }
}
