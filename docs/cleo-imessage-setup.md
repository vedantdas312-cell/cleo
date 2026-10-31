# Cleo iMessage setup — 31 October 2026

> Historical setup log. Later entries supersede earlier unverified states. For the current submission baseline, see [README](../README.md) and [the redline update](cleo-redline-quality-update.md). The latest dual-output backend passed hosted checks; its next user-led iMessage run remains pending. GitHub handoff now follows the current README, not the earlier empty-repository notes below.

## Keiki configuration saved and read back

- Agent: Cleo (`7ea7d5ff-273e-4dc0-a563-678cd54f3157`) in the personal Cleo workspace.
- Existing shared iMessage line retained. Enrollment details are kept outside the repository. The user's earlier conversation was inspected, not replayed.
- Model retained: `openai/gpt-6.1-sol`, high reasoning, 30 steps, 16 history messages.
- Updated `config/cleo-instructions.md` saved through the developer API and compared on readback (Keiki trims the trailing newline).
- Sandbox retained; web search enabled for current primary-source checks. No third-party account connections added.
- Six webhook tools registered, enabled and read back with matching agent IDs and HTTPS URLs: `read_contract`, `read_contract_page`, `redline_contract`, `list_review_skills`, `get_review_skill`, `create_legal_draft`.
- The earlier iMessage run's tool inventory includes `download_url`, `download_attachment`, and `send_file`. This is evidence of availability in that channel, not a new delivery test.
- Input accepts DOCX, DOC, text-based PDF, HTML/HTM, PPTX/PPT, TXT and MD up to 10 MB. Clean DOCX retains supported formatting. Other formats produce a disclosed text-only Word review copy. Legacy DOC/PPT extraction is best effort and can require a DOCX/PPTX or PDF export. Scanned pages need OCR, which is not connected. Redlining permits at most 50 exact replacements in editable paragraphs. Existing DOCX revisions and arbitrary legal accuracy are not covered.

## Hosting and access

Maritime source upload was used because the verified personal GitHub repository `vdfrz/athena-hackathon` is empty and has no default/base branch. There is no remote main to fetch or PR base to target. No GitHub push, PR, merge or organization operation was performed.

The backend uses PostgreSQL 15 in the same Maritime instance, stored under `/data/postgres`. PostgreSQL listens only on a private Unix socket. Document routes require the Keiki webhook credential and the configured iMessage tester identity. Downloads require expiring, purpose-specific signatures. No credentials are in the source upload or this document.

The original setup used the development API credential as the webhook credential. That assumption was not verified and live Keiki callbacks returned HTTP 401. The follow-up fix configures the agent-associated `api_key` value instead; its acceptance by a real Keiki callback must be recorded separately from direct backend tests. Never log either credential.

Attachment origin is restricted to `https://onkeiki.com`. No incoming contract attachment has yet been observed; the actual platform attachment URL origin and webhook channel spelling remain to be verified on the user's first test. Do not broaden this to arbitrary URLs to make a failing test pass.

Initial instance: `a020cd32-3ced-4d6d-aece-91ff21831127` (`cleo-documents`). Its image built successfully, but startup failed with `guest_command_unavailable`, `execution_started: false`. A restart attempt and a source redeployment did not recover it. It was stopped after the replacement became healthy. A direct image redeployment was refused by Maritime's ownership check; the source-upload route was used instead.

Replacement instance: `b259077e-1eff-426b-8f36-2289b6f445e2` (`cleo-imessage`). Its first startup failed with the same error on a different VM. A revised launcher explicitly sets its executable PATH and working directory. Deployment `f0c5d5af-4e80-4220-bb86-0bf8d4e9916d` subsequently started successfully; PostgreSQL initialized, the backend bound PORT 18789, and the public gateway became ready. The instance is active at https://b259077e-1eff-426b-8f36-2289b6f445e2.mtm.sh. This deployment succeeded; the exact cause of the earlier guest-command failures was not independently proven. All six tools in the original Keiki agent now point to this instance.

## Verification completed

- 34 automated tests passed; TypeScript checking passed.
- Docker container built and started locally using dummy credentials.
- PostgreSQL initialized and server health returned HTTP 200.
- Authenticated catalog returned all 115 entries.
- Synthetic Word draft generated, persisted, downloaded and parsed successfully.
- The same signed download remained valid with identical checksum after a container restart.
- Unauthenticated tool request returned HTTP 401.
- Temporary local test container removed and the local Docker VM stopped after verification. No unrelated container/image was modified or removed.

