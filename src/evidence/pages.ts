import { fileURLToPath } from 'node:url';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Blocked, check, command, MiB, reason, row, type Row, type Source } from './core.ts';

export async function ocr(dir: string, file: string) {
  const { stdout } = await command(dir, 'tesseract', [file, 'stdout', '-l', 'eng', 'tsv'], 60, 4 * MiB);
  let text = '', lastLine = '', words = 0, poor = 0, right = 0;
  for (const line of stdout.split('\n')) {
    const cols = line.split('\t');
    if (cols[0] !== '5') continue;
    const id = cols.slice(1, 5).join('.');
    const word = cols.slice(11).join('\t');
    if (!word.trim()) continue;
    words++;
    if (!(Number(cols[10]) >= 60)) poor++;
    const left = Number(cols[6]), height = Number(cols[9]);
    // Wide horizontal gaps are useful evidence of table column boundaries.
    const separator = left - right > height * 1.5 ? '\t' : ' ';
    text += (lastLine === id ? separator : lastLine ? '\n' : '') + word;
    right = left + Number(cols[8]);
    lastLine = id;
  }
  return { text, blocked: !words ? 'OCR found no readable text. Inspect the original visually.'
    : poor * 10 >= words || /[\u0000\ufffd]/.test(text) ? 'Low-confidence OCR. Verify the page visually.' : undefined };
}

export async function* pdf(source: Source, file = source.file, kind = 'pdf'): AsyncGenerator<Row> {
  const { dir } = source;
  const info = await command(dir, 'pdfinfo', [file]);
  check(!/^Encrypted:\s+yes/m.test(info.stdout), 'Encrypted PDF requires an unlocked copy.');
  const counts = Array.from(info.stdout.matchAll(/^Pages:\s+(\d+)\s*$/gm));
  check(counts.length === 1, 'Missing or ambiguous PDF page count.');
  const count = Number(counts[0][1]);
  check(count > 0 && count <= 5000, 'Invalid PDF or PDF exceeds the 5,000-page limit.');
  // A page may contain a digital footer over a scanned contract. Check for image
  // layers before deciding to use the text layer alone.
  const scans = new Set<number>();
  let inventoryFailed = false;
  try {
    const list = await command(dir, 'pdfimages', ['-list', file], 60, 4 * MiB);
    inventoryFailed = list.warnings;
    for (const line of list.stdout.split('\n')) {
      const match = /^\s*(\d+)\s+\d+\s+image\s+/.exec(line);
      if (match) scans.add(Number(match[1]));
    }
  } catch { inventoryFailed = true; }

  for (let page = 1; page <= count; page++) {
    const range = ['-f', String(page), '-l', String(page)];
    let text = '', mode = kind, blocked: string | undefined;
    try {
      const digital = await command(dir, 'pdftotext', [...range, '-layout', '-nopgbrk', '-enc', 'UTF-8', file, '-']);
      if (digital.warnings || info.warnings || /[\u0000\ufffd]/.test(digital.stdout)) {
        blocked = 'PDF parser reported uncertain content. Verify this page visually.';
      }
      text = digital.stdout.replace(/\u0000/g, '\ufffd');
    } catch (error) { blocked = reason(error); }
    if (!text.trim() || scans.has(page) || inventoryFailed || blocked) {
      mode += text.trim() ? '-mixed' : '-ocr';
      const root = join(dir, 'raster');
      try {
        const rendered = await command(dir, 'pdftoppm', [...range, '-scale-to', '2600', '-singlefile', '-gray', file, root]);
        const result = await ocr(dir, root + '.pgm');
        text = text.trim() ? text + '\n[OCR of rendered page]\n' + result.text : result.text;
        if (rendered.warnings) blocked = 'PDF rendering warnings. Inspect this page visually.';
        blocked ??= result.blocked;
        if (inventoryFailed) blocked ??= 'Could not verify embedded PDF images.';
      } catch (error) { blocked = reason(error); }
      finally { await rm(root + '.pgm', { force: true }); }
    }
    yield row(source, page, mode, text, blocked);
  }
}

