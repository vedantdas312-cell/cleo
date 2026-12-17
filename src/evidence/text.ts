import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Parser } from 'htmlparser2';
import { Blocked, check, chunksOf, MiB, row, type Row, type Source } from './core.ts';

export const textFormats = {
  txt: 'text/plain', log: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  html: 'text/html', htm: 'text/html', csv: 'text/csv', tsv: 'text/tab-separated-values',
  json: 'application/json', jsonl: 'application/x-ndjson', srt: 'application/x-subrip', vtt: 'text/vtt',
};

export async function* utf8(path: string) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let readable = false;
  try {
    for await (const chunk of createReadStream(path, { highWaterMark: 32000 })) {
      const text = decoder.decode(chunk, { stream: true });
      check(!/[\u0000-\u0008\u000b\u000e-\u001f\ufffe\uffff]/u.test(text), 'Binary content in a text file.');
      readable ||= !!text.trim();
      yield text;
    }
    decoder.decode(); // Reject incomplete trailing sequences.
  } catch (error) {
    if (error instanceof TypeError) throw new Blocked('Text is not valid UTF-8.');
    throw error;
  }
  check(readable, 'No readable text in this file.');
}

// Parse static text only. Never execute scripts, load styles or resolve resources.
// Bound the input as well as parser events (a single unclosed tag can span chunks).
async function* html(source: Source) {
  check((await stat(source.file)).size <= 8 * MiB, 'HTML exceeds the 8 MiB parsing limit.');
  const skip = new Set(['script', 'style', 'template']);
  const block = /^(address|article|aside|blockquote|br|div|footer|h[1-6]|header|hr|li|main|p|pre|section|table|title|tr)$/;
  let depth = 0, events = 0, hidden = 0, visual = false, text = '';
  let lineStart = true;
  function append(value: string) {
    if (!value) return;
    text += value;
    lineStart = value.endsWith('\n');
  }
  const count = () => check(++events <= 500000 && depth <= 256, 'HTML complexity limit exceeded.');
  function newline() {
    if (!lineStart) append('\n');
  }
  const parser = new Parser({
    onopentag(name, attrs) {
      depth++;
      count();
      if (skip.has(name)) hidden++;
      if (hidden) return;
      if (block.test(name)) newline();
      if (/^(img|svg|video|audio|canvas|iframe|object|embed|input)$/.test(name)) {
        visual = true;
        if (name === 'img' && attrs.alt) append(' ' + attrs.alt + ' ');
      }
    },
    onattribute: count,
    ontext(value) {
      count();
      if (!hidden) append(value);
    },
    onclosetag(name) {
      depth--;
      if (!hidden) {
        if (block.test(name)) newline();
        if (name === 'td' || name === 'th') append('\t');
      }
      if (skip.has(name)) hidden--;
    },
  }, { decodeEntities: true });
  for await (const chunk of utf8(source.file)) parser.write(chunk);
  parser.end();
  check(text.trim(), 'No readable static HTML text. Inspect the original.');
  let unit = 0;
  for (const section of chunksOf(text, 5000)) if (section.trim()) yield row(source, ++unit, 'html', section);
  if (visual) yield row(source, ++unit, 'html-embedded', '', 'Inspect embedded HTML media or interactive content separately.');
}

export async function* textEvidence(source: Source, ext: string): AsyncGenerator<Row> {
  if (ext === 'html' || ext === 'htm') return yield* html(source);
  const kind = ext === 'csv' || ext === 'tsv' ? 'table' : 'text';
  let unit = 0;
  for await (const text of utf8(source.file)) {
    for (const section of chunksOf(text, 5000)) yield row(source, ++unit, kind, section);
  }
}
