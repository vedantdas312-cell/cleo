import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Blocked, check, chunksOf, MiB, reason, row, spool, type Budget, type Row, type Source } from './core.ts';
import { directory, safeName, unpack } from './zip.ts';
import { image, pdf } from './pages.ts';
import { office } from './office.ts';
import { media } from './media.ts';

export type EvidenceRow = Row;
type Context = { env: NodeJS.ProcessEnv; budget: Budget };

async function* webChunks(input: ReadableStream<Uint8Array>) {
  const reader = input.getReader();
  let complete = false;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) { complete = true; break; }
      yield result.value;
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function* plain(source: Source, kind: string): AsyncGenerator<Row> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let page = 0, readable = false;
  function* emit(text: string) {
    check(!/[\u0000-\u0008\u000b\u000e-\u001f\ufffe\uffff]/u.test(text), 'Binary content in a text file.');
    readable ||= !!text.trim();
    for (const section of chunksOf(text)) yield row(source, ++page, kind, section);
  }
  try {
    for await (const chunk of createReadStream(source.file, { highWaterMark: 32000 }))
      yield* emit(decoder.decode(chunk, { stream: true }));
    yield* emit(decoder.decode());
  } catch (error) {
    if (error instanceof TypeError) throw new Blocked('Text is not valid UTF-8.');
    throw error;
  }
  check(readable, 'No readable text in this file.');
}

function filename(dir: string, name: string) {
  const ext = extname(name).toLowerCase();
  return join(dir, 'input' + (/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin'));
}

async function* archive(source: Source, context: Context, depth: number): AsyncGenerator<Row> {
  check(depth < 3, 'Archive nesting limit exceeded.');
  const entries = await directory(source.file, context.budget, false);
  for (const entry of entries) {
    const path = source.path + '!/' + entry.name;
    check(Buffer.byteLength(path) <= 1800, 'Nested evidence path exceeds the index limit.');
    const dir = await mkdtemp(join(source.dir, 'member-'));
    const file = filename(dir, entry.name);
    try {
      let member;
      try { member = await unpack(source.file, entry, file); }
      catch (error) {
        yield { path, page: 1, kind: 'archive-member', text: '', blocked: reason(error) };
        continue;
      }
      yield* extract({ dir, file, path, sha256: member.sha256 }, context, depth + 1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

async function* route(source: Source, context: Context, depth: number): AsyncGenerator<Row> {
  const fd = await open(source.file, 'r');
  const head = Buffer.alloc(16);
  try { await fd.read(head, 0, head.length, 0); } finally { await fd.close(); }
  const starts = (hex: string) => head.toString('hex').startsWith(hex);
  const mismatch = 'File content does not match the filename.';
  const ext = extname(source.path).toLowerCase();
  const magic = head.toString('latin1');
  if (ext === '.pdf') {
    check(magic.startsWith('%PDF-'), mismatch);
    yield* pdf(source);
  } else if (['.docx', '.xlsx', '.zip'].includes(ext)) {
    check(!starts('d0cf11e0a1b11ae1'), 'Encrypted or legacy Office file.');
    check(starts('504b0304') || starts('504b0506'), mismatch);
    if (ext === '.zip') yield* archive(source, context, depth);
    else yield* office(source, context.budget, ext === '.docx');
  } else if (['.txt', '.md', '.csv', '.tsv', '.log', '.json', '.srt', '.vtt'].includes(ext)) {
    check(!magic.startsWith('%PDF-') && !starts('504b0304'), mismatch);
    yield* plain(source, ext === '.csv' || ext === '.tsv' ? 'table' : 'text');
  } else if (['.jpg', '.jpeg', '.png', '.tiff', '.tif', '.bmp', '.webp', '.gif'].includes(ext)) {
    const signatures: Record<string, boolean> = {
      '.jpg': starts('ffd8ff'), '.jpeg': starts('ffd8ff'), '.png': starts('89504e470d0a1a0a'),
      '.bmp': starts('424d'), '.webp': magic.startsWith('RIFF') && magic.slice(8, 12) === 'WEBP',
      '.gif': /^GIF8[79]a/.test(magic),
    };
    check(signatures[ext] ?? (starts('49492a00') || starts('4d4d002a')), mismatch);
    yield* image(source);
  } else {
    const video = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.3gp'].includes(ext);
    check(video || ['.m4a', '.mp3', '.wav', '.flac', '.ogg', '.opus', '.aac', '.weba'].includes(ext),
      'Unsupported file format. Review the original or supply a supported export.');
    yield* media(source, context.env, video);
  }
}

async function* extract(source: Source, context: Context, depth: number): AsyncGenerator<Row> {
  let page = 0;
  try {
    for await (const result of route(source, context, depth)) {
      if (result.path === source.path) page = result.page;
      if (result.text.includes('\0') || !result.text.isWellFormed()) {
        yield { ...result, text: '', blocked: 'Extracted text contains invalid characters. Inspect the original.' };
      } else yield result;
    }
  } catch (error) { yield row(source, page + 1, 'blocked', '', reason(error)); }
}

export async function* extractEvidence(input: ReadableStream<Uint8Array>, name: string,
  options?: { env?: NodeJS.ProcessEnv }): AsyncGenerator<EvidenceRow> {
  const valid = safeName(name) && !name.includes('/');
  const path = valid ? name : 'invalid-filename';
  let dir: string | undefined, last = 0, sha256: string | undefined;
  try {
    if (!valid) {
      await input.cancel().catch(() => undefined);
      throw new Blocked('Unsafe evidence filename.');
    }
    dir = await mkdtemp(join(tmpdir(), 'cleo-evidence-'));
    const file = filename(dir, name);
    const uploaded = await spool(webChunks(input), file, 1024 * MiB);
    sha256 = uploaded.sha256;
    check(uploaded.size, 'Empty evidence file.');
    const context = { env: options?.env ?? process.env, budget: { entries: 0, expanded: 0 } };
    let rows = 0, characters = 0;
    for await (const result of extract({ dir, file, path, sha256 }, context, 0)) {
      characters += result.text.length;
      check(++rows <= 20000 && characters <= 128 * MiB, 'Extraction output limit reached. Remaining material requires separate review.');
      if (result.path === path) last = result.page;
      yield result;
    }
    check(rows, 'No readable evidence.');
  } catch (error) {
    yield { path, page: last + 1, kind: 'blocked', text: '', blocked: reason(error), sha256 };
  } finally { if (dir) await rm(dir, { recursive: true, force: true }); }
}
