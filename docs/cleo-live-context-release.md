# Cleo live context release — 1 November 2026

The existing personal Cleo Maritime backend was updated to `c034551e7c6565d7d58b0865987878a9b2b10956`, deployment `36c411b1-3ecd-4ac2-89de-064b823e68ca`. Maritime reported success and public health returned the exact revision. No new instance, iMessage line, GitHub push or merge was created. The feature branch is `codex/cleo-shared-memory`.

Keiki's original Cleo agent now has nine enabled webhook tools. Their names, descriptions, schemas, URLs and 120-second timeouts were read back. The system prompt matches the local file. The model, reasoning, history size, step count, features and interruption settings were preserved. The shared policy is sourced from `src/cleo-shared-policy.mjs` and checked for parity with voice.

Provider credentials are stored as encrypted Maritime runtime secrets, outside the source archive. Shared context uses app-owned `/data/cleo/context.sqlite` on persistent storage. The Mac's separate pairing points to the hosted backend and the same existing tester; its previous local pairing was backed up privately. The paused native app will load the changes on its next voice session. No rebuild or privacy-permission change was needed.

100 tests, TypeScript and syntax checks passed. Local Docker verification could not run because the Docker daemon was unavailable; Maritime built and ran the actual image successfully. Hosted synthetic checks verified iMessage-shaped authenticated requests → paired desktop recall, recorded screen follow-up → webhook recall, Google suggestions plus anyone-with-link Viewer permission, Google Doc-to-contract mapping, Word/PDF download checksums, and open Google Meet link creation. The source was seeded for these checks: they do not establish real attachment intake or iMessage delivery.

The user chose their own contract for the full test. Pending: send it in the existing iMessage conversation with the represented party and objective; request redlining; inspect the returned Google Doc; summon Cleo with Control-C and explicitly identify the document before asking for a clause walkthrough. Verify remembered position, spoken follow-ups and visible marks. Do not describe these user-driven steps as completed before observing them.

The user reports that Cleo responded correctly to an inbound voice note, and that transcript and exact requested text reply were subsequently observed in the Keiki conversation. The combined voice-note-plus-text test is separate. Media processing is enabled. Keiki documents inbound transcription and `send_file` voice-note delivery; its documentation and the account marketplace exposed no dedicated speech generator. Ordinary file uploads previously failed on this shared line.

The iMessage instructions now define the requested response policy: answer voice-note requests in audio when the necessary tools are available, incorporate follow-up text and latest corrections, then send only complementary text such as clickable links or additional next steps. Do not repeat, paraphrase or transcribe the audio in text unless asked. Text-only requests remain text; unavailable audio gets an honest text fallback. The instruction update alone did not enable speech generation or establish successful outgoing audio delivery; the later connection below adds generation.

The policy was applied to the existing live Cleo agent and read back exactly against `config/cleo-instructions.md`. Model, features, steering and other checked settings were preserved. Both existing shared-policy checks passed; no backend deployment or new adapter was needed for this instruction update.

Sources: [Keiki cloud agents](https://onkeiki.com/docs/cloud-agents), [OpenAI speech](https://developers.openai.com/api/docs/guides/text-to-speech), [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime).

## Outgoing voice connection

The existing backend was updated to `8db7cfe9b5d15a5b9e29282b59fddf1d7672d8a6`, deployment `6317f7e0-994c-4396-9977-29a681002e0f`. Maritime success and exact public-health revision were verified. The original Cleo agent now has ten webhook tools, including `create_voice_note`; its schema, URL, timeout and enabled state were read back along with the exact updated prompt. Existing tools, model, features and interruption settings were preserved.

The existing OpenAI credential is an encrypted backend runtime secret. Both local and hosted Realtime calls produced a 9.95-second WAV with a matching output transcript. Hosted checks verified the checksum, retry reuse and rejection of a tampered signed link. All 103 tests, TypeScript and syntax checks passed. No GitHub push or merge occurred. See [voice-note implementation](cleo-voice-notes.md).

The user-led test completed with a transport failure: generation and sandbox download succeeded, but Keiki rejected send_file with voice=true on the shared line. Cleo sent an honest text fallback and separately answered the domain question, establishing use of both inputs. No voice bubble was delivered. The live prompt now avoids repeated generation on this unsupported line. See the delivery trace and channel-price evidence in [voice-note implementation](cleo-voice-notes.md).

## Playable audio links on the existing number

At the user's request, delivery now uses a signed web player link followed by separate complementary text. No dedicated line was purchased. Backend revision `97e2427e26e70fb5f598d55bf0fecf7d05dbd842`, deployment `c639893a-e716-4a3d-b79a-c593376ba7e6`, was verified healthy. Keiki's prompt and create_voice_note definition were updated and read back; other tools/settings were preserved. The earlier generation-suppression rule was replaced with link delivery, while native uploads remain disabled by instruction.

All 103 tests and TypeScript passed. Hosted generation/checksum/retry/signature checks passed. The browser loaded the signed player and played the 9.95-second sample to completion with no media error. This verifies actual web playback; a fresh user-led iMessage link-then-text run has not yet been observed.
