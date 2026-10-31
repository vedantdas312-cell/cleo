> Historical source-inspector increment: the Word inspection window has been retired. See [the current hover companion](../desktop/README.md) for present behavior and validation.

# Cleo desktop source slice

31 October 2026. Scope: local, read-only source binding before shared desktop/iMessage review. Built on MVP commit `45a22a773a8330ea6a2f873d47dc365eda13091b`, keeping its open PR and deployed backend intact.

## Current behaviour

The Swift/AppKit panel invokes the same DOCX inspection code used by the TypeScript backend. Native file selection produces a fingerprint, paragraph IDs within that exact version, original wording and coverage limits. Existing revisions are rejected. Rechecking requires the original fingerprint; a mismatch or read failure clears the old text and paragraph selection. Pending results cannot restore a forgotten or replaced source. Nothing is persisted or uploaded by this app.

The local Node process is a development bridge, not a second authoritative backend. It only reads the selected file, opens no socket, receives no provider credentials and performs no document mutations. Shared records remain a future PostgreSQL feature. Selecting a file does not prove it is the document currently visible in Word or include unsaved editor changes.

The app packages its read-only reader and required installed libraries. An initial development build referenced the checkout's script; native-app testing exposed a timeout while Node tried to read parent package metadata outside the selected document. Packaging removes that runtime dependency on the checkout. The app still needs the configured local Node executable. No wider macOS file-access permission is granted by this build.

## Upstream inspection

Pinned source: [shujanshaikh/glide at b2914f19b758b63927fcd6430fcffddeed6f171e](https://github.com/shujanshaikh/glide/tree/b2914f19b758b63927fcd6430fcffddeed6f171e). Its [LICENSE](https://github.com/shujanshaikh/glide/blob/b2914f19b758b63927fcd6430fcffddeed6f171e/LICENSE) declares MIT, copyright 2026 Shujan Shaikh. The notice is retained for adapted code. No logos, audio assets, prompts, external integration code or third-party Swift packages were imported. This establishes the declared licence, not the provenance of every upstream asset.

| Inspected source | Finding and decision |
| --- | --- |
| README, `GlideApp.swift`, `MenuBarPanelManager.swift`, `GlideDynamicIslandManager.swift` | Swift/AppKit with SwiftUI views, status item and floating NSPanel. Adapt the panel lifecycle into a small Swift package. Full upstream requires Xcode and configured services; it was not launched or end-to-end verified. |
| `GlideAuthManager.swift`, server `middleware/auth.ts` | ClerkKit plus server Clerk validation. These identities are not Cleo's iMessage owners. Do not transplant the wiring or impersonate a phone number. |
| `CompanionManager.swift`, `CompanionScreenCaptureUtility.swift` | Captures all displays for a turn. Do not import this flow. Later use explicit selected-window capture with visible state. |
| `GlobalPushToTalkShortcutMonitor.swift` | Uses a CGEvent tap for keyboard/flag events. Cleo registers one Control–C chord with Carbon instead. |
| `BuddyTranscriptionProvider.swift`, `BuddyAudioConversionSupport.swift`, server `routes/transcribe.ts` | AssemblyAI token route, Apple Speech fallback and PCM16 conversion. Transport is provider-specific; no provider/fallback is retained automatically. |
| README, `GlideApp.swift`, `CompanionManager.swift` | Worker/Hono, AI Gateway, Gradium, Composio, Sparkle and PostHog belong to the original product. None are linked or activated here. |

## Later speech integration

Official ElevenLabs documentation checked on 31 October lists `eleven_v4_turbo` for expressive low-latency speech and `eleven_flash_v2_5` as another low-latency option. Propose `eleven_v4_turbo`, subject to a server-side account/model and voice-access check. Documentation does not verify this account's availability, latency or quality. [Model selection](https://elevenlabs.io/docs/eleven-api/choosing-the-right-model).

Select `scribe_v2_realtime` for the next push-to-talk integration spike: its documented WebSocket supports PCM16 at 16 kHz, partial/committed transcripts, manual commit on release and single-use client tokens. Glide's PCM conversion approach fits that input shape; its AssemblyAI message protocol does not. Keep the API key on Maritime and issue only authorized short-lived client tokens. No automatic provider fallback. Start capture explicitly, stop on release/stop and discard late transcripts. No speech calls were made or credits spent. [Realtime STT API](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime).

## Next shared-context increment — not implemented

The current PostgreSQL store has owner-scoped sources, redlines and drafts, but no desktop sessions, explicit matters or durable conversational proposal versions. The webhook resolves the tester phone only within its authenticated Keiki request boundary. A desktop client must never submit that phone or receive the webhook/developer secret as its credential.

1. Add verified desktop sign-in and an immutable server-side user ID. Store the desktop session in Keychain. Choose enrollment before connecting real records; no identity provider was provisioned here.
2. Bind the verified identity to an existing iMessage owner through an explicitly confirmed, expiring single-use link. Store it in PostgreSQL. Preserve existing HMAC owner keys as legacy references; never compute an owner from desktop phone input. Test expiration, replay, revocation and duplicate claims.
3. Require explicit matter selection and check membership on every server read/write. Match original source bytes/hash within that matter, not filename alone. Converted PDF and a new DOCX remain distinct versions until explicitly related.
4. Persist exact versions/clause references, instructions, proposal versions, unresolved questions and output hashes in PostgreSQL. Associate a server-generated Keiki conversation with user/matter. The experimental session-ID adapter does not establish shared iMessage memory.
5. Route discussion through Maritime to Keiki. Its [Agents as models API](https://onkeiki.com/docs/agent-api) documents developer-key access and conversation storage. This inspection does not establish screenshot support or shared gateway/iMessage threads for the deployed Cleo agent. Verify both; use disclosed selected text if vision transport is unavailable.
6. Refine proposals against exact versions, revalidate before export, then reuse the DOCX/PDF writer. Verify cross-user/matter denial, source changes, late results and idempotent retry before deployment. Export separate files; in-editor changes require a supported integration and readback.

No meeting capture, negotiation or counterparty speech is included. Future private advice must remain private, with explicit instruction required for any spoken contribution.

## Verification boundary

The full product-spec journey remains pending: iMessage-to-desktop continuity, discussion, voice, selected-window context, proposal refinement and desktop dual-output export. This source preview is a preparatory slice. Deployed iMessage status is unchanged by this branch.

Checks on 31 October: 51 Node tests passed (49 baseline plus two new tests), TypeScript passed, four Swift state scenarios passed, and the packaged Swift → Node → DOCX read/recheck passed. Swift build and ad-hoc signing verification passed. After packaging the reader, native file selection displayed the expected synthetic contract and exact fingerprint. Picker cancellation preserved the source. Changing the saved fixture made recheck clear stale text; selecting a file with existing revisions produced the refusal. Restart began empty. These checks used only synthetic files.

The user requested Control–C. Their first physical-key test did not show the panel. A shortcut invocation was observed in the app log, but that alone does not establish a visible result. The updated build explicitly unhides the app, restores a minimized panel and orders it forward regardless of activation; closing the last window explicitly keeps the app running. It logs panel visibility/focus without document data. The rebuilt app passes the Swift state checks, packaged source read/recheck and signing verification, and was launched with its panel closed for another physical-key test. On 31 October, the user confirmed that physically pressing Control–C from another active app opened the closed panel in this updated build. The global shortcut is therefore verified by the user. Reopening through the app icon, minimized-window restoration and full-screen/other-display behavior remain unverified. The PR remains a draft. The full cross-channel acceptance journey is still future work.
