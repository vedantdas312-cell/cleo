# Cleo

Cleo is a conversational contract-review assistant. Send a document through iMessage, explain your position, discuss the risks, and receive a Word copy with genuine tracked changes and explanatory comments.

The [native Mac companion](desktop/README.md) supports spoken clause discussion, exact screen marks and a sketchbook. The latest local changes connect recorded contract context across the iMessage webhook and desktop, and add Google Docs export when authorized. Hosted deployment and local implementation are tracked separately below.

## Live shared-memory update — 1 November 2026

The live Maritime backend and Keiki agent now include Supermemory-backed contract context, paired desktop recall,
more precise Word revisions, verified Google Docs suggestions with anyone-with-link viewing, and open Google Meet links when OAuth is connected.
See [setup, verification and remaining connection work](docs/cleo-shared-memory.md).
The existing native voice/screen companion is implemented; the historical submission
snapshot below predates it. The live service is deployed at backend revision `c034551`. Nine webhook tools and the shared channel instructions were saved and read back. The Mac companion is paired to that service. Hosted synthetic checks passed; the user’s own contract → iMessage → Google Doc → spoken screen walkthrough is pending.

## Hosted submission baseline — 31 October 2026

- Keiki handles the conversation, reasoning and iMessage channel.
- A TypeScript backend on Maritime reads documents, serves relevant review workflows and generates checked outputs.
- PostgreSQL retains original uploads, extracted review copies, proposed changes and generated files.
- Clean DOCX inputs retain supported source formatting. Readable PDF, HTML/HTM, PPTX/PPT, DOC, TXT and MD inputs become disclosed text-only Word review copies.
- Word outputs contain targeted insertion/deletion revisions and explanatory comments. Accepting edits reproduces the proposed text; rejecting them restores the original text.
- A companion PDF shows permanent red strikethroughs and blue underlines for phone viewing.
- New Word drafts can be generated from user-authorised terms and selected source templates.
- Review references are loaded on demand from a pinned catalog with provenance and licence records.

The existing shared iMessage line rejected direct file uploads. Cleo therefore returns expiring signed links for Word and PDF; she must not describe links as attached or delivered files.

## Submission-baseline verification and limits

A user-led iMessage run read the supplied PDFs, loaded review references, generated a tracked-changes Word file and returned a download link. The user downloaded that file. The latest finer-redline/comment/PDF update is deployed and passed hosted synthetic checks, including both download endpoints. A fresh iMessage run returning both outputs is still pending.

49 automated tests and TypeScript checks passed for the captured build. Generated Word and PDF examples were visually inspected. These checks establish document behaviour, not legal accuracy.

This is a configured-tester prototype. It does not provide general customer enrollment, independent legal-quality evaluation, OCR, or complete document-format fidelity. Existing DOCX revisions are rejected rather than flattened. The desktop app, voice, meeting participation and shared cross-channel memory are not connected. Generated wording is proposed drafting for review, not signing, acceptance or legal clearance.

## Run the backend

Use Node.js 24 or later and PostgreSQL. For native PDF/DOC/PPT extraction, the Docker image includes Poppler, antiword and catdoc.

```sh
npm ci
npm test
npm run typecheck
```

Set the variables in [.env.example](.env.example) securely in the process environment, then run `npm start`. Scripts do not automatically load `.env` files. `DATABASE_URL` is required for a direct local start. The container launcher can initialize its own PostgreSQL database on persistent `/data` storage when an external database URL is not provided.

Configure the Keiki agent using [Cleo's instructions](config/cleo-instructions.md) and the [webhook tool definitions](config/cleo-skill-tools.json). Register the verified tester identity and exact attachment origins. Keep developer credentials, webhook credentials and download-signing secrets out of source control.

The Dockerfile and container launch scripts describe the existing Maritime deployment. The [CI/CD workflow](docs/ci-cd.md) tests changes on GitHub and, once merged into `main`, deploys checked main commits to the existing instance. Feature-branch pushes do not deploy.

## Improvements to make

The current MVP is the submission baseline. These are follow-up work, not completed capabilities:

- [ ] **Glide desktop slice:** summon Cleo with a hotkey, discuss the visible document, review exact proposed wording and generate a tracked-changes copy. See the [product spec](docs/PRD-Cleo.md).
- [ ] **Negotiation approach:** establish whether the user wants a practical settlement draft or a strongly protective opening position; prioritise essentials and optional requests.
- [ ] **Review checklist:** distinguish existing contractual rights, new commercial requests and legal conclusions needing research. Tie proposed edits to the user's objectives.
- [ ] **Surviving-obligations check:** explain what still applies after the new agreement, including liability, indemnity, restrictions and dispute-resolution provisions.
- [ ] **Final negotiation brief:** accompany the files with priorities, unresolved facts, remaining risks and terms that have not been agreed.
- [ ] **Legal-source verification:** check current primary authority and applicability where conclusions depend on local law; identify precise gaps when verification is unavailable.
- [ ] **Independent review pass:** evaluate unsupported facts, contradictions, unnecessary edits and instruction compliance; measure quality, latency and model usage before enabling it.
- [ ] **Broader evaluation:** test real user flows, interrupted requests, expired links, file conversions and varied agreements against human-reviewed expectations.
- [ ] **Customer readiness:** verified enrollment and matter isolation, retention/deletion controls, durable job cancellation and operational monitoring.
- [ ] **Later product layers:** Attendly meeting participation and broader document-editor integrations. The paired Google Docs suggestion bridge is implemented; the full user-led iMessage → screen walkthrough remains an acceptance check.

## Product and implementation notes

- [Product spec and next Glide slice](docs/PRD-Cleo.md)
- [Redline changes and verification](docs/cleo-redline-quality-update.md)
- [Setup and troubleshooting history](docs/cleo-imessage-setup.md)
- [Legal-workflow provenance audit](docs/cleo-legal-skills-audit.md)
- [Anthropic and General Legal import audit](docs/cleo-drafting-import-audit.md)

The older single-clause Google Docs and Athena-named adapters remain historical experiments. The new local Google publisher is described in the shared-memory setup; local implementation does not establish a live hosted deployment. Earlier vision documents are [product scope](hackathon-product-scope.md) and [notch assumptions](notch-voice-agent-assumptions.md); this README and the current product spec take precedence for the submission.

## Source and privacy boundaries

This is a personal project in `vdfrz/athena-hackathon`. The repository remains private. Local credentials, real contracts, generated customer documents and diagnostic exports are excluded through `.gitignore`; examples and tests use synthetic content.

Imported references retain their MIT, Apache-2.0 or CC0 notices and manifest provenance. Fonts retain their own licence. No decompiled HAQQ code is used. The original desktop shell used a small MIT-licensed Glide adaptation; its notice and [inspection record](docs/cleo-desktop-source-slice.md) remain. The current [voice companion](desktop/README.md) uses Cleo presentation code; the retired MIT-licensed Clicky mouse-tracking adaptation retains its notice; no decompiled HeyClicky code is imported. No blanket licence grant is made here for the entire project.
