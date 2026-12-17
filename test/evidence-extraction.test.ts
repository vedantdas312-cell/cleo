import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import { extractEvidence, type EvidenceRow } from '../src/evidence/index.ts';

async function read(name: string, data: Buffer | string) {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 7));
      controller.enqueue(bytes.subarray(7));
      controller.close();
    },
  });
  const result: EvidenceRow[] = [];
  for await (const item of extractEvidence(stream, name, { env: {} })) result.push(item);
  assert.ok(result.length);
  assert.equal(new Set(result.map(item => JSON.stringify([item.path, item.page]))).size, result.length);
  return result;
}

async function zip(files: Record<string, Buffer | string>, compression: 'STORE' | 'DEFLATE' = 'DEFLATE') {
  const data = new JSZip();
  for (const [name, content] of Object.entries(files)) data.file(name, content, { createFolders: false });
  return data.generateAsync({ type: 'nodebuffer', compression });
}

test('streamed UTF-8, table spacing and complete digest survive multiple section boundaries', async () => {
  const table = 'x'.repeat(31999) + '🪐\t123\n' + 'a,b,c\n'.repeat(22000) + 'final\trow\n';
  const rows = await read('schedule.tsv', table);
  assert.ok(rows.length > 4);
  assert.equal(rows.map(r => r.text).join(''), table);
  const digest = createHash('sha256').update(table).digest('hex');
  rows.forEach((r, i) => {
    assert.equal(r.sha256, digest);
    assert.equal(r.page, i + 1);
    assert.equal(r.kind, 'table');
    assert.equal(r.blocked, undefined);
  });
});

test('rejects mismatches, missing content, unsupported formats and late invalid UTF-8 without losing prior sections', async () => {
  for (const name of ['bad.pdf', 'bad.zip', 'bad.docx', 'bad.png', 'bad.exe', '../out.txt']) {
    assert.ok((await read(name, 'not a document'))[0].blocked);
  }
  assert.ok((await read('empty.txt', ''))[0].blocked);
  const rows = await read('late.txt', Buffer.concat([Buffer.alloc(64000, 65), Buffer.from([255])]));
  assert.equal(rows[0].text.length, 32000);
  assert.match(rows.at(-1)!.blocked!, /UTF-8/);
});

test('stream failures are explicit and cannot disclose raw failure details', async () => {
  const broken = new ReadableStream<Uint8Array>({ pull(c) { c.error(new Error('private fragment')); } });
  const rows = [];
  for await (const item of extractEvidence(broken, 'input.txt')) rows.push(item);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].blocked);
  assert.doesNotMatch(JSON.stringify(rows), /private fragment/);
});

test('nested archives preserve member identity, checksums and unsupported siblings', async () => {
  const inner = await zip({ 'item.txt': 'inner' });
  const rows = await read('set.zip', await zip({ 'folder/item.txt': 'one', 'nested.zip': inner, 'item.exe': 'x' }));
  assert.deepEqual(rows.map(r => r.path), ['set.zip!/folder/item.txt', 'set.zip!/nested.zip!/item.txt', 'set.zip!/item.exe']);
  assert.equal(rows[1].text, 'inner');
  assert.equal(rows[1].sha256, createHash('sha256').update('inner').digest('hex'));
  assert.ok(rows[2].blocked);
});

test('blocks unsafe names before normalization, duplicate members, deep nesting, bombs, links and encryption', async () => {
  for (const name of ['../x.txt', '/x.txt', 'C:\\item.txt', 'x/../../a.txt', 'a.zip!/name.txt']) {
    const rows = await read('set.zip', await zip({ [name]: 'unsafe' }));
    assert.match(rows[0].blocked!, /path/i);
    assert.equal(rows[0].text, '');
  }
  assert.match((await read('d.zip', await zip({ 'A.txt': 'a', 'a.txt': 'b' })))[0].blocked!, /duplicate/i);
  let nested = await zip({ 'x.txt': 'deep' });
  for (let i = 0; i < 3; i++) nested = await zip({ 'more.zip': nested });
  assert.match((await read('set.zip', nested))[0].blocked!, /nesting/i);
  const excessive = await zip({ 'x.txt': Buffer.alloc(1100000, 65) });
  assert.match((await read('set.zip', excessive))[0].blocked!, /expansion/i);
  const linked = await zip({ 'x.txt': 'target' });
  const record = linked.indexOf(Buffer.from('504b0102', 'hex'));
  linked.writeUInt32LE(0xa0000000, record + 38);
  assert.match((await read('set.zip', linked))[0].blocked!, /links/i);
  linked.writeUInt16LE(1, record + 8);
  assert.match((await read('set.zip', linked))[0].blocked!, /encrypted/i);
});

