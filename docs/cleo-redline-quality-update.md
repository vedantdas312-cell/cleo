# Cleo redline quality update

The Word writer now compares words and groups short isolated matches into readable edits, preserving longer unchanged phrases and existing supported run formatting. Each proposal has an anchored Word comment explaining the reason. Accepted and rejected text are checked against the proposal and original respectively. Existing comments/settings are retained. These checks establish document integrity, not legal correctness.

New converted imports retain detected headings and numbered subclauses. Original files are retained. PDF/HTML/slide imports remain text-only; layout, signatures, images and unextracted content are not reproduced. Older cached imports retain their original baseline.

A companion PDF prints red struck-out deletions, blue underlined insertions and comments. It is a text comparison for phone viewing, not a facsimile. Both files use separate, owner-bound download signatures lasting 15 minutes. Expired links can be refreshed with the same request. The existing Keiki shared line rejected direct uploads in the observed run, so the agent must return both signed links without claiming attachment delivery.

## Skill audit

Observed Keiki trace c7ce654de89ae2d193889cf64bc1c84b loaded cleo-contract-risk-review, cleo-redline-quality and anthropic-employment-termination-review. Successful retrieval proves the reference text was supplied, not that every instruction was followed. The employment workflow concerns employment termination, severance and final pay; contractor termination clauses alone do not justify selecting it. Agent instructions now require checking workflow purpose, relationship, party, jurisdiction and prerequisites, followed by an output consistency check. There is no independent automated legal-quality evaluator or deterministic skill-selection gate yet.

## Dependency provenance

- jsdiff (`diff`): MIT; npm-installed upstream package, licence retained in package.
- PDFKit: MIT; npm-installed upstream package, licence retained in package.
- DejaVu Sans regular and bold: unmodified font files from bundled LibreOffice. Upstream licence preserved at src/assets/fonts/LICENSE.txt; fetched from https://raw.githubusercontent.com/dejavu-fonts/dejavu-fonts/master/LICENSE. Includes Bitstream Vera permission and DejaVu public-domain additions.

No decompiled HAQQ code is used by these changes.

## Verification on 31 October 2026

49 automated tests and TypeScript checks passed. Replayed the same 11 stored proposals from the user's downloaded file: original and accepted wording are verified, with 11 anchored comments. Visually inspected all seven Word-render pages and all seven visible-PDF pages. This was an output-engine replay, not a new substantive legal review.

Deployment 9febe7e4-a031-4475-a722-79f036585cb7 succeeded on the existing Cleo Maritime agent. Hosted synthetic PDF intake (including absent filename), PostgreSQL persistence, native revisions/comments, PDF checksum and both public signed-download endpoints passed. Keiki instructions and redline tool description were updated in place; model and unrelated agent settings preserved. The next user-led iMessage run remains necessary to verify conversational selection and two-file link delivery.

At the time of this deployment, GitHub vdfrz/athena-hackathon was empty and a PR could not be opened. The subsequent user-authorised submission snapshot is tracked separately by the repository branches and PR; the README records its product scope.
