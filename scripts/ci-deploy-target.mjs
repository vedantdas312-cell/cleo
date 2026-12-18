import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const repo = 'vedantdas312-cell/cleo';
export function checkedTarget({ repository, eventName, runCommit, rollbackCommit, main, checkout, isAncestor, runs }) {
  assert.equal(repository, repo);
  assert.ok(['workflow_run', 'workflow_dispatch'].includes(eventName));
  const rollback = eventName === 'workflow_dispatch';
  const commit = rollback ? rollbackCommit : runCommit;
  assert.match(commit ?? '', /^[a-f0-9]{40}$/, 'Use a full commit SHA.');
  if (!rollback && commit !== main) return undefined;
  assert.equal(checkout, main, 'Main changed during checkout; rerun against the current main.');
  assert.ok(isAncestor(commit, main), 'Deployment revision must belong to main.');
  assert.ok(runs(commit).some(run => run.head_sha === commit && run.head_branch === 'main' && run.conclusion === 'success' && run.event === 'push'), 'The revision needs a successful CI push run on main.');
  return commit;
}

// Use the checked target tree, not the event: dispatch can redeploy main.
// A failed tree lookup must abort the job rather than masquerade as a rollback.
export function deploymentOutputs(commit,git) {
  if (!commit) return 'deploy=false\n';
  const board = git('ls-tree','--name-only',commit,'--','src/review/board-player.js') !== '';
  return `deploy=true\ncommit=${commit}\nboard=${board}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const api = path => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }));
  const commit = checkedTarget({
    repository: process.env.GITHUB_REPOSITORY, eventName: process.env.EVENT_NAME,
    runCommit: process.env.RUN_COMMIT, rollbackCommit: process.env.ROLLBACK_COMMIT,
    main: api(`repos/${repo}/git/ref/heads/main`).object.sha, checkout: git('rev-parse', 'HEAD'),
    isAncestor: (revision, main) => { git('merge-base', '--is-ancestor', revision, main); return true; },
    runs: revision => api(`repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${revision}&status=success&event=push&per_page=100`).workflow_runs,
  });
  appendFileSync(process.env.GITHUB_OUTPUT, deploymentOutputs(commit,git));
  console.log(commit ? `Verified deployment revision ${commit}.` : 'Skipped: main has advanced since this check run.');
}
