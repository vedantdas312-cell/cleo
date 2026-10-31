import { mkdir, copyFile, writeFile, readFile, cp } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Use Node.js 24 or later to build the local reader.');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const desktop = join(root, 'desktop');
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`${command} failed. Fix the reported build error before launching.`);
}
run('swift', ['build', '--package-path', desktop]);
const result = spawnSync('swift', ['build', '--package-path', desktop, '--show-bin-path'], { encoding: 'utf8' });
if (result.status !== 0) throw new Error('Could not locate the Swift build.');
const bundle = join(root, 'output', 'Cleo.app', 'Contents');
await mkdir(join(bundle, 'MacOS'), { recursive: true });
await mkdir(join(bundle, 'Resources'), { recursive: true });
await copyFile(join(result.stdout.trim(), 'CleoDesktop'), join(bundle, 'MacOS', 'CleoDesktop'));
await copyFile(join(desktop, 'ThirdParty', 'Glide-LICENSE'), join(bundle, 'Resources', 'Glide-LICENSE'));
const reader = join(bundle, 'Resources', 'reader');
for (const relative of ['src/docx.ts', 'src/desktop-source.ts', 'scripts/desktop-source.ts']) {
  await mkdir(dirname(join(reader, relative)), { recursive: true });
  await copyFile(join(root, relative), join(reader, relative));
}
await writeFile(join(reader, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
// Copy only the reader's installed dependency closure, including package licences.
const copied = new Map();
async function copyDependency(name, requireFrom) {
  let directory = dirname(requireFrom.resolve(isBuiltin(name) ? `${name}/` : name));
  let metadata;
  while (directory !== dirname(directory)) {
    try { metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')); } catch {}
    if (metadata?.name === name) break;
    directory = dirname(directory);
  }
  if (metadata?.name !== name) throw new Error(`Cannot locate installed reader dependency ${name}`);
  if (copied.has(name)) {
    if (copied.get(name) !== metadata.version) throw new Error(`Conflicting reader dependency ${name}`);
    return;
  }
  copied.set(name, metadata.version);
  await cp(directory, join(reader, 'node_modules', name), { recursive: true, dereference: true });
  for (const dependency of Object.keys(metadata.dependencies ?? {})) {
    await copyDependency(dependency, createRequire(join(directory, 'package.json')));
  }
}
for (const name of ['jszip', 'diff', '@xmldom/xmldom']) await copyDependency(name, createRequire(import.meta.url));
await writeFile(join(bundle, 'Info.plist'), JSON.stringify({
  CFBundleIdentifier: 'dev.vdfrz.cleo.source-preview',
  CFBundleName: 'Cleo', CFBundleDisplayName: 'Cleo', CFBundleExecutable: 'CleoDesktop',
  CFBundlePackageType: 'APPL', CFBundleVersion: '1', CFBundleShortVersionString: '0.1.0',
  LSMinimumSystemVersion: '13.0', LSUIElement: true, NSHighResolutionCapable: true,
  CleoNodeExecutable: process.execPath
}));
run('/usr/bin/plutil', ['-convert', 'xml1', join(bundle, 'Info.plist')]);
run('/usr/bin/codesign', ['--force', '--sign', '-', join(root, 'output', 'Cleo.app')]);
console.log('Built output/Cleo.app with its read-only inspector. This development app requires the configured Node runtime to remain in place.');
