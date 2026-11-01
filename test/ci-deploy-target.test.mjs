import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedTarget } from '../scripts/ci-deploy-target.mjs';
const sha = 'a'.repeat(40), older = 'b'.repeat(40);
const inputs = {
  repository: 'vedantdas312-cell/cleo', eventName: 'workflow_run', runCommit: sha,
  main: sha, checkout: sha, isAncestor: () => true,
  runs: commit => [{ head_sha: commit, head_branch: 'main', conclusion: 'success', event: 'push' }],
};
test('only current checked main deploys automatically; stale success is skipped', () => {
  assert.equal(checkedTarget(inputs), sha);
  assert.equal(checkedTarget({ ...inputs, runCommit: older }), undefined);
  assert.throws(() => checkedTarget({ ...inputs, checkout: older }));
});
test('rollback must be a full main-branch SHA with successful main push checks', () => {
  const rollback = { ...inputs, eventName: 'workflow_dispatch', rollbackCommit: older };
  assert.equal(checkedTarget(rollback), older);
  for (const override of [{ rollbackCommit: 'main' }, { isAncestor: () => false }, { runs: () => [] }, { runs: () => [{ head_sha: older, head_branch: 'feature', conclusion: 'success', event: 'pull_request' }] }]) {
    assert.throws(() => checkedTarget({ ...rollback, ...override }));
  }
});
test('another repository or event cannot select a production target', () => {
  assert.throws(() => checkedTarget({ ...inputs, repository: 'vdfrz/athena-hackathon' }));
  assert.throws(() => checkedTarget({ ...inputs, repository: 'someone/else' }));
  assert.throws(() => checkedTarget({ ...inputs, eventName: 'pull_request' }));
});
