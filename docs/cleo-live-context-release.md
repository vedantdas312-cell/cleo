# Cleo live context release — 1 November 2026

The existing personal Cleo Maritime backend was updated to `c034551e7c6565d7d58b0865987878a9b2b10956`, deployment `36c411b1-3ecd-4ac2-89de-064b823e68ca`. Maritime reported success and public health returned the exact revision. No new instance, iMessage line, GitHub push or merge was created. The feature branch is `codex/cleo-shared-memory`.

Keiki's original Cleo agent now has nine enabled webhook tools. Their names, descriptions, schemas, URLs and 120-second timeouts were read back. The system prompt matches the local file. The model, reasoning, history size, step count, features and interruption settings were preserved. The shared policy is sourced from `src/cleo-shared-policy.mjs` and checked for parity with voice.

Provider credentials are stored as encrypted Maritime runtime secrets, outside the source archive. Shared context uses app-owned `/data/cleo/context.sqlite` on persistent storage. The Mac's separate pairing points to the hosted backend and the same existing tester; its previous local pairing was backed up privately. The paused native app will load the changes on its next voice session. No rebuild or privacy-permission change was needed.

100 tests, TypeScript and syntax checks passed. Local Docker verification could not run because the Docker daemon was unavailable; Maritime built and ran the actual image successfully. Hosted synthetic checks verified iMessage-shaped authenticated requests → paired desktop recall, recorded screen follow-up → webhook recall, Google suggestions plus anyone-with-link Viewer permission, Google Doc-to-contract mapping, Word/PDF download checksums, and open Google Meet link creation. The source was seeded for these checks: they do not establish real attachment intake or iMessage delivery.

The user chose their own contract for the full test. Pending: send it in the existing iMessage conversation with the represented party and objective; request redlining; inspect the returned Google Doc; summon Cleo with Control-C and explicitly identify the document before asking for a clause walkthrough. Verify remembered position, spoken follow-ups and visible marks. Do not describe these user-driven steps as completed before observing them.

The user reports that Cleo responded correctly to an inbound voice note, and that transcript and exact requested text reply were subsequently observed in the Keiki conversation. The combined voice-note-plus-text test is separate. Media processing is enabled. Keiki documents inbound transcription and `send_file` voice-note delivery; its documentation and the account marketplace exposed no dedicated speech generator. Ordinary file uploads previously failed on this shared line.

## Outgoing audio removed at the user's request

The experimental outgoing voice adapter and playable-link delivery were withdrawn. Cleo uses Keiki's existing incoming transcription and replies in text, incorporating follow-up messages. The outgoing generation tool, audio storage implementation and audio-player routes were removed. Native on-screen Realtime voice remains a separate feature.

Historical verification: the shared line rejected native voice uploads. Web playback subsequently worked, but the user chose to remove it before a fresh iMessage link-delivery test. No dedicated number was purchased.

All 100 remaining tests, TypeScript and syntax checks pass. The live Keiki configuration was read back: nine original tools remain, incoming media processing is enabled, and the prompt directs text replies. Other tools and agent settings were preserved. Backend deployment verification follows.

Removal deployed as revision `2400c20f2077180aada128d7126a6ea4f423e7ce`, deployment `a082e123-dee5-4626-9839-9f63c1e1c5bf`. Exact public health revision was verified; the former audio player, download and generation routes return 404. The hosted outgoing-speech credential was removed; other runtime variable names were preserved. No GitHub push or merge occurred.
