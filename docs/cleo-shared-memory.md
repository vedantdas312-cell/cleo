# Shared contract context — local implementation

This slice connects the local iMessage webhook workflow and the native Cleo voice sidecar to the same private contract record. It adds Supermemory recall and a Google Docs publisher. The 1 November follow-up deployed this slice to the existing Maritime instance and registered nine tools with Keiki. It does not import old iMessage history automatically or change the signed desktop application.

## What is implemented

- `remember_contract_context` saves literal user/assistant messages under the authenticated owner and imported source ID. `recall_contract_context` returns recent messages, older-message pagination and relevant semantic recall. The local record is immediately durable; Supermemory ingestion and extraction are asynchronous. A failed provider call leaves messages available locally and eligible for retry.
- Each owner/source pair receives a different hashed Supermemory namespace. No phone number, webhook credential, signed download URL or Google credential is put in namespace names. Reusable preferences are not spread across unrelated contracts.
- The desktop sidecar reads a dedicated paired credential and calls the same backend as the iMessage workflow. The server maps that token to an already configured tester; the desktop cannot choose a phone or owner. A local shared-file adapter also exists for offline development. It exposes list/open/recall tools. A Google Doc link explicitly identified by the user resolves to a verified export; otherwise Cleo lists the contracts and asks the user to identify one. The existing screen reader supplies OCR, not authenticated browser-location metadata: quoted URLs and similar boilerplate never silently select a contract. Selection persists for that voice session until the user selects another contract. Automatic browser-tab identity is not implemented. After binding, completed user audio transcriptions are saved to the same source. Audio itself is not saved. Speech before binding, interrupted/untranscribed audio, and assistant speech are not automatically persisted; do not claim a complete voice transcript.
- The Word diff preserves short unchanged legal words instead of marking them as removed and reinserted. The output cache version was advanced so old coarse outputs are not reused.
- `redline_contract` still validates the source hash and generates checked Word/PDF files. When Google authorization exists, it creates a separate extracted-text Google Doc and writes native suggestions. It reads back the original/rejected and proposed/accepted text before returning a verified URL. Repeated phrases are addressed by paragraph and UTF-16 position, not a global replace. Edits proceed from the end of the document. Google exports disclose that layout, tables, signatures and omitted source parts are not reproduced; the Word artifact retains supported formatting and explanatory comments.
- A durable export claim prevents blind duplicate writes after a timeout or process restart. A partial/uncertain Doc is reported as needing inspection. Reusing a verified link performs a fresh content readback. At the user’s explicit request, verified generated copies receive anyone-with-link Viewer permission with search discovery disabled. The permission is read back before that sharing status is returned. Sharing failure is reported separately from verified suggestions, and a retry does not rewrite the Doc. Originals, memory and private discussion are not shared.

The model must call the context tools to capture iMessage messages. A tool webhook is not a full incoming-message feed. The updated instructions require relevant literal messages (including initial situation and subsequent corrections) to be recorded. Existing conversation history is not automatically backfilled, and source text still comes from the document reader rather than memory.

## Local setup

Use Node 24 or later. Credentials live under ignored `.local/` with owner-only permissions.

```sh
npm run local:setup
npm run start:local
```

The first command creates local backend credentials, SQLite file/context stores and a single-user desktop pairing. The default tester identity is `local-tester`, deliberately separate from the live hosted account. The local service binds only to `127.0.0.1`; download links point to this machine. It is not reachable by Keiki's cloud service or another phone. To use a different verified identity, edit the local environment securely and rerun setup. Never insert a phone or master credential into a model tool argument.

`.local/supermemory.env` contains `SUPERMEMORY_API_KEY`. `start:local` explicitly loads it. The paired desktop uses `.local/context.env` with `CLEO_CONTEXT_URL` and `CLEO_DESKTOP_TOKEN`. It does not receive the Supermemory, Keiki webhook or Google credentials. The backend holds the provider keys. New sidecar sessions pick up these JavaScript changes without rebuilding/resigning the app.

Local file exercise (does not send an iMessage):

```sh
npm run local:contract -- import .local/example.docx
npm run local:contract -- context SOURCE_ID .local/messages.json
npm run local:contract -- recall SOURCE_ID
npm run local:contract -- redline SOURCE_ID .local/plan.json
```