Additional live Maritime checks passed: public health 200; authenticated catalog with 115 entries; MIT Cleo, CC0 General Legal and Apache-2.0 Anthropic reference retrieval; generated Word draft with a valid same-origin signed download and matching checksum; idempotent repeat; unauthenticated 401 and other-sender/internal-context 422 refusals. A synthetic DOCX source was also seeded directly into the hosted PostgreSQL store under the configured tester owner; the live paragraph-read and redline routes produced `verified_tracked_changes`, and the signed download contained genuine Word insertion/deletion XML with a matching checksum. This bypassed attachment ingestion. These were direct synthetic backend requests, not actual Keiki callbacks. Incoming attachment retrieval and iMessage delivery remain unverified. No iMessage was sent in this setup turn. The user explicitly chose to run the messaging test themselves.

## User test — hosting is now healthy

Attach a clean sample DOCX in the existing Cleo iMessage conversation and ask: “Please redline this from the customer's perspective. Flag unclear terms, keep commercial numbers unchanged, and return a Word file with tracked changes.”

Then test a new draft separately: “Use General Legal's mutual NDA as the starting point. Ask me for the missing details, then send me a Word draft.”

Verify the actual returned file's tracked changes in Word; do not treat a text summary or coloured text as successful redlining. Record send-tool success separately from delivery confirmation.

## Progress and interruption configuration — 31 October 2026

The original Keiki agent's system prompt now includes ordinary-text progress replies: receipt (without claiming readability), completed supported-page retrieval plus review-reference loading, and creation/checking of the Word copy after the replacement plan is ready. It requires the actual file and summary at completion, and a truthful failure message if an operation fails. These are model instructions tied to tool evidence, not a deterministic progress-event service or timer. Progress replies must not end the task or repeat after a resumed turn.

The developer configuration was patched directly and read back successfully: `steering_config.midTurnStrategy = "interrupt"`. The existing steering feature was already true; all feature flags and the selected model were preserved. The saved system prompt exactly matches `config/cleo-instructions.md`. No paid add-ons were enabled, no model tests were run and no messages were sent by this setup change.

Keiki's documented interruption strategy asks the running turn to stop and starts a fresh turn with incoming messages. This is not semantic filtering: even "thanks" may interrupt execution. The prompt instructs Cleo to continue the same outstanding task for acknowledgements, revise incompatible plans after corrections, and pause for stop/cancel/wait. It also checks the latest visible instructions before generation and sending. An already-running webhook may finish; an already-started or completed send cannot be assumed to be withdrawn. There is no application-level cancellation token or atomic latest-request check around Keiki's built-in send_file, so prompt configuration is not proof of race-free cancellation.

User-run verification still required: send a clean sample DOCX, observe progress, then separately test an acknowledgement, a party/scope correction, and "stop" during processing. Inspect the trace and returned file to verify continuation, correction, no duplicated progress/file sends, and the actual cancellation boundary. Do not claim these behaviours are end-to-end verified until observed.

The personal repository was rechecked: `vdfrz/athena-hackathon` still has no branches, so there is no main commit to fetch or PR base. Local changes remain on `codex/cleo-imessage-redlines`; no GitHub push or merge was performed.

## Source documentation

