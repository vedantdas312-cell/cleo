import { mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Use Node.js 24 or later to build Cleo.');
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
for (const notice of ['Glide-LICENSE', 'Clicky-LICENSE']) {
  await copyFile(join(desktop, 'ThirdParty', notice), join(bundle, 'Resources', notice));
}
// Retire the generated Word inspector bundle when rebuilding an existing app.
await rm(join(bundle, 'Resources', 'reader'), { recursive: true, force: true });
await writeFile(join(bundle, 'Info.plist'), JSON.stringify({
  CFBundleIdentifier: 'dev.vdfrz.cleo.source-preview',
  CFBundleName: 'Cleo', CFBundleDisplayName: 'Cleo', CFBundleExecutable: 'CleoDesktop',
  CFBundlePackageType: 'APPL', CFBundleVersion: '2', CFBundleShortVersionString: '0.2.0',
  LSMinimumSystemVersion: '13.0', LSUIElement: true, NSHighResolutionCapable: true
}));
run('/usr/bin/plutil', ['-convert', 'xml1', join(bundle, 'Info.plist')]);
const signingIdentity = process.env.CLEO_CODESIGN_IDENTITY || '-';
run('/usr/bin/codesign', ['--force', '--sign', signingIdentity, join(root, 'output', 'Cleo.app')]);
if (signingIdentity === '-') console.log('Development signing: macOS may require screen access to be re-enabled after each changed build. Set CLEO_CODESIGN_IDENTITY to an installed Apple Development identity for stable permissions.');
console.log('Built output/Cleo.app: native hover companion, local screen text and notepad.');