`messages.json` is an array of `{id, role: "user"|"assistant", channel: "imessage", text, at}`. Use stable IDs to avoid duplicate retries and ISO timestamps. For manually imported conversation, identify capture-time timestamps accurately. `plan.json` uses `{sourceSha256, changes: [{paragraphId, original, replacement, reason}]}` from the reader. Local context uploads the selected conversation messages to Supermemory; it does not sweep the disk or import all messages.

## Google authorization

1. In a personal Google Cloud project enable the Google Docs and Drive APIs (and Meet API for meeting links) and configure an OAuth app in testing mode. Add the intended Google account as a test user.
2. Create a **Desktop app** OAuth client; save its downloaded JSON as `.local/google-client.json`.
3. Run `npm run google:authorize -- --meet` for Docs plus Meet, or omit `--meet` for Docs only. Open the printed loopback URL and approve the specific-file access requested by Cleo. The command uses PKCE and state checking; it requests `drive.file` and, with `--meet`, `meetings.space.created`, with no whole-Drive or Calendar access, and saves the refresh token to `.local/google-oauth.json` with mode 600.
4. Restart the local backend after authorization. The Google account owns generated Docs. Testing-mode refresh tokens may need renewed authorization. Generated review copies are anyone-with-link Viewer, as requested.

If authorization is absent, the workflow returns verified Word/PDF outputs with a truthful Google status. `needs_inspection` indicates that a request may already have reached Google: inspect that document before any recovery. The current release intentionally has no automatic reset/replay for uncertain writes.

## Hosted follow-up

The live iMessage line now uses backend revision `c034551`, deployed on 1 November 2026. The code now includes a authenticated desktop bridge for context and meeting creation (`/desktop/list`, `/desktop/resolve`, `/desktop/recall`, `/desktop/remember`, `/desktop/meeting`). For hosted use, set `CLEO_CONTEXT_DB` to a persistent path (for example `/data/cleo-context.sqlite` on a single instance), configure a fresh `CLEO_DESKTOP_TOKEN` and bind `CLEO_DESKTOP_SENDER` to an already allowed tester. Put only that token and the HTTPS backend origin in the Mac's `.local/context.env`. Register the three added Keiki tools and updated instructions. These settings and tool registrations were applied and read back in the authorized hosted follow-up; the Mac pairing now targets the hosted HTTPS backend.

The context SQLite store supports the single-instance prototype; use a shared database adapter before horizontally scaling. The existing document store can remain PostgreSQL. Never distribute hosted master/provider secrets to the desktop. Rotate the dedicated pairing token to revoke desktop context access.

The exact imported source hash identifies a contract version in this slice. Identical templates reused for different negotiations need distinct matter IDs before broader customer use. New contract versions are not silently merged into an earlier version's context.

## Supermemory capabilities and docs consulted

The official documentation index and all 202 indexed Markdown pages were downloaded for reference; the API, ingestion, search, profiles, namespaces, connectors, auth, forgetting and migration guides relevant to this integration were read in detail. Current implementation uses namespace-first v5 REST paths (`/ns/{namespace}/...`).

