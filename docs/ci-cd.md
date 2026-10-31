# Cleo CI and deployment

GitHub repository: `vdfrz/athena-hackathon`. The default branch is `main`. The CI/CD change is stacked on the desktop PR and does not authorize merging any PR.

## Automated checks

`Cleo CI` runs on pull requests (including stacked PRs), pushes to `main` and `codex/**`, and manual dispatch once the workflow is on the default branch. Duplicate branch/PR runs cancel older checks for the same branch.

- Ubuntu / Node 24: JavaScript and shell syntax, TypeScript, the full test suite with Poppler installed, and dependency audit at high severity.
- Ubuntu: build the actual Dockerfile; start an isolated PostgreSQL-backed container with random test credentials; check health, unauthorized requests, a synthetic Word download and its checksum, and persistence after restart. No customer records or provider calls.
- macOS 15: Swift state checks, the native app build, signature verification, and the actual packaged Swift-to-Node document read/recheck.
- Only after every check passes: retain the exact checked source archive, commit ID and SHA-256 checksums for seven days.

These checks do not prove iMessage delivery, microphone behavior, native picker interaction or physical hotkey behavior. The source package is buildable code, not a notarized Mac installer. The development app uses a local Node runtime; distributing the CI-built app alone would retain the runner's Node path, so it is deliberately not offered as an installer.

## Automatic Maritime deployment

The production workflow is activated when merged into `main`. It listens for a successful `Cleo CI` push run on `main`; PR runs cannot deploy. It rejects stale commits if `main` has advanced, and serializes deployment without cancelling an in-flight rollout. It uploads only the tracked backend files needed by the Dockerfile, stamps the exact revision into the image, and deploys to the existing `cleo-imessage` instance. It does not create another instance or change the existing environment variables, Keiki tools or persistent database.

GitHub stores `MARITIME_DEPLOY_KEY` as an encrypted repository secret, used only by the deployment step. The key has `deploy` and `provision` scopes because Maritime requires `provision` for source ZIP uploads. Maritime rejects project-restricted keys on deployment endpoints, so this credential can operate other existing agents in the account; the workflow and script explicitly restrict the target to Cleo's fixed instance and project. Those scopes can also create agents and operate other existing agents; neither action is used by this workflow. It cannot read/write runtime secrets or manage keys. Production webhook/download credentials remain on Maritime. Actions use pinned commit IDs and read-only repository permissions; checkout credentials are not persisted.

A successful deployment requires both Maritime's deployment status and a public health response identifying the expected commit. A 200 from the previous build is insufficient. This is service/revision verification, not a full customer conversation test. Source ZIP deployments rebuild on Maritime; CI has tested the same source, but this does not guarantee byte-identical images.

## Rollback

Use Actions → `Deploy Cleo to Maritime` → Run workflow on `main`, entering the full SHA of a previous commit. The workflow only accepts an ancestor of `main` with a successful `Cleo CI` push run on `main`. It uses the current deployment script to package that revision and repeats deployment/health checks. Never pass an unreviewed feature branch. This restores application code, not database contents: review migration compatibility first. Current migrations are additive. A failed deployment is reported; it is not retried or silently rolled back.

Until this workflow has produced a successful production rollout, there is no GitHub-verified rollback candidate. The pre-CI Maritime deployment history remains available for operator recovery. No live deployment is performed merely to test this PR.

## Build a checked source package locally

Verify `SHA256SUMS`, unpack `cleo-source.tar.gz` in a fresh directory, and use Node 24+:

```sh
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm test
npm audit --audit-level=high
docker build --tag cleo-local .
node scripts/ci-container-smoke.mjs cleo-local
```

On macOS with Apple Command Line Tools, run `npm run desktop:test` and `npm run desktop:build`. See `desktop/README.md` for launching and native acceptance checks.

## GitHub plan limitation

On 31 October 2026, the repository Actions API reported Actions enabled, with read-only default token permissions and PR approval disabled. Both branch protection and ruleset APIs returned HTTP 403: GitHub Pro is required for this private repository. Checks can run, but the current plan cannot enforce passing checks or review approval before merging. Keep PR review/manual merge discipline; do not make the repository public or change the account plan as a workaround. After an authorized plan upgrade, require `Backend checks`, `Container and database`, `Mac build and source checks` and `Checked source package` on `main`, with review and no force pushes.

References: [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), [private-repository branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), [Maritime builds and persistent storage](https://maritime.sh/docs/builds), [Maritime key scopes](https://maritime.sh/docs/sdk/authentication).
