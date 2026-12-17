import {ensure} from './access.ts';
import {chunkSize,formats} from './storage.ts';

export function metadata(name: unknown, size: unknown) {
  ensure(typeof name === 'string' && name.trim() === name && !name.startsWith('.') && name.isWellFormed() &&
    Buffer.byteLength(name) <= 220 && !/[\\/:!*?"<>|\p{Cc}\p{Cf}]/u.test(name));
  ensure(typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= 512 * chunkSize,413);
  const ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase();
  ensure(name.includes('.') && Object.hasOwn(formats,ext),415);
  return { name, size, mime: formats[ext as keyof typeof formats] };
}
