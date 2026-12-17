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

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

// Deleted and moved-away runs belong only in the revision record, never in the
// current wording. Traverse in document order, including paragraphs in tables.
function* wordText(node: Element, ns: string, gaps: Set<string>, markPages = false): Generator<string> {
  const name = node.localName ?? '';
  if (/^(drawing|pict|object|altChunk|subDoc|AlternateContent|sym|oMath|control|contentPart)$/.test(name))
    gaps.add('Embedded, visual or alternate Word content needs inspection.');
  if (node.namespaceURI === ns) {
    if (name === 'del' || name === 'moveFrom' || name === 'delText') return;
    // Page fields are layout instructions, not missing document wording.
    if (name === 'instrText' && /^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?:\s+\\\*\s+\w+)*\s*$/i.test(node.textContent ?? '')) return;
    if (markPages && name === 'lastRenderedPageBreak') yield '\f';
    if (name === 't') {
      check(!node.textContent?.includes('\f'), 'Invalid Word text control character.');
      check(!Array.from(node.childNodes).some(child => child.nodeType === 1), 'Malformed Word text run.');
      yield node.textContent ?? '';
      return;
    }
    if (name === 'tab' || name === 'ptab') yield '\t';
    if (name === 'br' || name === 'cr') yield '\n';
    if (name === 'noBreakHyphen') yield '\u2011';
    if (name === 'softHyphen') yield '\u00ad';
    if (/^(vanish|webHidden|dataBinding|ffData)$/.test(name)) gaps.add('Hidden or dynamic Word content needs inspection.');
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) yield* wordText(child as Element, ns, gaps, markPages);
    else if ((child.nodeType === 3 || child.nodeType === 4) && child.textContent?.trim())
      gaps.add('Unsupported Word text or field instructions need inspection.');
  }
  if (node.namespaceURI === ns) {
    if (name === 'p' || name === 'tr') yield '\n';
    if (name === 'tc') yield '\t';
  }
}

// Saved boundaries describe the last layout, not necessarily today's display.
// Require a complete set, cross-check the count, and decline ambiguous layouts
// (including continuous section breaks, which Word can mark as page breaks).
function savedLayout(parts: Parts, body: Element, ns: string, text: string) {
  if (!text.includes('\f') || !parts.has('docProps/app.xml')) return;
  const pages = text.split('\f');
  if (pages.length > 5000 || pages.some(page => !page.trim())) return;
  const nodes = Array.from(body.getElementsByTagNameNS(ns, '*'));
  const breaks = nodes.filter(n => n.localName === 'lastRenderedPageBreak');
  if (breaks.length !== pages.length - 1 || breaks.some(n => (n.parentNode as Element)?.localName !== 'r') ||
      nodes.some(n => /^(ins|del|moveFrom|moveTo|pageBreakBefore|pgNumType|txbxContent)$/.test(n.localName ?? '') ||
        (n.localName === 'sectPr' && n.parentNode !== body) ||
        (n.localName === 'br' && n.getAttributeNS(ns, 'type') === 'page'))) return;
  try {
    const props = parse(parts, 'docProps/app.xml');
    const counts = elements(props, 'Pages');
    const root = props.documentElement;
    if (root?.localName === 'Properties' && root.namespaceURI === 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties' &&
        counts.length === 1 && counts[0].namespaceURI === root.namespaceURI &&
        counts[0].parentNode === root && counts[0].textContent?.trim() === String(pages.length))
      return pages;
  } catch { /* Optional metadata cannot establish page locations. Use the renderer. */ }
}

// Readers sort by path, then page. From the first split onward, give every
// row a fixed-width document ordinal (20,000 row limit), including later
// unsplit pages. The separate page column always holds the physical page.
function pageSplitter() {
  let ordinal = 0;
  return function* pageParts(page: Row): Generator<Row> {
    if (!ordinal && page.text.length <= 5000) { yield page; return; }
    const nextPath = () => page.path + ' · part ' + String(++ordinal).padStart(5, '0');
    let readable = false;
    for (const text of chunksOf(page.text, 5000)) {
      if (!text.trim()) continue;
      readable = true;
      yield { ...page, path: nextPath(), text };
    }
    if (!readable) yield { ...page, path: nextPath(), text: '', blocked: page.blocked ?? 'No readable Word page text.' };
  };
}

