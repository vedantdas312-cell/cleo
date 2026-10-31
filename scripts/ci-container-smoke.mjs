import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2];
assert.ok(image, 'Pass the locally built test image name.');
const name = `cleo-ci-${randomBytes(6).toString('hex')}`;
// Ephemeral test credentials only. No real account, provider or production DB.
const environment = {
  ...process.env,
  KEIKI_WEBHOOK_KEY: randomBytes(32).toString('hex'),
  DOWNLOAD_SIGNING_SECRET: randomBytes(32).toString('hex'),
  ALLOWED_IMESSAGE_SENDERS: '+15555550100',
  KEIKI_ATTACHMENT_ORIGINS: 'https://attachments.invalid',
  PUBLIC_URL: 'https://cleo-ci.invalid',
  PORT: '18789',
};
const keys = ['KEIKI_WEBHOOK_KEY', 'DOWNLOAD_SIGNING_SECRET', 'ALLOWED_IMESSAGE_SENDERS', 'KEIKI_ATTACHMENT_ORIGINS', 'PUBLIC_URL', 'PORT'];
const docker = (...args) => execFileSync('docker', args, { env: environment, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
let base;
async function request(path, options) {
  return fetch(`${base}${path}`, { ...options, signal: AbortSignal.timeout(5000), redirect: 'error' });
}
async function ready() {
  for (let attempt = 0; attempt < 60; attempt++) {
    assert.equal(docker('inspect', '--format', '{{.State.Running}}', name).trim(), 'true', 'The test container exited during startup.');
    try {
      const response = await request('/health');
      if (response.ok) {
        assert.deepEqual(await response.json(), { ok: true, service: 'cleo-redlines', revision: process.argv[3] ?? 'development' });
        return;
      }
    } catch { /* Wait for PostgreSQL initialization and migrations. */ }
    await delay(1000);
  }
  throw new Error('The local test container did not become healthy.');
}
const body = JSON.stringify({
  context: { phone: environment.ALLOWED_IMESSAGE_SENDERS, channel: 'imessage' },
  input: { draft: { title: 'CI synthetic draft', blocks: [{ kind: 'paragraph', text: 'Synthetic test text; no customer information.' }] } },
});
async function draft() {
  const response = await request('/tools/create_legal_draft', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Orchid-Api-Key': environment.KEIKI_WEBHOOK_KEY },
  });
  assert.equal(response.status, 200, 'Authenticated draft generation must succeed.');
  const result = await response.json();
  assert.equal(result.status, 'generated_draft');
  assert.equal(result.delivery_status, 'not_sent');
  return result;
}
async function download(result) {
  const url = new URL(result.download_url);
  assert.equal(url.origin, environment.PUBLIC_URL, 'Download must remain on the local test service.');
  const response = await request(url.pathname + url.search);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.length > 100);
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), result.output_sha256);
}
try {
  docker('run', '--detach', '--name', name, '--publish', '127.0.0.1::18789', ...keys.flatMap(key => ['--env', key]), image);
  const port = docker('port', name, '18789/tcp').trim();
  assert.match(port, /^127\.0\.0\.1:\d+$/);
  base = `http://${port}`;
  await ready();
  assert.equal((await request('/tools/create_legal_draft', { method: 'POST', body })).status, 401);
  const denied = await request('/tools/create_legal_draft', {
    method: 'POST', body: body.replace('+15555550100', '+15555550101'),
    headers: { 'Content-Type': 'application/json', 'X-Orchid-Api-Key': environment.KEIKI_WEBHOOK_KEY },
  });
  assert.equal(denied.status, 422, 'Other senders must be refused.');
  const first = await draft();
  await download(first);
  docker('restart', '--time', '15', name);
  // Docker may allocate a new ephemeral host port when restarting the container.
  const restartedPort = docker('port', name, '18789/tcp').trim();
  assert.match(restartedPort, /^127\.0\.0\.1:\d+$/);
  base = `http://${restartedPort}`;
  await ready();
  await download(first);
  assert.equal((await draft()).output_sha256, first.output_sha256);
  console.log('Container startup, migrations, access checks, Word checksum and PostgreSQL persistence passed. No message sent.');
} catch (error) {
  try {
    let logs = docker('logs', '--tail', '80', name);
    for (const key of keys) logs = logs.replaceAll(environment[key], '[test value redacted]');
    console.error(logs);
  } catch { /* Preserve the original test failure if logs are unavailable. */ }
  throw error;
} finally {
  // This randomly named container is created solely by this test; no host data is mounted.
  docker('rm', '--force', '--volumes', name);
}
