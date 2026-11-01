# Cleo voice sources and boundaries

Chosen stack: OpenAI Realtime Agents SDK for microphone conversation, native OpenAI speech and function calls; selected Qwen Audio Agent lifecycle modules for turn correlation and background-result timing. No Qwen service credential, ElevenLabs integration or custom voice-provider adapter is required.

## Imported source

Qwen Audio Agent is pinned to `b648b5e116822f0265a72835890606318e08d9c6` from https://github.com/QwenAudio/qwen-audio-agent. These files are copied unchanged into `src/vendor/qwen-audio-agent`:

- `server/src/voice/turn-correlation.mjs`
- `server/src/voice/realtime-turn-state.mjs`
- `server/src/voice/announcement/announcement-window.mjs`

The upstream Apache-2.0 LICENSE and NOTICE are retained alongside them. `src/voice-policy.mjs` adapts the behavior in `config/frontend-agent/PROMPT.md` and result/progress instructions in `server/src/frontend/frontend-tools.mjs` into English for Cleo: natural speech, no filler, truthful accepted/progress/completed states, correct continuation of existing work, explicit cancellation and no reading internal IDs aloud. Cleo adds contract-context and native visual-tool rules, omits unrelated tools and keeps voice activation explicit.

The OpenAI Agents SDK is pinned in package-lock.json, licensed MIT, and obtained from its official npm package. Provider authentication and audio protocol use the official SDK. Cleo supplies native microphone/playback I/O and its own bounded presentation tools.

## Intended interaction

Control-C explicitly opens a conversation. Hover silently identifies a candidate clause. Speech start binds its screen context to the turn. At end of speech Cleo answers, glides to fresh visible wording, and uses a notepad where useful. Follow-ups retain the topic despite pointer drift. Interruption stops reply audio and pending marks; separately accepted work survives until explicitly cancelled. Results wait until both speech and local audio playback are quiet.

This integration does not import the Qwen desktop UI, wake-word listener, shell/coding agents, user memories, scheduled tasks, arbitrary MCP servers or unrelated tools. No proprietary recovered HeyClicky source or prompts are imported. Its observed speech/drawing coordination informs the product requirements only.

## Verification

On 1 November 2026, all 66 Node tests, TypeScript checks, JavaScript syntax checks, native Swift build and presentation checks passed. Lifecycle tests cover speech/playback gating, interrupted-response rejection, tool continuation, accepted-review cancellation/deduplication and closed-session cleanup.

Live OpenAI `gpt-realtime-2.1` sessions generated Marin and Cedar auditions. `node scripts/voice-smoke.mjs --live` exercised the official SDK's actual model/tool loop against a synthetic clause: `refresh_screen`, `mark_passage`, `show_notepad`, then 10.7 seconds of generated audio. Native tool receipts were simulated; this does not establish microphone, speaker, interruption or visible UI behavior.

The Mac voice build compiles and is installed locally. Device microphone and complete hover/speak/mark/notepad acceptance remain pending. Screen Recording access was rejected after the changed ad-hoc signature. GitHub publication is blocked: the CLI returned 401 and the connector could not access `vdfrz/athena-hackathon`. No voice PR, merge or deployment is claimed.

The first device attempt failed with Apple VoiceProcessingIO error `-10875`: client-side input/output formats did not match. The mixer-to-output connection now explicitly uses the input's voice-processing format; the mixer converts the model's 24 kHz playback separately. On 1 November, the installed corrected app reached `Listening · mic on`, and its native log confirmed 48 kHz input/output with voice processing enabled. This verifies hardware startup; a heard conversational reply and the screen flow still require user acceptance. Audio-start errors now include an error code and log only the domain/code, never speech or credentials.

### Silent microphone conversion (1 November)

The next device check found nonzero sound in the native input tap but all-zero PCM delivered to OpenAI. A synthetic 5.0-channel fixture reproduced the cause: Apple's automatic multichannel-to-mono conversion selected the centre channel (index 2), while the microphone signal was in channel 0. `MicrophonePCM` now selects channel 0 explicitly. Regression checks exercise real AVAudioConverter processing at 44.1/48 kHz with both interleaved and separate channel buffers, verifying signal amplitude and stream duration.

After installing this fix, the live native session forwarded nonzero microphone samples, OpenAI emitted speech-start/stop and committed-turn events, a response completed with audio, and the bot displayed `Cleo speaking`. Audible speaker acceptance and the complete screen flow are still separate checks. Diagnostic files record only numeric levels/counts and allowlisted event names, never audio or transcripts; `.local/voice-diagnostics.jsonl` is owner-readable, capped at 1 MB and replaced each session.

The user subsequently confirmed hearing Cleo's reply. The basic microphone → OpenAI → speaker loop is therefore user-verified. Cleo reported that it could not see the screen; Screen Recording permission and screen-tool acceptance remain unresolved.