const wording = (text: string) => text.replace(/\s+/g, ' ').trim();

function* changes(doc: Document, key: string) {
  const serializer = new XMLSerializer();
  for (const el of elements(doc, '*')) {
    if (!/^(comment|commentReference|commentRangeStart|commentRangeEnd|ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|.*Change|move.*Range(Start|End))$/.test(el.localName ?? '')) continue;
    // Keep details such as author, time, change ID, deleted runs and prior formatting.
    yield key + ' ' + el.localName + ' ' + serializer.serializeToString(el) + '\n';
  }
}

async function* word(source: Source, parts: Parts, mode?: string): AsyncGenerator<Row> {
  const doc = parse(parts, 'word/document.xml');
  const root = doc.documentElement;
  const ns = root?.namespaceURI;
  check(root?.localName === 'document' && ns && wordNamespaces.has(ns), 'Invalid Word document.');
  const bodies = doc.getElementsByTagNameNS(ns, 'body');
  check(bodies.length === 1 && bodies[0].parentNode === root, 'Missing or invalid Word body.');
  const types = parse(parts, '[Content_Types].xml');
  const main = elements(types, 'Override').filter(t => t.getAttribute('PartName') === '/word/document.xml');
  check(main.length === 1 && main[0].getAttribute('ContentType') ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' &&
    !/macroEnabled/i.test(parts.get('[Content_Types].xml')!.toString('utf8')), 'Unsupported or macro-enabled Word document.');
  const targets = elements(parse(parts, '_rels/.rels'), 'Relationship')
    .filter(r => r.getAttribute('Type')?.endsWith('/officeDocument'));
  check(targets.length === 1 && targets[0].getAttribute('TargetMode') !== 'External' &&
    /^\/?word\/document\.xml$/.test(targets[0].getAttribute('Target') ?? ''), 'Invalid Word document relationship.');

  let supplemental = 0;
  const annotations = { ...source, path: source.path + '::changes' };
  const gaps = new Set<string>();
  // A package can retain stories from an earlier revision. Only active body
  // references through the matching internal relationship establish current text.
  const relNS = ns.startsWith('http://purl.') ? 'http://purl.oclc.org/ooxml/officeDocument/relationships'
    : 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relsKey = 'word/_rels/document.xml.rels';
  const rels = new Map<string,{type:string,key:string}>();
  if (parts.has(relsKey)) {
    for (const rel of elements(parse(parts, relsKey), 'Relationship')) {
      const id = rel.getAttribute('Id'), target = rel.getAttribute('Target'), type = rel.getAttribute('Type');
      if (!id || !target || !type?.startsWith(relNS + '/') || rel.getAttribute('TargetMode') === 'External') continue;
      check(!rels.has(id), 'Duplicate Word relationship.');
      rels.set(id, {type:type.slice(relNS.length + 1),key:posix.resolve('/word', target).slice(1)});
    }
  }
  const stories = new Map<string,string>();
  const notes = new Set<string>();
  for (const ref of ['header','footer','footnote','endnote','comment']) {
    const targets = [...rels.values()].filter(r => r.type === ref + 's');
    for (const node of Array.from(bodies[0].getElementsByTagNameNS(ns, ref + 'Reference'))) {
      let parent = node.parentNode as Element | null;
      while (parent && parent !== bodies[0] && !(parent.namespaceURI === ns &&
        /^(del|moveFrom|sectPrChange)$/.test(parent.localName ?? ''))) parent = parent.parentNode as Element | null;
      if (parent !== bodies[0]) continue;
      if (ref === 'header' || ref === 'footer') {
        const rel = rels.get(node.getAttributeNS(relNS,'id') ?? '');
        if (rel?.type === ref) stories.set(rel.key, ref === 'header' ? 'hdr' : 'ftr');
        else gaps.add('A referenced Word header or footer is missing.');
      } else {
        const id = node.getAttributeNS(ns,'id');
        if (targets.length === 1 && id) notes.add(targets[0].key + ':' + ref + ':' + id);
        else gaps.add('A referenced Word note or comment is missing.');
      }
    }
  }
  for (const key of parts.keys()) {
    if (!key.startsWith('word/') || !key.endsWith('.xml')) continue;
    const current = key === 'word/document.xml' ? doc : parse(parts, key);
    for (const change of sections(changes(current, key))) {
      for (const text of chunksOf(change, 5000)) yield row(annotations, ++supplemental, 'word-changes', text);
    }
    const story = current.documentElement;
    if (story?.namespaceURI !== ns || !/^(hdr|ftr|footnotes|endnotes|comments)$/.test(story.localName ?? '')) continue;
    const active: Element[] = [];
    if (story.localName === 'hdr' || story.localName === 'ftr') {
      if (stories.get(key) === story.localName) {
        active.push(story);
        stories.delete(key);
      } else gaps.add('Unreferenced Word header or footer excluded. Inspect the original.');
    } else {
      const item = story.localName!.slice(0, -1);
      for (const note of Array.from(story.getElementsByTagNameNS(ns, item))) {
        if (note.parentNode !== story) continue;
        if (notes.delete(key + ':' + item + ':' + note.getAttributeNS(ns, 'id'))) {
          if (item !== 'comment') active.push(note); // Comments are revision evidence above.
        } else if (item !== 'comment' && !/^(separator|continuationSeparator|continuationNotice)$/.test(note.getAttributeNS(ns,'type') ?? ''))
          gaps.add('Unreferenced Word note excluded. Inspect the original.');
      }
    }
    const extra = { ...source, path: source.path + '::' + key };
    let unit = 0;
    for (const part of active) {
      for (const text of chunksOf(Array.from(wordText(part, ns, gaps)).join(''), 5000))
        if (text.trim()) yield row(extra, ++unit, 'word-note', text);
    }
  }
  if (notes.size) gaps.add('A referenced Word note or comment is missing.');
  if (stories.size) gaps.add('A referenced Word header or footer is missing.');

  const bodyGaps = new Set<string>();
  const marked = Array.from(wordText(bodies[0], ns, bodyGaps, true)).join('');
  for (const gap of bodyGaps) gaps.add(gap);
  const saved = !gaps.size && savedLayout(parts, bodies[0], ns, marked);
  const pageParts = pageSplitter();
  if (saved) {
    const layout = { ...source, path: source.path + ' (saved Word layout)' };
    for (const [index, text] of saved.entries()) yield* pageParts(row(layout, index + 1, 'docx', text));
  } else {
    let pages = 0, incomplete = false;
    const bodyText = marked.replaceAll('\f', '');
    const expected = wording(bodyText);
    let matched = 0;
    try {
      for await (const result of wordPages(source, mode, !gaps.size)) {
        // A running footer or list label can supply missing characters.
        // Only a full match, allowing layout whitespace, replaces native text.
        const rendered = (pages ? ' ' : '') + wording(result.text);
        if (!expected.startsWith(rendered, matched)) incomplete = true;
        matched += rendered.length;
        pages = result.page;
        incomplete ||= !!result.blocked || !result.text.trim();
        yield* pageParts(result);
      }
    } catch (error) {
      // No renderer is required for verified static text. A failure midway through
      // real pages is different: preserve the pages and report the interruption.
      if (process.platform === 'linux') console.warn('Using Word text units.', reason(error));
      if (pages) gaps.add('Word pagination interrupted. ' + reason(error));
      incomplete = true;
    }
    if (!pages || incomplete || matched !== expected.length) {
      const fallback = pages ? { ...source, path: source.path + '::unpaginated' } : source;
      let unit = 0;
      for (const text of chunksOf(bodyText, 5000))
        if (text.trim()) yield row(fallback, ++unit, 'word-text', text);
      if (!unit) gaps.add('No readable Word body text. Inspect the original.');
    }
  }
  let issue = 0;
  for (const gap of gaps) yield row({ ...source, path: source.path + '::coverage' }, ++issue, 'word-coverage', '', gap);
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

export async function* office(source: Source, budget: Budget, wordFile: boolean, mode?: string): AsyncGenerator<Row> {
  const parts = await officeParts(source.file, budget);
  if (wordFile) yield* word(source, parts, mode);
  else yield* spreadsheet(source, parts);
}
