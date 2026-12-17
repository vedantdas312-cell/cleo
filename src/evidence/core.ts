import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export type Row = { path: string; page: number; text: string; kind: string; blocked?: string; sha256?: string };
export type Source = { dir: string; file: string; path: string; sha256: string };
export type Budget = { entries: number; expanded: number };
export const MiB = 1024 * 1024;

// Only these messages can leave the extractor. Parser errors may contain private content.
export class Blocked extends Error {}
export function reason(error: unknown) {
  return error instanceof Blocked ? error.message : 'Unreadable, corrupt or incomplete evidence.';
}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Blocked(message);
}
export function row(source: Source, page: number, kind: string, text: string, blocked?: string): Row {
  return { path: source.path, sha256: source.sha256, page, kind, text, ...(blocked && { blocked }) };
}

export async function spool(input: AsyncIterable<Uint8Array>, file: string, limit: number) {
  const hash = createHash('sha256');
  let size = 0;
  async function* bounded() {
    for await (const chunk of input) {
      size += chunk.length;
      check(size <= limit, 'File exceeds the extraction size limit.');
      hash.update(chunk);
      yield chunk;
    }
  }
  await pipeline(bounded(), createWriteStream(file, { flags: 'wx', mode: 0o600 }));
  return { size, sha256: hash.digest('hex') };
}

// A fresh process group lets a timeout stop helper processes too (e.g. soffice.bin).
// Never pass application credentials, a shell command, or client filenames to a parser.
export async function command(dir: string, tool: string, args: string[], seconds = 40, outputLimit = MiB) {
  const linux = process.platform === 'linux';
  // V8 reserves virtual address ranges for WebAssembly and worker isolates.
  // Keep the smaller native tool limit, even for native LibreOffice.
  const addressSpace = tool === process.execPath ? 12 * 1024 * MiB : 1536 * MiB;
  const limits = ['--as=' + addressSpace, '--fsize=268435456', '--core=0', '--cpu=' + seconds, '--'];
  const child = spawn(linux ? 'prlimit' : tool, linux ? [...limits, tool, ...args] : args, {
    cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin', LANG: 'C.UTF-8',
      HOME: dir, TMPDIR: dir, OMP_THREAD_LIMIT: '1', OPENBLAS_NUM_THREADS: '1', SAL_USE_VCLPLUGIN: 'svp' },
  });
  const chunks: Buffer[] = [];
  let length = 0, error = '', stopped = false;
  function kill() {
    stopped = true;
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
  const timer = setTimeout(kill, seconds * 1000);
  child.stdout.on('data', (data: Buffer) => {
    length += data.length;
    if (length > outputLimit) kill();
    else chunks.push(data);
  });
  child.stderr.on('data', (data: Buffer) => {
    if (error.length < 4096) error += data.toString('utf8', 0, 4096);
  });
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(new Blocked(tool + ' or its resource limiter is unavailable.')));
      child.once('close', resolve);
    });
    check(!stopped, tool + ' exceeded the time or output limit.');
    if (tool === 'bwrap' && status !== 0 && /^bwrap: .*?(namespace|operation not permitted|permission denied)/im.test(error))
      throw new Blocked('Word sandbox setup denied or unavailable.');
    if (status !== 0 && /password|encrypted/i.test(error)) throw new Blocked('Encrypted or password-protected file.');
    check(status === 0, tool + ' failed or is unavailable. Review the original file.');
    return { stdout: Buffer.concat(chunks).toString('utf8'), warnings: error.trim() !== '' };
  } finally { clearTimeout(timer); }
}

// Split without discarding any characters or bisecting a surrogate pair.
export function* chunksOf(text: string, limit = 32000) {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + limit, text.length);
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
    yield text.slice(start, end);
    start = end;
  }
}