- [Overview](https://supermemory.ai/docs/overview/what-is-supermemory): persistent context for agents.
- [Search](https://supermemory.ai/docs/recall/search): semantic/hybrid search through facts and source chunks.
- [Graph memory](https://supermemory.ai/docs/concepts/graph-memory): updates and relationships between facts over time.
- [Profiles](https://supermemory.ai/docs/recall/user-profiles): stable and changing context, with optional topical buckets. Profile retrieval is not enabled in this slice.
- [Namespaces](https://supermemory.ai/docs/concepts/container-tags): isolation, separate from metadata classification.
- [SuperRAG](https://supermemory.ai/docs/concepts/super-rag): document retrieval without personal-fact extraction. Available but not used for raw contract ingestion here.
- [Connectors](https://supermemory.ai/docs/connectors/overview): sync selected Drive, Notion and other sources. No connector was enabled by this work. Drive ingestion does not create or redline Google Docs.
- [Google suggestions](https://developers.google.com/workspace/docs/api/how-tos/suggestions) and [Desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app): native suggestion writes, exact readback and authorization.

Semantic recall is supporting evidence, not an authoritative source for contract wording or law. Latest explicit user instructions take priority. This implementation has no retention/deletion UI, global reusable profile, automatic legal research or independent legal-quality evaluation.

## Verification in this local session

- 100 Node tests passed, including original document/voice coverage and new isolation, persistence, bridge authentication, precise-diff, Google readback and ambiguous-write cases. TypeScript and JavaScript/shell syntax checks passed.
- Real Supermemory credentials authenticated. A labelled synthetic message was accepted and later retrieved semantically with the expected thirty-day term. No real contract was uploaded in that provider check.
- The loopback backend was exercised through its actual authenticated webhook and separate desktop routes. Synthetic intake travelled webhook → desktop; a synthetic spoken follow-up travelled desktop → webhook. Generated Word/PDF downloads matched their persisted checksums. No iMessages were sent.
- Live personal Google OAuth succeeded. A synthetic Google Doc was created with native suggestions; accepted/rejected text and anyone-with-link Viewer permission passed API readback. A real Google Meet link was created and independently fetched with OPEN access. The browser also showed both native suggestions and anyone-with-link Viewer access. The paired desktop resolved that Google Doc back to the same contract and recalled the synthetic senior-associate instructions; its meeting result matched the webhook. No real contract was uploaded and no external messages or invitations were sent. The Cloud trial shows €269.43 credit and 90 days, with Individual tax status in the payment profile.
- The authorized follow-up deployed to the existing Maritime instance, registered nine Keiki tools, verified the shared prompt exactly, retained model/reasoning/history/steering settings, and paired the Mac to the hosted service. Hosted synthetic checks passed for both context directions, Google suggestions/sharing, document mapping, Word/PDF checksums and Meet links. These checks seeded synthetic source data and bypassed actual attachment intake. The user chose their own contract for the pending iMessage and microphone walkthrough. No native rebuild, GitHub push or merge was performed.

## Google Meet links

`create_meeting_link` is available in the local authenticated webhook and paired voice tools. It calls [Meet spaces.create](https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces/create) with OPEN access, then reads back the actual space and URL. Anyone with the join link can enter without knocking. Only request IDs are stored alongside the returned result; no contract text or meeting participants are submitted. A stable request ID prevents duplicate creation across retries and restarts. Ambiguous outcomes stay unresolved rather than creating a second meeting. This creates a meeting space, not a scheduled calendar event; no invitations, attendance, recording or transcription are implemented.

The Google account belongs to the configured single tester. This prototype is not multi-user Google OAuth. The desktop credential now authorizes requested meeting creation in addition to contract context; it still cannot export contracts, access originals or impersonate another owner. The shared-file offline voice adapter reports meetings as not configured.

## Shared agent instructions and hosted authorization

`src/cleo-shared-policy.mjs` is the common guidance for both channels. Voice imports it directly; `node scripts/sync-cleo-policy.mjs` refreshes the managed block in the iMessage prompt. A test rejects drift. Spoken pacing and screen tools stay specific to voice; file generation and channel delivery stay specific to iMessage.

The hosted backend accepts `CLEO_GOOGLE_CLIENT_JSON` and `CLEO_GOOGLE_OAUTH_JSON` from encrypted runtime secrets instead of baking credentials into the image. Its context store uses `/data/cleo/context.sqlite`; the container entrypoint prepares this app-owned directory on the persistent volume. OAuth testing-mode renewal still applies.


## Same-Doc screen editing — 1 November follow-up

The desktop bridge adds `/desktop/read_document` and `/desktop/suggest_document`, authenticated with the existing separate pairing token. Only this paired user's verified generated Google review copies are eligible. The voice session selects the exact Doc, reads its current proposed text and revision, and submits one requested quote replacement as native suggestions. Unrelated source files and other users' Docs remain inaccessible.

Each edit uses the current revision, maps proposed wording to inline indexes without including old pending deletions, and verifies both the proposed text and unchanged rejection baseline. A durable request ID prevents duplicate retries. Uncertain writes block further edits until the same request can be reconciled; the assistant must not announce completion. Suggestions are never accepted and documents are not sent by these tools.

Native browser identity requires macOS Accessibility permission in addition to existing Screen Recording access. Without it, the user can explicitly identify the generated Doc link. The native app does not prompt for or change that permission automatically. Public health only verifies a backend revision, not this browser binding or the spoken user flow.