- [General Legal CC0 licence](https://github.com/General-Legal/legal-templates/blob/6d6805425eabd41bed86fc1e2ec51612760f716c/LICENSE)
- [Keiki tool and attachment contract](https://onkeiki.com/docs/cloud-agents)
- [Keiki steering semantics](https://onkeiki.com/docs/slack-agents)
- [Keiki webhook authentication example](https://onkeiki.com/docs/billing-agent-example)
- [Maritime runtime and build errors](https://maritime.sh/docs/api)

## Setup cleanup

The official SDK sync unexpectedly created an extra unused Keiki agent (`60c93162-8716-41ba-8d08-c263c33cdcdb`) instead of updating the original. The original agent was then updated correctly using PATCH /api/v1/developer/tools/{id}, and all six URLs were read back. No messages were sent from the extra agent. The user explicitly authorised permanent deletion, and the unused duplicate was deleted through Keiki. The agents list now shows only the original Cleo (`7ea7d5ff-273e-4dc0-a563-678cd54f3157`), active. Screenshot evidence is saved locally at `.local/keiki-cleanup-proof.png`.

## Multi-format follow-up — 31 October 2026

The live library-check trace `68f73e8946636249620ef52243b41723` reproduced HTTP 401 after the earlier PDF review trace `0fe25a8f80c6a3e8dfa4a6ccdd139544`. Both failures occurred before review-library content was retrieved. The first trace included a textual assessment but did not produce a redlined file.

The importer retains original converted uploads in PostgreSQL alongside a separate stable DOCX baseline. It exposes conversion and coverage warnings, protects the disclosure paragraphs from edits, and verifies genuine tracked changes against the baseline. PDF parsing uses Poppler, legacy DOC uses Antiword, legacy PPT uses catppt, PPTX reads slide text in presentation order, and HTML uses html-to-text without executing page scripts. No OCR or faithful PDF/PPT layout reconstruction is claimed. Native parser processes receive bounded input/output/time and no app credentials.

Local verification: 43 tests passed, including multi-page PDF order, refusal of unreadable PDF pages, HTML truncation refusal, preserved originals, stable baseline reuse, protected conversion notices, genuine tracked changes and authentication rejection without raw credential logging. TypeScript checking passed. The PDF-derived Word redline was rendered and visually inspected. The final html-to-text dependency update reports zero npm audit findings.

Hosted conversion verification uses synthetic files and the real PostgreSQL store, with attachment download supplied by a test fixture. It does not prove incoming Keiki attachment retrieval or iMessage file delivery. A simple LibreOffice-generated legacy PPT returned no text and was refused; do not claim every legacy PPT can be read. A very small legacy DOC was also refused by Antiword; a longer synthetic DOC passed.

Keiki's original agent prompt and read_contract description were updated and read back. The model remains gpt-6.1-sol with high reasoning, with six configured webhook tools. No test message was sent by the assistant.

Deployment `7ca1e587-93d4-4f55-8fa9-a49ef1833cc6` succeeded on the existing Maritime instance. Direct authenticated library retrieval now succeeds with the configured agent runtime value. Hosted synthetic PDF, DOC and PPTX conversion, stable baseline readback, original preservation and genuine revision XML all passed. The fresh Keiki-originated trace `e21ac872dc55215dd73ba78b792d13b5` confirms the 401 is resolved: the request reached the application sender check and returned 422 instead. Sender-context compatibility is the remaining live blocker. The last safe authentication diagnostic is retained in a private temporary file because Maritime's event logs did not include application stderr; it contains only timestamp, header presence/length and a keyed fingerprint, never a raw credential or document body.

The callback reached the backend but failed the exact tester/channel check. Keep that separate from authentication: the correct webhook credential is now accepted. Sender-context diagnostics contain only field names, safe channel labels, types and match booleans; no phone numbers, credentials, attachment URLs or document content are stored in diagnostics.

The third callback diagnostic confirmed the configured phone matched exactly, with internal unset, but `context.channel` was an object. The official Keiki SDK's `ChannelEnvelope` uses `context.channel.channel`; our adapter had checked the whole object as a string. The adapter now accepts this nested envelope and the older string form, while keeping exact sender matching, rejecting internal turns, other channels and explicitly non-direct conversations. A regression test covers this shape and those refusals. This is a protocol adaptation, not enrollment of another user.

Final deployment `c8b276f8-055c-46ab-9a5a-8732b352e561` succeeded. Health returned 200; authenticated requests using Keiki's nested ChannelEnvelope returned 200 for catalog lookup, contract-risk workflow retrieval and redline-quality workflow retrieval. These direct requests validate the deployed adapter; a fresh Keiki-originated callback and complete PDF-to-iMessage file return still need user testing. No GitHub push, PR or merge occurred.

## Attachment metadata follow-up — 31 October 2026

Actual Keiki trace `c5693b6f750f12f1737412d0ca1a7fe4` confirms catalog and review workflow retrieval now succeed. Its `read_contract` call failed before download at the combined metadata/format check. The trace does not expose the webhook's attachment context, so it does not establish whether the entry, URL or filename was missing. No tracked-changes file was created in that turn.

The reader previously required a filename even though Keiki's SDK declares it nullable. It now selects the parser from a recognised MIME type when the filename is absent or has no extension. Actual file validation, allowed download origins, owner checks and checksums still apply. Missing attachment entries, missing/invalid links and unidentified formats now produce distinct errors. A private last-request diagnostic records only metadata-presence booleans and attachment count, without names, IDs, signed URLs, document text or phone numbers.

Local verification: 45 tests pass and TypeScript checking passes. New checks cover null filenames, stable source identity, parser refusal of mismatched bytes, origin/checksum rejection, and distinct errors without any download. These checks are not proof of a successful real iMessage attachment transfer.

Deployment `9ba1289c-12b1-4ba9-b6be-cb432e4ad791` succeeded on the existing Maritime instance; health returned 200. A hosted synthetic PDF with a null filename, declared PDF MIME type and nested Keiki channel envelope passed import, original preservation, stable baseline readback, and genuine tracked-change generation using PostgreSQL. Its download was fixture-supplied, so the user's actual attachment handoff and returned iMessage file remain unverified. No assistant test message, GitHub push or merge was performed.
