import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, stat } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { metadata } from '../src/intake/uploads.ts';
import { extractEvidence } from '../src/evidence/index.ts';
import { createDraftDocx } from '../src/draft-docx.ts';
import { localScan } from '../src/intake/local-scan.ts';
import { chunkSize, formats, Rejected, scan, type Upload } from '../src/intake/storage.ts';

function fixture(bytes: Buffer, ext: keyof typeof formats): Upload {
  return { id: 'opaque', name: 'client-confidential.' + ext, size: bytes.length, mime: formats[ext] };
}

function version(ageDays = 1) {
  const date = new Date(Date.now() - ageDays * 86400_000);
  const [day, number, month, year, time] = date.toUTCString().split(' ');
  return 'ClamAV 1.4.3/12345/' + [day.slice(0,3),month,number,time,year].join(' ') + '\n';
}

const clean = (dir: string) => join(dir, 'payload') + ': OK\nKnown viruses: 1000000\nScanned files: 1\nInfected files: 0\n';

test('local inspection reads exact bounded blocks and removes the private spool', async () => {
  const data = Buffer.alloc(chunkSize + 17, 0x41);
  const offsets: number[] = [];
  let folder = '';
  const digest = await localScan(fixture(data, 'txt'), async offset => {
    offsets.push(offset);
    return data.subarray(offset, offset + chunkSize);
  }, async (tool, args, dir) => {
    assert.ok(!args.join(' ').includes('client-confidential'));
    folder = dir;
    if (args.includes('--version')) return version();
    assert.equal((await stat(join(dir, 'payload'))).mode & 0o077, 0);
    if (tool === 'file') return 'text/plain';
    assert.ok(args.includes('--alert-exceeds-max=yes') && args.includes('--alert-encrypted=yes'));
    return clean(dir);
  });
  assert.equal(digest,createHash('sha256').update(data).digest('hex'));
  assert.deepEqual(offsets,[0,chunkSize]);
  await assert.rejects(access(folder), { code: 'ENOENT' });
});

test('missing or stale definitions, incomplete input, skipped scans and scanner errors never accept', async () => {
  const data = Buffer.from('fake');
  const file = fixture(data,'txt');
  for (const header of ['ClamAV 1.4.3',version(8),version(-2)]) {
    let read = false;
    await assert.rejects(localScan(file,async () => { read=true; return data; },async () => header), /unavailable/);
    assert.equal(read,false);
  }
  await assert.rejects(localScan(file,async () => Buffer.from('x'),async () => version()),/unavailable/);
  for (const mode of ['unavailable','skipped','detected','zero','warning']) {
    let folder = '';
    await assert.rejects(localScan(file,async () => data,async (tool,args,dir) => {
      folder = dir;
      if (args.includes('--version')) return version();
      if (mode==='unavailable') throw Error('private contents');
      if (mode==='detected') throw new Rejected();
      if (mode==='skipped') return clean(dir).replace('OK','Skipped');
      if (mode==='zero') return clean(dir).replace('files: 1','files: 0');
      return clean(dir)+' WARNING';
    }), (e: unknown)=>mode==='detected'?e instanceof Rejected:e instanceof Error && e.message==='File inspection unavailable.');
    await assert.rejects(access(folder),{code:'ENOENT'});
  }
  await assert.rejects(scan({INTAKE_SCAN_MODE:'misspelled'},file,async()=>data),/unavailable/);
});

test('type checks reject encrypted PDFs, disguised files, missing Office parts and unsupported nested content', async () => {
  const data = Buffer.from('synthetic');
  const inspect = (data:Buffer, ext:keyof typeof formats, mime:string, info='') =>
    localScan(fixture(data,ext),async () => data,async (tool,args,dir) => {
      if(args.includes('--version'))return version();
      if(tool==='file')return mime;
      if(tool==='pdfinfo')return info;
      return clean(dir);
    });
  await assert.rejects(inspect(data,'pdf','application/pdf','Pages: 12\nEncrypted: yes'),Rejected);
  await assert.rejects(inspect(data,'jpg','image/png'),Rejected);
  const doc = new JSZip();
  doc.file('word/document.xml','<document/>');
  await assert.rejects(inspect(await doc.generateAsync({type:'nodebuffer'}),'docx','application/zip'),Rejected);
  doc.file('_rels/.rels','<Relationships/>');
  doc.file('[Content_Types].xml','<Types><Override ContentType="'+formats.docx+'.main+xml"/></Types>');
  const bytes = await doc.generateAsync({type:'nodebuffer'});
  assert.equal(await inspect(bytes,'docx','application/zip'),createHash('sha256').update(bytes).digest('hex'));
  const zip = new JSZip().file('x.exe',data);
  await assert.rejects(inspect(await zip.generateAsync({type:'nodebuffer'}),'zip','application/zip'),Rejected);
});

test('intake and extraction agree on scanned UTF-8 evidence, DOCX and ZIP members', async () => {
  const cases: [string, string, string][] = [
    ['note.TXT','text/plain','Terms'], ['note.MD','text/plain','# Terms'], ['note.markdown','text/markdown','# Terms'],
    ['note.html','text/html','<p>Terms</p>'], ['note.HTM','text/plain','<p>Terms</p>'],
    ['note.json','application/json','{"Terms":1}'], ['note.jsonl','application/json','{"Terms":1}\n{"Terms":2}'],
    ['note.csv','text/plain','Terms,5'], ['note.tsv','text/plain','Terms\t5'], ['note.log','text/plain','Terms'],
    ['note.srt','text/plain','1\nTerms'], ['note.vtt','text/vtt','WEBVTT\nTerms'],
  ];
  const inspect = async (name:string, bytes:Buffer, types:string[]) => {
    const receipt = {id:'synthetic',...metadata(name,bytes.length)};
    const digest = await localScan(receipt,async offset=>bytes.subarray(offset,offset+chunkSize),async (tool,args,dir)=>{
      if(args.includes('--version'))return version();
      if(tool==='file')return types.shift()!;
      return clean(dir);
    });
    assert.equal(digest,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(types.length,0);
    const rows=[];
    for await(const row of extractEvidence(new Response(new Uint8Array(bytes)).body!,name,{env:{CLEO_WORD_RENDERER:'text'}}))rows.push(row);
    return rows;
  };
  const zip = new JSZip();
  for (const [name,mime,content] of cases) {
    zip.file(name,content);
    const rows = await inspect(name,Buffer.from(content),[mime]);
    assert.match(rows[0].text,/Terms/);
    assert.ok(!rows[0].blocked);
  }
  const {bytes}=await createDraftDocx({title:'Terms',blocks:[{kind:'paragraph',text:'Terms apply.'}]});
  zip.file('Terms.docx',bytes);
  const results=await inspect('files.zip',await zip.generateAsync({type:'nodebuffer'}),['application/zip',...cases.map(c=>c[1]),'application/zip']);
  assert.ok(results.some(r=>r.path==='files.zip!/Terms.docx' && r.text.includes('Terms apply.') && !r.blocked));
  assert.ok(results.some(r=>r.path==='files.zip!/note.html' && r.text.includes('Terms')));
  await assert.rejects(inspect('bad.md',Buffer.from('Terms'),['application/pdf']),Rejected);
  await assert.rejects(inspect('bad.html',Buffer.from('safe\0binary'),['text/html']),Rejected);
  await assert.rejects(inspect('bad.md',Buffer.from([65,255]),['text/plain']),Rejected);
});
