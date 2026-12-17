import { execFile } from 'node:child_process';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { Blocked, MiB, spool, type Budget } from '../evidence/core.ts';
import { textFormats, utf8 } from '../evidence/text.ts';
import { directory, officeParts, unpack } from '../evidence/zip.ts';
import { chunkSize, formats, Rejected, type ReadBlock, type Upload } from './storage.ts';

type Tool = 'clamscan' | 'file' | 'pdfinfo';
type Run = (tool: Tool, args: string[], dir: string) => Promise<string>;

function unavailable(): never {
  throw new Error('File inspection unavailable.');
}

const invoke = promisify(execFile);
const execute: Run = async (tool, args, dir) => {
  // Fixed executable paths, no inherited credentials or client filenames.
  try {
    const { stdout, stderr } = await invoke('/usr/bin/' + tool, args, {
      cwd: dir, timeout: tool === 'clamscan' ? 180_000 : 15_000, killSignal: 'SIGKILL',
      env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, LC_ALL: 'C', TZ: 'UTC' },
      maxBuffer: 128 * 1024, encoding: 'utf8',
    });
    if (stderr.trim()) unavailable();
    return stdout;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (Number(code) === 1 && tool === 'clamscan' && !args.includes('--version')) throw new Rejected();
    if (Number(code) === 1 && tool === 'pdfinfo') throw new Rejected();
    unavailable();
  }
};

function requireFile(ok: unknown): asserts ok {
  if (!ok) throw new Rejected();
}

function checkDatabase(version: string) {
  // A binary with no usable database reports only its own version. Check the
  // signed database build date exposed by the engine, never the download mtime.
  const match = /^ClamAV [^/\r\n]+\/[1-9]\d*\/([A-Za-z]{3} [A-Za-z]{3} +\d{1,2} \d\d:\d\d:\d\d \d{4})$/.exec(version.trim());
  const age = match ? Date.now() - Date.parse(match[1] + ' UTC') : NaN;
  if (!Number.isFinite(age) || age < -300_000 || age > 7 * 86400_000) unavailable();
}

async function inspect(dir: string, path: string, name: string, budget: Budget, depth: number, run: Run) {
  const ext = extname(name).toLowerCase().slice(1);
  requireFile(depth <= 3 && Object.hasOwn(formats, ext));
  const mime = formats[ext as keyof typeof formats];
  const detected = (await run('file', ['-b', '--mime-type', '--', path], dir)).trim();
  const variants: Record<string, string[]> = {
    csv: ['text/plain'], txt: ['text/csv'], tsv: ['text/plain', 'text/csv'],
    html: ['text/plain'], htm: ['text/plain'], md: ['text/plain', 'text/x-markdown'],
    markdown: ['text/plain', 'text/x-markdown'], json: ['text/plain'], jsonl: ['text/plain', 'application/json'],
    srt: ['text/plain'], vtt: ['text/plain'], wav: ['audio/x-wav'],
    m4a: ['audio/x-m4a'], docx: ['application/zip'], xlsx: ['application/zip'],
  };
  requireFile(detected === mime || variants[ext]?.includes(detected));
  if (Object.hasOwn(textFormats, ext)) {
    // file(1) may only inspect a prefix. Validate the whole stream, including ZIP members.
    for await (const _chunk of utf8(path)) { /* validation only */ }
  } else if (ext === 'pdf') {
    const info = await run('pdfinfo', [path], dir);
    requireFile(/^Encrypted:\s+no\s*$/m.test(info) && /^Pages:\s+[1-9]\d*\s*$/m.test(info));
  } else if (ext === 'docx' || ext === 'xlsx') {
    const parts = await officeParts(path, budget);
    const main = ext === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
    requireFile(parts.get(main)?.length && parts.get('_rels/.rels')?.length);
    const types = parts.get('[Content_Types].xml')?.toString('utf8');
    requireFile(types?.includes(mime.replace(/\.(document|sheet)$/, '.$1.main+xml')) && !/macroEnabled/i.test(types));
    for (const data of parts.values()) requireFile(!/<!DOCTYPE|<!ENTITY|\x00/i.test(data.toString('utf8')));
  } else if (ext === 'zip') {
    requireFile(depth < 3);
    const entries = await directory(path, budget, false);
    for (const entry of entries) {
      // Only a generated depth-based path is used on disk. Extraction checks
      // member bounds, compression ratio, CRC, duplicate names and total bytes.
      const child = join(dir, 'member-' + depth);
      const data = await unpack(path, entry, child);
      requireFile(data.size > 0);
      await inspect(dir, child, entry.name, budget, depth + 1, run);
      await unlink(child);
    }
  }
  return mime;
}

// Clamscan loads a signature database per process. Bound parallel memory on a
// Maritime worker. A busy worker leaves the receipt retryable, never accepted.
let occupied = false;
export async function localScan(file: Upload, block: ReadBlock, run: Run = execute) {
  requireFile(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 512 * MiB);
  if (occupied) unavailable();
  occupied = true;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'cleo-scan-'));
    const path = join(dir, 'payload');
    checkDatabase(await run('clamscan', ['--version'], dir));
    async function* chunks() {
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const part = await block(offset);
        if (!Buffer.isBuffer(part) || part.length !== Math.min(chunkSize, file.size - offset)) unavailable();
        yield part;
      }
    }
    const result = await spool(chunks(), path, file.size);
    if (result.size !== file.size) unavailable();
    const report = await run('clamscan', [
      '--alert-exceeds-max=yes', '--alert-encrypted=yes', '--alert-macros=yes',
      '--max-filesize=513M', '--max-scansize=1536M', '--max-files=10000',
      '--max-scantime=120000', '--tempdir=' + dir, path,
    ], dir);
    if (!/^Known viruses:\s+[1-9]\d*\s*$/m.test(report) || !/^Scanned files:\s+1\s*$/m.test(report)
      || !/^Infected files:\s+0\s*$/m.test(report) || !report.includes(path + ': OK')
      || /WARNING|ERROR|\bFOUND\b|\bSkipped\b/i.test(report)) unavailable();
    requireFile(file.mime === await inspect(dir, path, file.name, { entries: 0, expanded: 0 }, 0, run));
    return result.sha256;
  } catch (error) {
    if (error instanceof Blocked || error instanceof Rejected) throw new Rejected();
    unavailable();
  } finally {
    try { if (dir) await rm(dir, { recursive: true, force: true }); }
    finally { occupied = false; }
  }
}
