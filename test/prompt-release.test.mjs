import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deploy, promptOnly, target } from '../scripts/deploy-maritime.mjs';
import { agentId, syncKeiki } from '../scripts/sync-keiki.mjs';

const eventName = 'workflow_run', prompt = 'config/cleo-instructions.md';
test('only a verified instructions edit skips Maritime, never Keiki verification', async t => {
  // Node runs each test file in an isolated process. Use real Git trees, not a
  // mocked list of changed files or the last push as the deployment baseline.
  const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'cleo-prompt-'));
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  process.chdir(dir);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=CI', '-c', 'user.email=ci@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '--object-format=sha1');
  mkdirSync('config');
  function save(files) {
    for (const [file, text] of Object.entries(files)) writeFileSync(file, text);
    git('add', '--', ...Object.keys(files));
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  const backend = save({ [prompt]: 'old', Dockerfile: 'previous' });
  const first = save({ [prompt]: 'first' });
  const commit = save({ [prompt]: 'current' });
  const mixed = save({ [prompt]: 'mixed', Dockerfile: 'changed' });
  const final = save({ [prompt]: 'last' });
  const toolEdit = save({ 'config/cleo-skill-tools.json': '{}' });
  assert.equal(promptOnly(backend, commit, eventName), true);
  for (const [base, next, event] of [
    [backend, commit, 'workflow_dispatch'], [backend, commit, 'push'],
    [backend, backend], [commit, backend], [backend, mixed], [backend, final],
    [final, toolEdit], ['f'.repeat(40), commit], ['--help', commit], [null, commit],
  ]) assert.equal(promptOnly(base, next, event ?? eventName), false);

  let revision = backend, healthy = true, writes = 0, agentStatus = 'active';
  const config = { agent_id: agentId, name: 'Teya', system_prompt: 'old' };
  const fetchImpl = async (url, opts = {}) => {
    const path = new URL(url).pathname;
    if (path === '/health') {
      assert.equal(opts.headers?.Authorization, undefined);
      assert.equal(opts.cache, 'no-store');
      return Response.json({ ok: healthy, service: 'cleo-redlines', revision });
    }
    if (path === '/api/agents/' + target.id) return Response.json({ ...target, status: agentStatus });
    if (path.endsWith('/tools')) return Response.json({ tools: [] });
    assert.ok(path.endsWith('/config'));
    if (opts.method === 'PATCH') {
      writes++;
      config.system_prompt = JSON.parse(opts.body).system_prompt;
    }
    return Response.json(config);
  };
  const args = { apiKey: 'fixture', commit, fetchImpl, eventName, report: () => {} };
  const release = { ...args, archive() { throw Error('full deployment required'); } };
  const result = await deploy(release);
  assert.deepEqual(result, { commit, backend });
  const sync = { ...args, ...result, desired: { prompt: 'current', tools: [] } };
  revision = first; // Valid ancestor, but not the backend verified by the preceding step.
  await assert.rejects(syncKeiki(sync), /revision mismatch/);
  revision = backend;
  await assert.rejects(syncKeiki({ ...sync, commit: final }), /Unverified backend/);
  await assert.rejects(syncKeiki({ ...sync, eventName: 'workflow_dispatch' }), /Unverified backend/);
  assert.equal(writes, 0);
  await syncKeiki(sync);
  assert.equal(writes, 1);
  assert.equal(config.system_prompt, 'current');

  for (const overrides of [{ eventName: 'workflow_dispatch' }, { commit: final }, { eventName: undefined }])
    await assert.rejects(deploy({ ...release, ...overrides }), /full deployment required/);
  healthy = false;
  await assert.rejects(deploy(release), /full deployment required/);
  healthy = true;
  agentStatus = 'deploying';
  await assert.rejects(deploy(release), /in progress/);
});