test('bad CRC blocks only the damaged entry and does not suppress later evidence', async () => {
  const bytes = await zip({ 'bad.txt': 'damage', 'good.txt': 'safe' }, 'STORE');
  bytes[bytes.indexOf('damage')] ^= 1;
  const rows = await read('archive.zip', bytes);
  assert.match(rows[0].blocked!, /integrity/i);
  assert.equal(rows[1].text, 'safe');
});

test('ZIP streaming descriptors, conflicting headers and excessive entry counts are handled explicitly', async () => {
  const zipStream = new JSZip();
  zipStream.file('text.txt', 'streamed member');
  const body = await zipStream.generateAsync({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE' });
  assert.equal((await read('stream.zip', body))[0].text, 'streamed member');
  body[30] ^= 1;
  assert.match((await read('bad.zip', body))[0].blocked!, /mismatch/i);
  const names = Object.fromEntries(Array.from({ length: 513 }, (_, i) => [i + '.txt', 'x']));
  assert.match((await read('many.zip', await zip(names, 'STORE')))[0].blocked!, /entry limit/i);
});

test('spreadsheet includes shared strings, hidden sheets, formulas, raw values, and unresolved relationships', async () => {
  const book = await zip({
    'xl/workbook.xml': '<workbook xmlns:r="urn:rels"><sheets><sheet name="Costs" state="hidden" r:id="r1"/><sheet name="Missing" r:id="r2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><r><t>Gross</t></r><r><t> cost</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row hidden="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>2*3</f><v>6</v></c></row></sheetData></worksheet>',
  });
  const rows = await read('costs.xlsx', book);
  assert.match(rows[0].text, /Costs.*hidden/);
  assert.match(rows[0].text, /A1.*Gross cost/);
  assert.match(rows[0].text, /B1.*"6".*=2\*3/);
  assert.match(rows[1].blocked!, /worksheet/i);
});

test('Word comments and tracked changes are indexed even if pagination is unavailable', async () => {
  const word = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const parts = {
    '[Content_Types].xml': '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml': '<w:document ' + word + '><w:body><w:p><w:del w:author="Alice"><w:r><w:delText>old</w:delText></w:r></w:del><w:ins><w:r><w:t>new</w:t></w:r></w:ins></w:p></w:body></w:document>',
    'word/comments.xml': '<w:comments ' + word + '><w:comment w:id="1"><w:p><w:r><w:t>Check cost</w:t></w:r></w:p></w:comment></w:comments>',
  };
  const rows = await read('draft.docx', await zip(parts));
  const annotations = rows.filter(r => r.kind === 'docx-changes').map(r => r.text).join('');
  assert.match(annotations, /Alice.*old/);
  assert.match(annotations, /new/);
  assert.match(annotations, /Check cost/);
  assert.ok(rows.some(r => r.path === 'draft.docx' && (r.blocked || r.text)));
  const unsafe = await read('bad.docx', await zip({ ...parts, 'word/document.xml': '<!DOCTYPE document><document/>' }));
  assert.match(unsafe[0].blocked!, /unsafe/i);
});

function documentBytes(write: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'LETTER' });
  return new Promise((resolve, reject) => {
    const buffers: Buffer[] = [];
    doc.on('data', data => buffers.push(data));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(buffers)));
    write(doc);
    doc.end();
  });
}

