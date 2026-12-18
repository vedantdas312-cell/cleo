import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { record } from './realtime.ts';

export class VoiceError extends Error {}

export function encodeNote(pcm: Buffer) {
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  if (peak < 150) throw new VoiceError('The recording is silent.');
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile('ffmpeg', ['-nostdin', '-v', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1',
      '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '96k', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'],
    { timeout: 12_000, maxBuffer: 1024 * 1024, encoding: 'buffer', env: { PATH: process.env.PATH } },
    (error, bytes) => error ? reject(new Error('Audio encoding failed.')) : resolve(bytes));
    child.stdin?.on('error', () => reject(new Error('Audio input failed.')));
    child.stdin?.end(pcm);
  });
}

export class VoiceNotes {
  private clips = new Map<string, { bytes: Buffer; expires: number }>();
  private busy = new Set<string>();
  private recent = new Map<string, number>();
  private generate: (s: string) => Promise<Buffer>;
  constructor(generate: (s: string) => Promise<Buffer>) { this.generate = generate; }

  static withKey(key?: string) {
    return key ? new VoiceNotes(async spoken => encodeNote(await record(spoken, key))) : undefined;
  }

  async render(input: unknown, owner: string, base: string) {
    if (typeof input !== 'string' || input.trim().length < 4 || input.length > 420 ||
        input.trim().split(/\s+/).length > 65 || /[\p{Cc}\p{Cf}]|https?:|www\.|@/iu.test(input) ||
        !/\p{L}/u.test(input)) throw new VoiceError('Use short plain speech without links or addresses.');
    const now = Date.now();
    for (const [id, until] of this.recent) if (until <= now) this.recent.delete(id);
    if (this.busy.has(owner) || this.recent.has(owner) || this.busy.size >= 3 || this.clips.size + this.busy.size >= 32 ||
        this.recent.size >= 32) throw new VoiceError('Voice is busy. Reply once in text.');
    this.recent.set(owner, now + 30_000);
    this.busy.add(owner);
    try {
      const bytes = await this.generate(input.trim());
      if (bytes.length < 1024 || bytes.length > 1024 * 1024 || bytes.toString('ascii', 4, 8) !== 'ftyp')
        throw new VoiceError('Invalid recording.');
      const path = '/speech/' + randomBytes(24).toString('base64url') + '.m4a';
      this.clips.set(path, { bytes, expires: Date.now() + 180_000 });
      setTimeout(() => this.clips.delete(path), 180_000).unref();
      const filename = 'teya-' + randomBytes(8).toString('hex') + '.m4a';
      return { download_url: new URL(path, base).href, filename, voice: true,
        instruction: 'The worker downloads privately using download_url and this exact filename, then returns the saved sandbox path privately to the front agent. Only the front calls send_file once with that path and voice=true in the same direct iMessage. No caption, attachment fallback, link or resend.' };
    } finally { this.busy.delete(owner); }
  }

  get(path: string) {
    const item = this.clips.get(path);
    return item && item.expires > Date.now() ? item.bytes : undefined;
  }
}
