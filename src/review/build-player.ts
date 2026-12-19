import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// The production image copies only the resulting script, not the build tools.
export async function buildPlayer(kind: 'ownership'|'board' = 'ownership') {
  const licenses = ['animejs/LICENSE.md', 'd3-shape/LICENSE', 'd3-path/LICENSE'].map(name =>
    readFileSync(new URL('../../node_modules/' + name, import.meta.url), 'utf8'));
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./' + kind + '-player.js', import.meta.url))],
    format: 'iife', platform: 'browser', target: 'es2022', bundle: true, minify: true,
    write: false, banner: { js: '/*!\n' + (kind === 'board' ?
      readFileSync(new URL('./teachy.LICENSE', import.meta.url), 'utf8') : licenses.join('\n')) + '\n*/' },
  });
  const script = outputFiles[0].text.replace(/\r\n?/g, '\n');
  if (/<\/script/i.test(script)) throw Error('Unsafe player bundle.');
  return script;
}
