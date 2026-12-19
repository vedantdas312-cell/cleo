import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export const target = Object.freeze({
  id: 'b259077e-1eff-426b-8f36-2289b6f445e2', name: 'cleo-imessage',
  projectId: '33a374ae-7b4d-4d3c-b5bc-11f69ec992e7',
  origin: 'https://b259077e-1eff-426b-8f36-2289b6f445e2.mtm.sh',
});
const apiOrigin = 'https://api.maritime.sh';

// Compare the entire tree to the revision actually serving traffic, not HEAD^.
// Only an ordinary edit of the existing text prompt is exempt. In particular,
// schemas, code tools, build inputs, unknown histories and rollbacks are not.
export function promptOnly(backend, commit, eventName, cwd = process.cwd()) {
  const sha = /^[a-f0-9]{40}$/;
  if (eventName !== 'workflow_run' || typeof backend !== 'string' || !sha.test(backend) ||
      typeof commit !== 'string' || !sha.test(commit) || backend === commit) return false;
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('merge-base', '--is-ancestor', backend, commit);
    const diff = git('diff-tree', '-r', '--no-renames', '--no-abbrev', '--raw', '-z', backend, commit, '--');
    return /^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M\0config\/cleo-instructions\.md\0$/.test(diff);
  } catch { return false; }
}

export async function sourceArchive(commit) {
  assert.match(commit ?? '', /^[a-f0-9]{40}$/);
  const directory = await mkdtemp(join(tmpdir(), 'cleo-deploy-'));
  try {
    const source = join(directory, 'source.zip'), output = join(directory, 'deploy.zip');
    // Keep rollbacks to revisions before the diagnostic CLI valid.
    const diagnosticScripts = execFileSync('git', ['ls-tree', '--name-only', commit, 'scripts/meeting-latency.ts'], { encoding: 'utf8' }).trim() ? ['scripts/meeting-latency.ts'] : [];
    execFileSync('git', ['archive', '--format=zip', `--output=${source}`, commit, 'Dockerfile', 'package.json', 'package-lock.json', 'src', 'skills', 'web', 'scripts/start.ts', ...diagnosticScripts, 'scripts/container-entrypoint.sh', 'scripts/container-run.sh']);
    // Maritime has no build-arg option. Stamp this exact source revision into the
    // ZIP's Dockerfile; no working-tree files, credentials or build caches enter it.
    execFileSync('python3', ['-c', `import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as output:
 for entry in source.infolist():
  data=source.read(entry.filename)
  if entry.filename=='Dockerfile': data+=b'\\nENV CLEO_BUILD_SHA='+sys.argv[3].encode()+b'\\n'
  output.writestr(entry,data)
`, source, output, commit]);
    return await readFile(output);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function deploy({ apiKey, commit, archive, eventName, checkOnly = false, fetchImpl = fetch, sleep = delay, report = console.log, attempts = 80 }) {
  assert.ok(apiKey, 'Set the GitHub secret MARITIME_DEPLOY_KEY.');
  assert.match(commit ?? '', /^[a-f0-9]{40}$/);
  async function api(path, options = {}) {
    const response = await fetchImpl(`${apiOrigin}${path}`, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { ...options.headers, Authorization: `Bearer ${apiKey}` },
    });
    // Never print response bodies, presigned upload URLs, credentials or build logs.
    if (!response.ok) throw new Error(`Maritime ${options.method ?? 'GET'} ${path} failed (HTTP ${response.status}).`);
    const value = await response.json();
    return value.data ?? value;
  }
  const agent = await api(`/api/agents/${target.id}`);
  assert.equal(agent.id, target.id);
  assert.equal(agent.name, target.name);
  assert.equal(agent.projectId, target.projectId);
  assert.notEqual(agent.status, 'deploying', 'Another deployment is in progress; inspect it before retrying.');
  if (checkOnly) {
    await api(`/api/deploy/agent/${target.id}`);
    report('Deployment credential and existing Cleo target verified. No upload or deployment performed.');
    return;
  }
  if (eventName === 'workflow_run' && agent.status === 'active') {
    let health;
    try {
      const response = await fetchImpl(`${target.origin}/health`, {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) health = await response.json();
    } catch { /* No trustworthy baseline: use the normal checked deployment. */ }
    if (health?.ok === true && health.service === 'cleo-redlines' && promptOnly(health.revision, commit, eventName)) {
      report(`Prompt-only release ${commit}: retained healthy backend ${health.revision}. No upload or deployment.`);
      return { commit, backend: health.revision };
    }
  }
  if (typeof archive === 'function') archive = await archive(commit);
  assert.ok(archive?.length, 'Supply the checked source ZIP.');
  const form = new FormData();
  form.append('file', new Blob([archive], { type: 'application/zip' }), `cleo-${commit}.zip`);
  const upload = await api('/api/upload/zip', { method: 'POST', body: form });
  assert.equal(typeof upload.s3Key, 'string');
  assert.ok(upload.s3Key.length);
  // Do not blindly retry a POST: a lost response can still mean it was accepted.
  const deployment = await api('/api/deploy', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId: target.id, source: 'zip', uploadS3Key: upload.s3Key }),
  });
  assert.match(deployment.id ?? '', /^[a-f0-9-]{36}$/);
  const id = deployment.id;
  report(`Submitted deployment ${id} for commit ${commit}.`);
  let previous;
  let succeeded = false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const state = await api(`/api/deploy/${id}`);
    assert.equal(state.id, id);
    assert.equal(state.agentId, target.id);
    if (state.status !== previous) { report(`Deployment status: ${state.status}`); previous = state.status; }
    if (['failed', 'error', 'cancelled', 'canceled'].includes(state.status)) throw new Error(`Deployment ${id} failed; inspect Maritime before retrying or rolling back.`);
    if (state.status === 'success') { succeeded = true; break; }
    await sleep(10_000);
  }
  assert.ok(succeeded, `Deployment ${id} did not finish in time. Inspect it; do not blindly resubmit.`);
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetchImpl(`${target.origin}/health`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (response.ok) {
        const health = await response.json();
        if (health.ok === true && health.service === 'cleo-redlines' && health.revision === commit) {
          report(`Verified healthy deployment ${id} at revision ${commit}.`);
          return { id, commit };
        }
      }
    } catch { /* Wait for the public gateway to reach this revision. */ }
    await sleep(10_000);
  }
  throw new Error(`Deployment ${id} completed, but the public service did not confirm revision ${commit}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const commit = process.env.CLEO_DEPLOY_COMMIT;
    const checkOnly = process.argv.includes('--check');
    const result = await deploy({ apiKey: process.env.MARITIME_DEPLOY_KEY, commit, archive: sourceArchive,
      eventName: process.env.GITHUB_EVENT_NAME, checkOnly });
    if (result && process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `revision=${result.backend ?? result.commit}\n`);
    }
    if (result && process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, result.backend
        ? `Prompt-only release \`${commit}\`: reused healthy backend \`${result.backend}\`. No Maritime build.\n`
        : `Deployed and verified Cleo commit \`${result.commit}\`.\n\nMaritime deployment: \`${result.id}\`.\n\nThis verifies service health and revision, not iMessage delivery.\n`);
    }
  } catch (error) {
    // Unexpected API/library errors can contain request details; report only our
    // controlled errors and assertion messages, never a full stack or response.
    console.error(error instanceof assert.AssertionError ? error.message : error.message?.startsWith('Maritime ') || error.message?.startsWith('Deployment ') ? error.message : 'Deployment could not be confirmed. Inspect the run and Maritime status before retrying.');
    process.exitCode = 1;
  }
}
