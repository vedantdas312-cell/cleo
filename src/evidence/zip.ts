import { createReadStream } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { createInflateRaw, crc32 } from 'node:zlib';
import { Blocked, check, MiB, spool, type Budget } from './core.ts';

type Member = { name: string; offset: number; method: number; size: number; compressed: number; crc: number };

export function safeName(name: string) {
  return name.length <= 512 && name.isWellFormed() && !/[\\:!*?"<>|\p{Cc}\p{Cf}\ufffd]/u.test(name)
    && name.split('/').every(part => !!part.trim() && !/^[.]{1,2}$/.test(part.trim()) && !/[. ]$/.test(part));
}

async function bytes(fd: FileHandle, start: number, length: number) {
  check(start >= 0, 'Invalid ZIP offset.');
  const result = Buffer.alloc(length);
  const { bytesRead } = await fd.read(result, 0, length, start);
  check(bytesRead === length, 'Incomplete ZIP directory.');
  return result;
}

// Inspect raw names before any sanitization or duplicate overwrites by a ZIP library.
// Only ordinary, single-volume ZIP32 archives are accepted. No paths are materialized.
export async function directory(file: string, budget: Budget, office: boolean) {
  const size = (await stat(file)).size;
  const fd = await open(file, 'r');
  try {
    const tail = await bytes(fd, Math.max(0, size - 65557), Math.min(size, 65557));
    const i = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
    check(i >= 0 && i + 22 <= tail.length && i + 22 + tail.readUInt16LE(i + 20) === tail.length, 'Invalid ZIP trailer.');
    const count = tail.readUInt16LE(i + 10);
    const start = tail.readUInt32LE(i + 16), length = tail.readUInt32LE(i + 12);
    check(!tail.readUInt32LE(i + 4) && tail.readUInt16LE(i + 8) === count && start + length === size - tail.length + i,
      'Unsupported multi-volume, ZIP64 or malformed ZIP.');
    budget.entries += count;
    check(count <= (office ? 2048 : 512) && budget.entries <= 8192 && length <= 4 * MiB, 'Archive entry limit exceeded.');
    const records = await bytes(fd, start, length);
    const names = new Set<string>(), members: Member[] = [];
    const ranges: { start: number; end: number }[] = [];
    let pos = 0, total = 0;
    for (let n = 0; n < count; n++) {
      check(pos + 46 <= length && records.readUInt32LE(pos) === 0x02014b50, 'Invalid ZIP record.');
      const flags = records.readUInt16LE(pos + 8), method = records.readUInt16LE(pos + 10);
      const crc = records.readUInt32LE(pos + 16);
      const compressed = records.readUInt32LE(pos + 20), size = records.readUInt32LE(pos + 24);
      const namelen = records.readUInt16LE(pos + 28);
      const attrs = records.readUInt32LE(pos + 38), offset = records.readUInt32LE(pos + 42);
      const raw = records.subarray(pos + 46, pos + 46 + namelen);
      const name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
      const dir = name.endsWith('/');
      check(safeName(dir ? name.slice(0, -1) : name), 'Unsafe ZIP path rejected.');
      const key = name.normalize('NFC').toLowerCase();
      check(!names.has(key), 'Duplicate ZIP path rejected.');
      names.add(key);
      check(!(flags & 0x2041), 'Encrypted ZIP entry.');
      check(!(flags & ~0x080e) && !records.readUInt16LE(pos + 34) && (method === 0 || method === 8), 'Unsupported ZIP encoding.');
      const type = (attrs >>> 16) & 0xf000;
      check(!type || type === (dir ? 0x4000 : 0x8000), 'ZIP links and special files are forbidden.');
      check(!dir || !size, 'Invalid ZIP directory entry.');
      total += size;
      budget.expanded += size;
      check(size <= 256 * MiB && total <= (office ? 96 : 512) * MiB && budget.expanded <= 768 * MiB
        && size <= Math.max(MiB, compressed * 200), 'Archive expansion or compression ratio limit exceeded.');
      check(method !== 0 || size === compressed, 'Incorrect ZIP size.');
      const local = await bytes(fd, offset, 30 + namelen);
      check(local.readUInt32LE(0) === 0x04034b50 && local.readUInt16LE(6) === flags
        && local.readUInt16LE(8) === method && local.readUInt16LE(26) === namelen && local.subarray(30).equals(raw),
        'ZIP header or filename mismatch.');
      const data = offset + 30 + namelen + local.readUInt16LE(28);
      check(data + compressed <= start, 'Invalid ZIP member length.');
      if (!(flags & 8)) {
        check(crc === local.readUInt32LE(14) && compressed === local.readUInt32LE(18)
          && size === local.readUInt32LE(22), 'Mismatched ZIP sizes or checksums.');
      }
      ranges.push({ start: offset, end: data + compressed });
      if (!dir) members.push({ name, offset: data, compressed, method, size, crc });
      pos += 46 + namelen + records.readUInt16LE(pos + 30) + records.readUInt16LE(pos + 32);
    }
    check(pos === length && members.length, 'Empty or incomplete ZIP archive.');
    ranges.sort((a, b) => a.start - b.start);
    check(ranges.every((range, i) => i === 0 || range.start >= ranges[i - 1].end), 'Overlapping ZIP entries.');
    return members;
  } finally { await fd.close(); }
}

async function* expand(file: string, entry: Member) {
  const input = entry.compressed ? createReadStream(file, { start: entry.offset, end: entry.offset + entry.compressed - 1 }) : undefined;
  const inflate = entry.method === 8 ? createInflateRaw() : undefined;
  let length = 0, crc = 0;
  try {
    if (input && inflate) input.on('error', error => inflate.destroy(error)).pipe(inflate);
    if (input) for await (const chunk of inflate ?? input) {
      length += chunk.length;
      check(length <= entry.size, 'ZIP member exceeds its declared size.');
      crc = crc32(chunk, crc);
      yield chunk as Buffer;
    }
    check(length === entry.size && crc === entry.crc && (!inflate || inflate.bytesWritten === entry.compressed),
      'ZIP integrity check failed.');
  } catch (error) {
    if (error instanceof Blocked) throw error;
    throw new Blocked('Corrupt ZIP member.');
  } finally { input?.destroy(); inflate?.destroy(); }
}

export function unpack(file: string, entry: Member, destination: string) {
  return spool(expand(file, entry), destination, entry.size);
}

export async function officeParts(file: string, budget: Budget) {
  const entries = await directory(file, budget, true);
  const parts = new Map<string, Buffer>();
  let total = 0;
  for (const entry of entries) {
    check(!/vbaProject|activeX|embeddings\/|\.bin$|\.exe$/i.test(entry.name), 'Embedded executable, macro or object requires manual inspection.');
    const xml = /\.(xml|rels)$/i.test(entry.name);
    if (xml) {
      total += entry.size;
      check(total <= 24 * MiB && entry.size <= 8 * MiB, 'Office XML size limit exceeded.');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of expand(file, entry)) if (xml) chunks.push(chunk);
    if (xml) parts.set(entry.name, Buffer.concat(chunks));
  }
  return parts;
}
