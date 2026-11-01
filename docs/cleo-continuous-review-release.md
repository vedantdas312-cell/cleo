# Cleo continuous review update — 1 November 2026

The requested flow is one continuous review: the user sends a document and questions in iMessage, receives a redlined Google review copy, opens that copy and summons Cleo to discuss it and make further tracked suggestions in the same Doc. The screen companion is no longer specified as explanation-only.

## Released

Backend code revision `204a958dd78b5dd5c4fad1244bb0a21a559a8730` was deployed to the existing personal Cleo Maritime instance in deployment `6cc9d894-007a-4666-96b6-eac1a7b772b0`. Maritime reported success and public health returned that exact revision. No new instance was created and no runtime credentials were changed.

The existing Keiki agent's nine webhook tools and prompt were updated and read back. Model, reasoning, history, feature and steering settings were preserved. The signed native build `df4b46431c15f797` was installed at the canonical `output/Cleo.app` path using the existing signing identity; the previous app remains in the ignored recoverable backups. Voice instructions and tools load from this checkout on the next session. There was no GitHub push or merge. Fetching verified personal repository `vdfrz/athena-hackathon` main failed because GitHub authentication was unavailable, so current remote alignment and a review PR remain outstanding.

## What failed in the observed session

Later screen reads succeeded, and the exact highlight was displayed during playback; the user confirmed it was accurate. A blanket claim of no screen access would be false. The first failed read did not retain a specific failure category, so its precise cause is unknown. The native reader also rejected windows containing over 80 OCR lines; it now returns a bounded window around the pointer and distinguishes permission denial, unreadable text, missing target and capture failure.

Two sketch submissions were rejected as invalid plans. The canvas opened successfully but no drawing was queued. The exact rejected geometry was not retained, so no individual bad field can be asserted retrospectively. A new diagram tool computes valid geometry from short nodes/links, and renderer failures now identify the offending element or field. Existing precise highlighting behavior is preserved.

No contract context was opened in that observed voice session. Unbound speech was not retroactively assigned to a matter. The new native identity reader obtains the actual browser document URL under the pointer, and the paired backend resolves it to the user's verified generated review copy. It does not infer identity from boilerplate or a URL quoted inside a contract.

## Review output changes

PDF extraction now retains paragraph spacing and bullets more faithfully. Explicit evidence-wrapper cover sheets and recognized page-edge navigation labels are omitted from the converted review copy, with a disclosure and original file retained. In-clause references are preserved. This is a bounded rule, not a general promise to remove all headers or footers.

Replacement wording can contain newlines: tracked line breaks in Word, paragraphs in Google Docs and distinct rendered lines in the comparison PDF. Flattening several numbered exhibit sections into a single paragraph is rejected. Google review copies retain detected heading styles and clause spacing, and duplicate conversion notices are avoided. These are text-based review copies, not original-layout replicas. The repaired private preview was visually inspected and its navigation clutter removed without changing its existing suggestion runs. The original failed Doc remains unchanged.

## Same-document editing

The paired desktop can read current proposed wording and submit a focused exact quote replacement to its selected, verified Google review copy. The backend uses native suggestion mode and the current revision. It verifies the resulting proposed wording and unchanged text when suggestions are rejected. Existing pending suggestions remain unresolved, including when the user revises a previously suggested phrase. Durable request IDs prevent duplicate retries; uncertain writes stop further edits pending inspection. No accept, reject, sign or delivery action is exposed through these screen tools.

## Verification and remaining limits

- All 111 automated tests, TypeScript checks, syntax checks and native presentation/audio checks passed.
- A private real Google Doc check changed sixty to thirty days, revised that pending suggestion to fourteen days, and added a separate paragraph. All three edits and duplicate-safe replays passed readback. The browser visibly showed the replacement and paragraph suggestion.
- Hosted checks passed for initial redlining, Word/PDF download checksums, iMessage-shaped context recall through the desktop bridge, a screen follow-up recorded back to the matter, a further tracked edit in the same Doc, unchanged unrelated text, duplicate-safe replay and rejection of unauthenticated requests. Synthetic source seeding bypassed real attachment intake; this was not a new iMessage or microphone walkthrough.
- The actual native speaker/canvas test completed three sketches, retained the initial drawing on a follow-up and recovered from an injected invalid plan. Native receipts showed visible, completed canvases. The model still used unnecessary setup sentences in this test, despite the brevity instructions; conversational polish is not claimed complete.
- The installed native app successfully read 77 screen lines without microphone use. macOS reported Accessibility permission off, so automatic browser identity was not verified. The user was asked to enable that specific permission. Explicit identification of the generated Google Doc link is available meanwhile. Screen reading and precise highlighting use the separate existing Screen Recording access.
- The user-led fresh document → iMessage redline → on-screen discussion/editing test is still the final product acceptance check. Structural verification and successful deployment do not establish professional legal-review quality.

Private contract artifacts, credentials and raw diagnostics remain under ignored local storage and are not included in this report or the deployment archive.