const hasPoppler = ['pdfinfo', 'pdfimages', 'pdftotext', 'pdftoppm'].every(command => !spawnSync(command, ['-v']).error);
test('digital and blank PDF pages stay accountable in their original order', { skip: !hasPoppler }, async () => {
  const bytes = await documentBytes(doc => { doc.text('First page').addPage().addPage().text('Third page'); });
  const rows = await read('sample.pdf', bytes);
  assert.deepEqual(rows.map(r => r.page), [1, 2, 3]);
  assert.match(rows[0].text, /First page/);
  assert.ok(rows[1].blocked);
  assert.match(rows[2].text, /Third page/);
});

test('real OCR of synthetic scanned page, mixed footer and image retains separate visual blocker',
  { skip: !hasPoppler || !!spawnSync('tesseract', ['--version']).error }, async () => {
    const digital = await documentBytes(doc => { doc.fontSize(36).text('SAMPLE PAYMENT TERMS', 50, 180); });
    const png = spawnSync('pdftoppm', ['-singlefile', '-png', '-scale-to', '1600', '-'], { input: digital }).stdout;
    const scanned = await documentBytes(doc => {
      doc.image(png, 0, 0, { width: 612 });
      doc.addPage().image(png, 0, 0, { width: 612 }).text('Digital footer', 50, 680);
    });
    const pages = await read('scan.pdf', scanned);
    assert.match(pages[0].text, /PAYMENT/i);
    assert.match(pages[1].text, /Digital footer/);
    assert.match(pages[1].text, /PAYMENT/i);
    const picture = await read('scan.png', png);
    assert.match(picture[0].text, /PAYMENT/i);
    assert.ok(picture.some(r => r.kind === 'image-visual' && r.blocked));
  });

test('unreadable video reports both coverage gaps and local audio requires an explicitly provisioned model', async () => {
  const rows = await read('invalid.mp4', 'not video');
  assert.ok(rows.some(r => r.kind === 'video-visual' && r.blocked));
  assert.ok(rows.some(r => r.kind === 'audio-transcript' && r.blocked));
  const wav = Buffer.alloc(8044);
  wav.write('RIFF'); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40);
  wav.fill(128, 44);
  const audio = await read('sample.wav', wav);
  assert.ok(audio[0].blocked);
  if (!spawnSync('ffprobe', ['-version']).error) assert.match(audio[0].blocked!, /local Whisper/);
});

test('silent synthetic video gets timestamped frame attempts and a separate incomplete-visuals row',
  { skip: ['ffmpeg', 'ffprobe'].some(tool => !!spawnSync(tool, ['-version']).error) }, async () => {
    const video = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'color=white:size=160x90:rate=1:duration=1', '-an', '-c:v', 'mpeg4', '-threads', '1',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
    assert.equal(video.status, 0);
    const rows = await read('silent.mp4', video.stdout);
    assert.ok(rows.some(r => r.kind === 'video-frame-ocr' && r.text.includes('00:00:00.000')));
    assert.ok(rows.some(r => r.kind === 'video-visual' && r.blocked));
    assert.ok(rows.some(r => r.kind === 'audio-transcript' && r.blocked));
  });

test('walkthrough uses actual extracted PDF passages and drops a citation absent from the source', {skip:!hasPoppler},async()=>{
  const {planLesson}=await import('../src/review/scene.ts');
  const {renderLesson}=await import('../src/review/scene-view.ts');
  const rows=await read('Comparison.pdf',await documentBytes(doc=>{
    doc.text('Payment is $12,345 after approval.').addPage().text('Payment is $16,789 after approval.');
  }));
  const pages=rows.map(row=>({id:String(row.page),path:row.path,kind:row.kind,page:row.page,content:row.text,digest:row.sha256!}));
  const finding={verified:true,priority:'high' as const,title:'Compare the amounts',action:'Check the signed copy.',
    consequence:'The figures differ.',counterpoint:'Both are subject to approval.',
    sources:pages.map(p=>({pageId:p.id,quote:p.content.trim()}))};
  const lesson=planLesson(finding,pages)!;
  assert.ok(lesson);
  assert.deepEqual(lesson.scenes.find(s=>s.kind==='bars')?.values,[12345,16789]);
  assert.match(renderLesson(lesson),/Comparison.pdf · p. 2/);
  finding.sources[1].quote='Payment is $50,000.';
  assert.equal(planLesson(finding,pages),undefined);
});
