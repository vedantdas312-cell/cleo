import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
const container = workflow.match(/  container:\n([\s\S]*?)(?=\n  delivery:)/)?.[1];

test('container validation runs in parallel and gates checked source delivery', () => {
  assert.ok(container, 'container job must exist');
  assert.doesNotMatch(container, /^    needs:/m, 'container job must not wait on quality');
  assert.match(workflow, /  delivery:[\s\S]*?needs: \[quality, container\]/);
});

test('container build loads the exact smoke-test image and caches layers', () => {
  assert.match(container, /docker\/build-push-action@[a-f0-9]{40}/);
  assert.match(container, /load: true/);
  assert.match(container, /^    runs-on: jog$/m);
  assert.match(container, /docker\/setup-buildx-action@[a-f0-9]{40}[^\n]*\n      - /, 'use the default builder for Jog layer caching');
  assert.doesNotMatch(container, /cache-(?:from|to):|--cache-(?:from|to)\b/, 'PR builds must not import or export a separate shared cache');
  assert.match(container, /node scripts\/ci-container-smoke\.mjs cleo-ci:test/);
});

test('revision metadata follows expensive layers without replacing runtime health setup', () => {
  const revision = dockerfile.indexOf('ARG CLEO_BUILD_SHA=development');
  assert.ok(revision > dockerfile.indexOf('COPY src ./src'));
  assert.ok(revision > dockerfile.indexOf('RUN apt-get update'));
  assert.match(dockerfile, /ENV PATH="\/usr\/lib\/postgresql\/15\/bin:\$\{PATH\}"/);
  assert.match(dockerfile, /CMD \["\/app\/scripts\/container-entrypoint\.sh"\]/);
  assert.match(dockerfile, /ENV CLEO_BUILD_SHA=\$\{CLEO_BUILD_SHA\}/);
});
