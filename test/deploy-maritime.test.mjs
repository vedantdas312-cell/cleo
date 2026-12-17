import test from 'node:test';
import assert from 'node:assert/strict';
import { deploy, target } from '../scripts/deploy-maritime.mjs';

const commit = 'a'.repeat(40), id = '11111111-2222-3333-4444-555555555555';
function harness({ status = 'success', healthRevision = commit, wrongTarget = false, denyUpload = false, unknownSubmission = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, options });
    if (path === '/health') {
      assert.equal(options.headers?.Authorization, undefined);
      return Response.json({ ok: true, service: 'cleo-redlines', revision: healthRevision });
    }
    assert.equal(options.headers.Authorization, 'Bearer synthetic-ci-key');
    if (path === `/api/agents/${target.id}`) return Response.json({ ...target, id: wrongTarget ? 'other' : target.id, status: 'active' });
    if (path === `/api/deploy/agent/${target.id}`) return Response.json([]);
    if (path === '/api/upload/zip') return denyUpload ? new Response('', { status: 403 }) : Response.json({ s3Key: 'test-only-upload' });
    if (path === '/api/deploy') {
      const body = JSON.parse(options.body);
      assert.deepEqual(body, { agentId: target.id, source: 'zip', uploadS3Key: 'test-only-upload' });
      if (unknownSubmission) throw new Error('Connection lost');
      return Response.json({ id });
    }
    if (path === `/api/deploy/${id}`) return Response.json({ id, agentId: target.id, status });
    throw new Error('Unexpected request');
  };
  return { calls, args: { apiKey: 'synthetic-ci-key', commit, archive: Buffer.from('test ZIP'), fetchImpl, sleep: async () => {}, report: () => {}, attempts: 2 } };
}
test('deploy requires provider success and matching public revision', async () => {
  const h = harness();
  assert.deepEqual(await deploy(h.args), { id, commit });
  const stale = harness({ healthRevision: 'b'.repeat(40) });
  await assert.rejects(deploy(stale.args), /did not confirm revision/);
});
test('preflight is read-only and wrong target stops before uploading', async () => {
  const h = harness(); await deploy({ ...h.args, checkOnly: true });
  assert.ok(h.calls.every(call => !call.options.method));
  const wrong = harness({ wrongTarget: true });
  await assert.rejects(deploy(wrong.args));
  assert.equal(wrong.calls.length, 1);
});
test('provider failure, timeout and upload denial fail closed', async () => {
  for (const options of [{ status: 'failed' }, { status: 'building' }, { denyUpload: true }]) {
    const h = harness(options);
    await assert.rejects(deploy(h.args));
    assert.ok(!h.calls.some(call => call.path === '/health'));
  }
});
test('an uncertain deployment submission is never retried', async () => {
  const h = harness({ unknownSubmission: true });
  await assert.rejects(deploy(h.args), /Connection lost/);
  assert.equal(h.calls.filter(call => call.path === '/api/deploy').length, 1);
});
test('deployment ZIP includes only tracked app inputs and the requested revision', async () => {
  const { sourceArchive } = await import('../scripts/deploy-maritime.mjs');
  const { execFileSync } = await import('node:child_process');
  const { default: JSZip } = await import('jszip');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const zip = await JSZip.loadAsync(await sourceArchive(head));
  for (const name of Object.keys(zip.files)) {
    assert.match(name, /^(Dockerfile|package(?:-lock)?\.json|src\/|skills\/|web\/|scripts\/(?:$|start\.ts|meeting-latency\.ts|container-entrypoint\.sh|container-run\.sh))/);
    assert.ok(!name.includes('.env') && !name.startsWith('.local/'));
  }
  assert.ok((await zip.file('Dockerfile').async('string')).endsWith(`ENV CLEO_BUILD_SHA=${head}\n`));
  if(zip.file('src/meeting-latency.ts'))assert.ok(zip.file('scripts/meeting-latency.ts'));
  assert.ok(zip.file('web/index.html'));
  const webManifest = JSON.parse(await zip.file('web/package.json').async('string'));
  assert.equal(webManifest.name, '@teya/web');
  assert.ok(!zip.folder(/^desktop\//).length);
  assert.ok(zip.file('src/speech/realtime.ts'));
  assert.ok(zip.file('web/vite.config.ts'));
  await assert.rejects(sourceArchive('main'));
});
