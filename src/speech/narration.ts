import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { realtimeOutput } from './profile.ts';

export type NarrationCue = 0 | 1 | 2 | 3 | 4 | 5;
type Status = 410 | 429 | 503;

export class NarrationError extends Error {
  readonly status: Status;

  constructor(status: Status) {
    super(status === 410 ? 'Example expired.' : 'Narration unavailable.');
    this.name = 'NarrationError';
    this.status = status;
  }
}

const LINK_TTL = 15 * 60_000;
const RATE_WINDOW = 24 * 60 * 60_000;
const MAX_ATTEMPTS = 60;
const MAX_LINKS = 32;
const MAX_ACTIVE = 2;
const MAX_WAITERS_PER_CUE = 16;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_LINE_LENGTH = 320;
const SAMPLE_RATE = realtimeOutput().format.rate;
const FRAME_BYTES = 2; // mono, signed 16-bit little-endian PCM
const BYTE_RATE = SAMPLE_RATE * FRAME_BYTES;
const MAX_PCM_BYTES = BYTE_RATE * 20;
const WAV_HEADER_BYTES = 44;
const MAX_WAV_BYTES = WAV_HEADER_BYTES + MAX_PCM_BYTES;

type Pending = { kind: 'pending'; result: Promise<Buffer>; expire: () => void; waiters: number };
type Attempt =
  | Pending
  | { kind: 'ready'; wav: Buffer }
  | { kind: 'failed' };
type Link = {
  expires: number;
  attempts: Map<NarrationCue, Attempt>;
  bytes: number;
  timer?: NodeJS.Timeout;
};

function pcmToWav(pcm: Buffer) {
  if (!Buffer.isBuffer(pcm) || pcm.length < BYTE_RATE / 4 ||
      pcm.length > MAX_PCM_BYTES || pcm.length % FRAME_BYTES !== 0)
    throw new NarrationError(503);

  let min = Infinity, max = -Infinity, audible = 0;
  for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
    const sample = pcm.readInt16LE(offset);
    if (sample < min) min = sample;
    if (sample > max) max = sample;
    if (Math.abs(sample) >= 150) audible++;
  }
  // Reject silence, constant offsets and isolated spikes.
  if (max - min < 300 || audible < SAMPLE_RATE / 100) throw new NarrationError(503);

  const wav = Buffer.alloc(WAV_HEADER_BYTES + pcm.length);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(BYTE_RATE, 28);
  wav.writeUInt16LE(FRAME_BYTES, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, WAV_HEADER_BYTES);
  return wav;
}

// The caller must pass the issued token, its original epoch-ms deadline, and
// the server-authored cue line, only after authorizing access to the walkthrough.
export class Narration {
  private links = new Map<string, Link>();
  private attempts: number[] = [];
  private active = 0;
  private cachedBytes = 0;
  private generate: (line: string, expires: number) => Promise<Buffer>;

  constructor(generate: (line: string, expires: number) => Promise<Buffer>) {
    this.generate = generate;
  }

  static withKey(key?: string): Narration | undefined {
    const apiKey = key?.trim();
    if (!apiKey) return undefined;
    return new Narration(async (line, expires) => {
      const { record } = await import('./realtime.ts');
      if (Date.now() >= expires) throw new NarrationError(410);
      return record(line, apiKey, undefined, expires);
    });
  }

  private clear(id: string, link: Link) {
    if (this.links.get(id) !== link) return;
    this.links.delete(id);
    clearTimeout(link.timer);
    this.cachedBytes -= link.bytes;
    for (const attempt of link.attempts.values()) {
      if (attempt.kind === 'pending') attempt.expire();
    }
    link.attempts.clear();
  }

  private track(id: string, expires: number): Link {
    const link: Link = { expires, attempts: new Map(), bytes: 0 };
    const expire = () => {
      const remaining = expires - Date.now();
      if (remaining > 0) link.timer = setTimeout(expire, remaining).unref();
      else this.clear(id, link);
    };
    this.links.set(id, link);
    expire();
    return link;
  }

  private async join(pending: Pending, expires: number): Promise<Buffer> {
    if (pending.waiters >= MAX_WAITERS_PER_CUE) throw new NarrationError(429);
    pending.waiters++;
    try {
      const wav = await pending.result;
      if (Date.now() >= expires) throw new NarrationError(410);
      return Buffer.from(wav);
    } finally { pending.waiters--; }
  }

  async clip(token: string, expires: number, cue: NarrationCue, line: string): Promise<Buffer> {
    const now = Date.now();
    for (const [id, link] of this.links) {
      if (link.expires <= now) this.clear(id, link);
    }
    if (!Number.isSafeInteger(expires) || expires <= now || expires - now > LINK_TTL)
      throw new NarrationError(410);
    if (typeof token !== 'string' || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token) ||
        (cue < 0 || cue > 5 || !Number.isInteger(cue)) ||
        typeof line !== 'string' || line.length > MAX_LINE_LENGTH ||
        !/\p{L}/u.test(line) || /[\p{Cc}\p{Cf}]|https?:|www\.|@/iu.test(line))
      throw new NarrationError(503);

    const id = createHash('sha256').update(token).digest('hex');
    const known = this.links.get(id);
    if (Date.now() >= expires || (known && known.expires !== expires)) throw new NarrationError(410);
    const previous = known?.attempts.get(cue);
    if (previous?.kind === 'ready') return Buffer.from(previous.wav);
    if (previous?.kind === 'failed') throw new NarrationError(503);
    if (previous?.kind === 'pending') return this.join(previous, expires);

    this.attempts = this.attempts.filter(timestamp => timestamp > now - RATE_WINDOW);
    // Reserve room for the largest permitted WAV before starting a recording.
    if (this.attempts.length >= MAX_ATTEMPTS || this.active >= MAX_ACTIVE ||
        this.cachedBytes + (this.active + 1) * MAX_WAV_BYTES > MAX_CACHE_BYTES ||
        (!known && this.links.size >= MAX_LINKS))
      throw new NarrationError(429);

    const link = known ?? this.track(id, expires);
    const deadline = Promise.withResolvers<never>();
    this.attempts.push(now);
    this.active++;
    const expired = () => Date.now() >= expires || this.links.get(id) !== link;
    // A caller can time out before record() settles. Hold the active slot
    // until the recorder itself finishes, and discard any late result.
    const recording = Promise.resolve().then(() => {
      if (expired()) throw new NarrationError(410);
      return this.generate(line, expires);
    }).then(pcm => {
      if (expired()) throw new NarrationError(410);
      const wav = pcmToWav(pcm);
      if (expired()) throw new NarrationError(410);
      this.cachedBytes += wav.length;
      link.bytes += wav.length;
      link.attempts.set(cue, { kind: 'ready', wav });
      return wav;
    }).finally(() => { this.active--; });

    const result = Promise.race([recording, deadline.promise]).catch(() => {
      if (expired()) {
        this.clear(id, link);
        throw new NarrationError(410);
      }
      link.attempts.set(cue, { kind: 'failed' });
      throw new NarrationError(503);
    });
    const pending: Pending = {
      kind: 'pending', result, waiters: 0,
      expire: () => deadline.reject(new NarrationError(410)),
    };
    link.attempts.set(cue, pending);
    return this.join(pending, expires);
  }
}