Cross-checked the public MIT Clicky implementation at the existing pinned commit: [BuddyAudioConversionSupport.swift](https://github.com/farzaa/clicky/blob/e71105ce091d71dff4d89cf5d8d37ea1df460961/leanring-buddy/BuddyAudioConversionSupport.swift) builds its converter from each incoming buffer's format, and [BuddyDictationManager.swift](https://github.com/farzaa/clicky/blob/e71105ce091d71dff4d89cf5d8d37ea1df460961/leanring-buddy/BuddyDictationManager.swift) installs a microphone tap before starting its engine. That capture setup does not enable VoiceProcessingIO as Cleo does. No additional upstream code was copied for this fix. The supplied REA report covers speech/drawing timing but does not provide a complete recovered native microphone implementation.

## Runtime boundaries

### Persistent spoken sketchbook and exact passages (1 November, installed locally)

The Passage/Explanation panels and canned SketchDemo are retired. The only notepad content is the
paper canvas, with a visible native close button. Closing pauses unfinished strokes; completed
objects survive closing, reopening and subsequent spoken turns within the running app.

The renderer is original Cleo code. The supplied HeyClicky REA report's sections 2.3–2.5 inform
incremental drawing, speech pacing and stable hand-drawn paths. The public MIT Clicky
`OverlayWindow.swift` at the pinned commit was re-read for navigation/following separation and
screen coordinate transforms. Its README explicitly distinguishes this old open-source app
from the newer private HeyClicky implementation. No recovered proprietary code was imported.

The model submits a revision-checked append/replace plan, never executable code. Layout fits
labels inside boxes, separates overlapping nodes, preserves existing nodes, and connects node
edges with paths checked against intervening text boxes. Freehand strokes crossing boxes are
rejected. At most 16 incoming objects and 48 retained objects are allowed. Interruptions discard
queued/unfinished marks; stale animation callbacks cannot restore them. The local page has no
network access under its content security policy.

`mark_passage` requires verbatim wording. Fresh Vision recognition uses
`VNRecognizedText.boundingBox(for:)` to locate each fragment, including sentences wrapping across
up to six neighboring lines. Whitespace can vary across line breaks; wording and punctuation
must match. Missing, repeated, disjoint or oversized targets are rejected. Window identity,
image freshness and line-position checks remain. A running frame check clears marks if the
screen changes after placement; the independent sketchbook remains. Older native builds cannot
fulfill exact-phrase requests and no longer substitute a whole-line box.

Short phrases support translucent yellow highlighting, circles and underlines. Whole sentences
support `selection`: a faint mint tint and dashed frame that grows from the upper-left with a
small moving drag marker. It does not dim the surrounding desktop or intercept mouse clicks.
This original native implementation follows the observed `frame` behavior documented around
line 207 of the supplied `decompiled/javascript/clicky-draw-pieces.js`; `spotlight` at line 636
is a separate effect and is not used. No recovered implementation code was copied.

Device evidence: the staged app ran real OpenAI replies through the native speaker and actual
WKWebView, drew a notice timeline, then added a red payment annotation while preserving the
original objects. The latest inspected run retained seven original objects and ended with ten.
The screenshot at `output/notepad-proof/live-followup.png` shows labels inside their boxes and
connectors routed around the labels. This fixture run uses neither microphone nor screen capture;
it does not prove the complete live hover/speak flow. A final native sketch run also confirmed
automatic window visibility on both turns, retaining six objects and ending with eight. The user
accepted the sketch design. Separate phrase tests use real Vision OCR, including missing,
repeated and cross-line matches. The native `--pointing-live-check` uses a separate
`--document-fixture` window, real ScreenCaptureKit and the production marking path, without any
API call. The user confirmed a tight yellow mark around “thirty days,” then confirmed the
selection frame around the complete three-line sentence with the heading/footer excluded.
The latter run used `--sentence-selection-check`; its native receipt names line IDs 3, 4 and 5.
The test waits for its example window to be in front; an occluded fixture is not treated as a
target. Computer Use cannot operate Codex itself, so the user minimized the covering chat.

All 75 Node tests, TypeScript, JavaScript syntax checks, Swift compilation, real Vision matching
and native audio conversion checks passed. Separate live model/tool tests selected the correct
exact-phrase highlight and full-sentence selection, loaded legal guidance and queued a sketch.
Their spoken responses were 36 and 49 words respectively. Those provider tests simulate native
receipts; the native device tests above establish the actual rendering separately.

`node scripts/build-notepad.mjs` regenerates the local renderer bundle. Renderer/prompt edits
need a reload or new session, not a new native signature. Native builds optionally read the
ignored `.local/desktop-signing.json` containing an installed identity hash; once configured,
missing identities or an attempted ad-hoc override stop the build before replacing Cleo.
Xcode 26.6 and a free Personal Team Apple Development identity are configured. The original
certificate lacked its private key; a separate user-password-protected Cleo keychain and Xcode
automatic signing produced a valid identity. The original default login keychain was restored
after setup; existing keychains were not reset. No paid membership was purchased.
The final app at `output/Cleo.app` is certificate-signed. Verification compared different
code hashes with an identical designated requirement, then successfully captured and marked
the real three-line sentence after further signed updates without refreshing Screen Recording.
This verifies this Mac's update path, not a guarantee against expiry, key loss or OS privacy
changes. Local signing configuration and all credentials stay ignored. GitHub synchronization
and publication remain blocked by expired CLI authentication and connector repository access.

### Concise legal explanations and precise marks (1 November)

The user confirmed working voice and screen outlines, while reporting verbose speech, missing notepad use and occasional oversized circles. The voice policy now leads with a short answer, calls for a notepad on initial clause explanations, avoids spoken preambles for quick tools, and distinguishes wording, practical effects and proposed changes. It targets 20–40 spoken words unless more depth is requested.

Desktop voice now exposes `list_review_skills` and `get_review_skill` from the existing allowlisted, SHA-256-verified legal library with voice-specific capability boundaries. Background excerpt review always loads `cleo-contract-risk-review`, optionally supplemented by up to two selected specialist references. It does not invent a represented party or silently review the entire captured window.

Live Keiki inspection confirmed Cleo's instruction text matches `config/cleo-instructions.md` and both skill tools are enabled. Calls to the registered Maritime endpoints using Cleo's agent webhook credential returned HTTP 200, a 115-entry catalog and the risk-review reference. An older local verification script used the developer-management credential and received 401; those are different credentials. No Keiki configuration was changed and no iMessage was sent.

The oversized mark came from unioning all requested line bounds, including distant text. Native validation now accepts only compact neighboring lines within bounded screen area, then draws each line separately. Underlining is also supported. Geometry regressions cover separate columns, distant footers, oversized OCR regions, duplicates and external-display origins. The currently installed binary is deliberately preserved; the runtime limits that older renderer to one line per mark. The updated native app is staged at `output/Cleo-next.app`, not installed over `output/Cleo.app`. Its actual device rendering still needs acceptance after stable signing is configured.

All 70 Node tests, TypeScript and syntax checks, Swift compilation, real Vision OCR checks and native audio conversion regressions passed. A live synthetic Realtime test with the final prompt retrieved legal guidance, called `mark_passage` and `show_notepad`, and generated a 34-word, 11.1-second answer without a preamble. Native receipts were simulated, so this is provider/prompt validation, not a new device acceptance result. Earlier prompt versions produced 58/64 words including preambles; one test timed out. The final harness supplies screen context before the question, matching the app's speech-start capture flow.

Prompt/runtime/reference changes require a new voice session, not a native rebuild or permission reset. No valid signing identity was installed at inspection time. Free Xcode Personal Team development signing is available without paid enrollment; the user must sign into their own Apple Account. No certificate was created, privacy grant reset or paid membership purchased. GitHub authentication still blocks synchronization/publication of the local voice branch; no push, PR, merge or deployment is claimed.

- The native app owns capture, OCR, coordinates, microphone I/O, speaker playback and windows. A child Node process communicates through private stdin/stdout pipes; no local network listener is opened.
- The official OpenAI SDK owns the Realtime connection, tool invocation and audio protocol. Current voice is Marin. Qwen's imported modules own turn correlation and the announcement window; Cleo adds a bounded result queue and native playback receipts.
- The microphone starts only after an explicit Control-C/menu action and a configured connection. Stop, dismiss, process failure and the ten-minute session limit end it. Speech interruption stops output while the microphone remains available for the next turn.
- At speech start, Cleo reads the visible window under the pointer, excluding its own windows and cursor. At most 80 OCR lines (each truncated to 1,000 characters) are sent as text to OpenAI. Images stay in local memory. Native marking rechecks window identity, image signature and target text/bounds; the model never chooses raw coordinates.
- The notepad is a persistent SVG sketchbook in a local WKWebView. `read_notepad` opens it automatically; `sketch_notepad` queues bounded labels, boxes, ellipses, arrows and strokes. Native speaker start releases the sketch and actual generated audio duration paces remaining objects. This is response-level pacing, not phoneme/word alignment. 3D animation is not implemented. No model-generated HTML or JavaScript is executed.
- Longer reviews use OpenAI Responses (`gpt-4.1`, `store:false`) on the existing excerpt, with a 60-second timeout. Up to eight session-local jobs can be accepted. They are not persistent Maritime jobs: ending the voice session cancels outstanding work. Keiki/iMessage and document editing remain separate.
- Credentials come from ignored, owner-readable `.local/voice.env`, or `CLEO_VOICE_ENV` for standalone scripts. They are never embedded in the app or Git. Sensitive SDK logging and provider error details are suppressed. This development app requires its checkout, dependencies and configured Node executable to remain in place.
