import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');

test('container validation runs in parallel and gates checked source delivery', () => {
  const container = workflow.match(/  container:\n([\s\S]*?)(?=\n  delivery:)/)?.[1];
  assert.ok(container, 'container job must exist');
  assert.doesNotMatch(container, /^    needs:/m, 'container job must not wait on quality');
  assert.match(workflow, /  delivery:[\s\S]*?needs: \[quality, container\]/);
});

test('container build loads the exact smoke-test image and caches layers', () => {
  assert.match(workflow, /docker\/build-push-action@[a-f0-9]{40}/);
  assert.match(workflow, /load: true/);
  assert.match(workflow, /cache-from: type=gha,scope=cleo-container-v1/);
  assert.match(workflow, /github\.event_name != 'pull_request'/, 'PR builds must not write shared cache');
  assert.match(workflow, /node scripts\/ci-container-smoke\.mjs cleo-ci:test/);
});

test('revision metadata follows expensive layers without replacing runtime health setup', () => {
  const revision = dockerfile.indexOf('ARG CLEO_BUILD_SHA=development');
  assert.ok(revision > dockerfile.indexOf('COPY src ./src'));
  assert.ok(revision > dockerfile.indexOf('RUN apt-get update'));
  assert.match(dockerfile, /ENV PATH="\/usr\/lib\/postgresql\/15\/bin:\$\{PATH\}"/);
  assert.match(dockerfile, /CMD \["\/app\/scripts\/container-entrypoint\.sh"\]/);
  assert.match(dockerfile, /ENV CLEO_BUILD_SHA=\$\{CLEO_BUILD_SHA\}/);
});