export async function* image(source: Source): AsyncGenerator<Row> {
  try {
    const result = await ocr(source.dir, source.file);
    yield row(source, 1, 'image-ocr', result.text, result.blocked);
  } catch (error) { yield row(source, 1, 'image-ocr', '', reason(error)); }
  yield row(source, 2, 'image-visual', '', 'Image OCR does not establish visual coverage. Inspect the original image, including any additional frames.');
}

async function nativeWord(source: Source) {
  // A distinct profile is not a security boundary. Do not retry unsandboxed when
  // the host disallows unprivileged user namespaces or lacks bubblewrap.
  if (process.platform !== 'linux') throw new Blocked('Isolated Word pagination requires the Linux evidence worker.');
  const workspace = join(source.dir, 'office');
  await mkdir(workspace, { mode: 0o700 });
  const args = ['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib64', '/lib64', '--ro-bind', '/etc/fonts', '/etc/fonts',
    // Debian packages can symlink the application configuration outside /usr.
    '--ro-bind-try', '/etc/libreoffice', '/etc/libreoffice',
    '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--dev', '/dev', '--proc', '/proc',
    '--bind', workspace, '/work', '--ro-bind', source.file, '/input.docx', '--chdir', '/work', '--setenv', 'HOME', '/work',
    '--setenv', 'TMPDIR', '/work', '--dir', '/tmp', '/usr/bin/libreoffice',
    '-env:UserInstallation=file:///work/profile', '--headless', '--norestore', '--nodefault',
    '--nolockcheck', '--nofirststartwizard', '--convert-to', 'pdf:writer_pdf_Export', '--outdir', '/work', '/input.docx'];
  await command(source.dir, 'bwrap', args, 100);
  const result = join(workspace, 'input.pdf');
  check((await lstat(result).catch(() => undefined))?.isFile(), 'Word conversion did not produce a regular file.');
  return result;
}

// Loading the WASM engine has a substantial transient memory cost. Never run
// multiple copies at once in this worker, including across simultaneous ZIPs.
let renderQueue = Promise.resolve();
async function portableWord(source: Source, staticDocument: boolean) {
  check(staticDocument, 'Only static Word documents support portable rendering.');
  const previous = renderQueue;
  let release!: () => void;
  renderQueue = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    check((await lstat(source.file)).size <= 32 * MiB, 'Word file exceeds portable rendering limit.');
    if (process.platform === 'linux')
      check(process.availableMemory() >= 1792 * MiB, 'Insufficient free memory for portable Word rendering.');
    const workspace = join(await realpath(source.dir), 'portable');
    await mkdir(workspace, { mode: 0o700 });
    const output = join(workspace, 'render.pdf');
    const worker = fileURLToPath(new URL('./word-render.mjs', import.meta.url));
    const engine = fileURLToPath(new URL('../', import.meta.resolve('@matbee/libreoffice-converter')));
    const schema = fileURLToPath(new URL('./', import.meta.resolve('zod')));
    const args = ['--permission', '--allow-worker', '--max-old-space-size=256', '--disable-wasm-trap-handler',
      ...[worker, engine, schema, workspace, source.file].map(path => '--allow-fs-read=' + path),
      '--allow-fs-write=' + output, worker, source.file, output];
    await command(workspace, process.execPath, args, 60);
    check((await lstat(output)).isFile(), 'No portable Word rendering.');
    return output;
  } finally { release(); }
}

export async function* wordPages(source: Source, mode: string | undefined, staticDocument: boolean): AsyncGenerator<Row> {
  if (mode === 'text') return;
  let file: string;
  if (process.platform === 'linux' && mode !== 'wasm') {
    try { file = await nativeWord(source); }
    catch (error) {
      console.warn('Using portable Word renderer.', reason(error));
      file = await portableWord(source, staticDocument);
    }
  } else file = await portableWord(source, staticDocument);
  // These are physical pages in this PDF layout. A desktop copy of Word can
  // reflow the source differently, especially when substituting fonts.
  yield* pdf({ ...source, path: source.path + ' (Teya PDF layout)' }, file, 'docx');
}
