import { DOMParser, XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import { posix } from 'node:path';
import { Blocked, check, chunksOf, reason, row, type Budget, type Row, type Source } from './core.ts';
import { officeParts } from './zip.ts';
import { wordPages } from './pages.ts';

type Parts = Map<string, Buffer>;
const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name));
function parse(parts: Parts, key: string) {
  const part = parts.get(key);
  check(part, 'Missing Office XML part.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(part);
  check(!/<!DOCTYPE|<!ENTITY|\x00/i.test(text), 'Unsafe or unsupported Office XML declaration.');
  // Bound DOM size before allocating nodes. Reject very deep nesting before parsing.
  let depth = 0, count = 0, attributes = 0;
  for (const match of text.matchAll(/<([^<>]*)>/g)) {
    const tag = match[1];
    check(tag.length <= 64000, 'Office XML tag size limit exceeded.');
    const attributeCount = tag.split('=').length - 1;
    attributes += attributeCount;
    check(attributeCount <= 256 && attributes <= 160000, 'Office XML attribute limit exceeded.');
    if (tag.startsWith('/')) depth--;
    else if (!/^[!?]/.test(tag) && !tag.endsWith('/')) depth++;
    check(++count <= 220000 && depth <= 128 && depth >= 0, 'Office XML complexity limit exceeded.');
  }
  check(depth === 0, 'Malformed Office XML.');
  return new DOMParser({ onError() { throw new Blocked('Malformed Office XML.'); } }).parseFromString(text, 'application/xml');
}

function* sections(lines: Iterable<string>) {
  let chunk = '';
  for (const line of lines) {
    if (chunk && line.length + chunk.length > 32000) { yield chunk; chunk = ''; }
    if (line.length > 32000) yield* chunksOf(line);
    else chunk += line;
  }
  if (chunk) yield chunk;
}

function* wordText(doc: Document) {
  for (const node of elements(doc, '*')) {
    if (node.localName === 't' || node.localName === 'delText') yield node.textContent ?? '';
    if (node.localName === 'tab' || node.localName === 'tc') yield '\t';
    if (node.localName === 'p' || node.localName === 'br') yield '\n';
  }
}
function* changes(doc: Document, key: string) {
  const serializer = new XMLSerializer();
  for (const el of elements(doc, '*')) {
    if (!/^(comment|commentReference|commentRangeStart|commentRangeEnd|ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|.*Change|move.*Range(Start|End))$/.test(el.localName ?? '')) continue;
    // Keep details such as author, time, change ID, deleted runs and prior formatting.
    yield key + ' ' + el.localName + ' ' + serializer.serializeToString(el) + '\n';
  }
}

async function* word(source: Source, parts: Parts): AsyncGenerator<Row> {
  const doc = parse(parts, 'word/document.xml');
  check(doc.documentElement?.localName === 'document', 'Invalid Word document.');
  const types = parse(parts, '[Content_Types].xml');
  check(elements(types, 'Override').some(t => t.getAttribute('ContentType') ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'), 'Unsupported or macro-enabled Word document.');
  let supplemental = 0;
  const annotations = { ...source, path: source.path + '::changes' };
  for (const key of parts.keys()) {
    if (key.startsWith('word/') && key.endsWith('.xml')) {
      const current = key === 'word/document.xml' ? doc : parse(parts, key);
      for (const text of sections(changes(current, key))) yield row(annotations, ++supplemental, 'docx-changes', text);
    }
  }
  let pages = 0;
  try {
    for await (const result of wordPages(source)) {
      pages = result.page;
      yield result;
    }
  } catch (error) {
    const why = 'Word pagination incomplete. ' + reason(error);
    yield row(source, pages + 1, 'docx', '', why);
    const fallback = { ...source, path: source.path + '::unpaginated' };
    let section = 0;
    for (const text of sections(wordText(doc))) yield row(fallback, ++section, 'docx-xml', text, why);
  }
}

function richText(node: Element) {
  return elements(node, 't').map(t => t.textContent ?? '').join('');
}

function* cells(doc: Document, shared: string[]) {
  for (const item of elements(doc, 'row')) {
    for (const cell of elements(item, 'c')) {
      const value = elements(cell, 'v')[0]?.textContent ?? null;
      const type = cell.getAttribute('t') ?? 'n';
      let decoded = value;
      if (type === 's') {
        check(value !== null && /^\d+$/.test(value) && shared[Number(value)] !== undefined, 'Invalid shared string reference.');
        decoded = shared[Number(value)];
      }
      if (type === 'inlineStr') decoded = richText(cell);
      const f = elements(cell, 'f')[0];
      const ref = cell.getAttribute('r');
      check(ref && /^[A-Z]{1,3}\d+$/.test(ref), 'Spreadsheet contains a cell without a valid address.');
      yield JSON.stringify({ cell: ref, type, value: decoded, style: cell.getAttribute('s'),
        hiddenRow: item.getAttribute('hidden'), formula: f ? '=' + (f.textContent ?? '') : undefined,
        formulaType: f?.getAttribute('t'), sharedFormula: f?.getAttribute('si'), range: f?.getAttribute('ref') }) + '\n';
    }
  }
}

function* spreadsheet(source: Source, parts: Parts): Generator<Row> {
  const book = parse(parts, 'xl/workbook.xml');
  const rels = elements(parse(parts, 'xl/_rels/workbook.xml.rels'), 'Relationship');
  const shared = parts.has('xl/sharedStrings.xml') ? elements(parse(parts, 'xl/sharedStrings.xml'), 'si').map(richText) : [];
  const sheets = elements(book, 'sheet');
  check(sheets.length && sheets.length <= 512, 'Empty or oversized workbook.');
  let page = 0;
  const seen = new Set<string>();
  for (const sheet of sheets) {
    const header = JSON.stringify({ sheet: sheet.getAttribute('name'), state: sheet.getAttribute('state') ?? 'visible',
      date1904: elements(book, 'workbookPr')[0]?.getAttribute('date1904') }) + '\nRaw cells and cached values. Formulas have not been recalculated.\n';
    try {
      check(header.length < 1024, 'Invalid sheet name.');
      const id = sheet.getAttribute('r:id');
      const rel = rels.find(item => id && item.getAttribute('Id') === id);
      const target = rel?.getAttribute('Target');
      check(target && rel?.getAttribute('TargetMode') !== 'External', 'Missing or external worksheet.');
      const key = posix.resolve('/xl', target).slice(1);
      check(/^xl\/worksheets\/[^/]+\.xml$/.test(key) && !seen.has(key), 'Unsupported or duplicate sheet reference.');
      seen.add(key);
      const doc = parse(parts, key);
      check(doc.documentElement?.localName === 'worksheet', 'Invalid worksheet.');
      let any = false;
      for (const text of sections(cells(doc, shared))) {
        any = true;
        yield row(source, ++page, 'spreadsheet', header + text);
      }
      if (!any) yield row(source, ++page, 'spreadsheet', header, 'Sheet has no readable cells.');
      if (elements(doc, 'drawing').length || elements(doc, 'legacyDrawing').length)
        yield row(source, ++page, 'spreadsheet-visual', header, 'Inspect spreadsheet drawings, charts and notes separately.');
    } catch (error) { yield row(source, ++page, 'spreadsheet', header.length < 1024 ? header : '', reason(error)); }
  }
  const serializer = new XMLSerializer();
  function* metadata() {
    for (const node of elements(book, 'definedName')) yield serializer.serializeToString(node) + '\n';
    for (const key of parts.keys()) {
      if (/^xl\/(styles|comments\d*|threadedComments\/[^/]+)\.xml$/.test(key)) {
        yield key + '\n';
        yield parts.get(key)!.toString('utf8') + '\n';
      }
    }
  }
  for (const text of sections(metadata())) yield row(source, ++page, 'spreadsheet-metadata', text);
  if ([...parts.keys()].some(key => /^xl\/(externalLinks\/|worksheets\/[^/]+\.xml$)/.test(key) && !seen.has(key)))
    yield row(source, ++page, 'spreadsheet', '', 'External data or unreferenced worksheets require inspection.');
}

export async function* office(source: Source, budget: Budget, wordFile: boolean): AsyncGenerator<Row> {
  const parts = await officeParts(source.file, budget);
  if (wordFile) yield* word(source, parts);
  else yield* spreadsheet(source, parts);
}
