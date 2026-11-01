# Cleo desktop development

Use Node 24 and the existing feature branch. The installed app is always
`output/Cleo.app`, with bundle ID `dev.vdfrz.cleo.source-preview` and the Apple
Development identity in ignored `.local/desktop-signing.json`.

## Editing and launching

- Voice policy, runtime and legal guidance: edit, then start a new voice session
  with Control-C. These files are read from the workspace; no native build is
  necessary.
- Sketchbook HTML/CSS/JavaScript: run `npm run notepad:build`, then
  `npm run desktop:launch` to reload the local renderer.
- Swift/native changes: run `npm run desktop:dev`. It compiles and signs a
  separate staged bundle, verifies it, checks that its designated signing
  requirement exactly matches the installed app, stops only that canonical
  executable, backs up the old app, installs, registers and launches the new one.
- `npm run desktop:build` installs without launching. Add `-- --stage-only` to
  build and verify without touching the installed/running app.
- `npm run desktop:permissions` independently launches the installed app using
  LaunchServices. It checks existing grants, captures an actual screen image
  locally and two seconds of microphone samples, then exits. It saves only
  dimensions/counts, build identity and process ancestry to
  `.local/desktop-permission-check.json`; no audio, screenshot or network upload.
  It requests no new grants and fails if either capture is unavailable.

The canonical path, bundle ID and signing requirement must remain consistent.
There is no ad-hoc signing fallback, alternate output app name, TCC reset,
keychain modification or global LaunchServices reset in these commands. Existing
duplicate bundles with the same identifier are unregistered and moved into
`.local/desktop-backups/*.app.disabled`. They remain recoverable by moving a
chosen backup back to the canonical path after quitting Cleo. The separate UI
fixture has its own identifier and is left alone.

The native shell still depends on the Node executable and workspace recorded in
its Info.plist. Moving either requires a new signed native build. Signing
configuration and credentials remain local and ignored.

## Voice/sketch diagnosis

At startup, the normal sidecar asks the running native app to probe its loaded
sketch renderer. A real canvas read determines `ready` or `unavailable`; older
apps report `unknown`. The model still checks tool receipts when drawing.

`.local/voice-diagnostics.jsonl` records the provider's exposed tool names,
native capability status/build, tool calls, categorized native failures,
object counts and microphone levels. It does not retain spoken text, screen
text, drawing labels, audio or credentials. Native logs identify the bundle,
workspace and Node executable. The current diagnostics file is bounded to 1 MB;
four prior sessions are retained as `voice-diagnostics.1.jsonl` through `.4.jsonl`
so reconnecting does not erase the failing session. These contain no user audio,
screen text or drawing labels.

A successful `read_notepad` proves the canvas can be read, not that a sketch was
queued or drawn. A successful `sketch_notepad` receipt means queued for playback.
Actual speaker playback starts drawing; a subsequent canvas read establishes
completed objects. A mark/screen error is separate from sketch availability.

The old clause-explanation guidance described visuals as a future capability,
and its voice boundary ambiguously called the notepad read-only. The original
Cleo workflow and voice boundary now describe the actual drawing tools while
preserving read-only document access and iMessage limitations. Its manifest
hash is updated; imported vendor references and licenses are unchanged.

## November 1 investigation evidence

### Follow-up: speech-aligned marks and changing clauses

The user clarified that precise highlighting worked, but arrived silently before
the explanation. Native marking now returns a `ready_for_speech` receipt after
validating the exact text; nothing is drawn until speaker playback starts. The
target is then revalidated through the same window/frame/OCR checks. Interrupting
or changing the page discards pending marks. No marking geometry or phrase
matching was loosened. A device check with actual Marin PCM playback confirmed
`silentBeforeSpeech: true` and `displayedDuringSpeech: true`.

The user's second-clause drawing failure was not reproduced by the initial
three-turn native run: the first diagram, its follow-up, and a different clause
all completed. Detailed diagnostics from the user's failed session had already
been overwritten by a reconnect, so its exact rejection remains unconfirmed.
Drawing validation now returns a categorized, recoverable rejection with the
actual canvas revision. Policy asks for one corrected plan, retains an existing
same-clause sketch, and uses a fresh diagram for a different clause. A rejected
plan does not destroy the previous completed drawing. Diagnostics now retain
four prior sessions to preserve future failure evidence.

The deliberate-rejection run exposed a further renderer stall: the corrected
plan began but no object completed. Animation progress now has a monotonic timer
fallback when WebKit does not deliver a frame, with duplicate callbacks cancelled.
A renderer regression test with all animation frames suppressed completes. The
final native Marin run passed all three turns (7, 9, then 7 completed objects),
including a deliberately invalid plan followed by a successful corrected plan.
This verifies synthetic recovery; the user's exact original error remains unknown.
All 80 Node tests, TypeScript and syntax checks passed; native presentation checks
and the signed shell build passed during this change.

The `--notepad-live-check` acceptance script also supports a local
`.local/notepad-multiclause-check` marker (or direct script `--multiclause`) to
advance speech epochs between three synthetic requests and deliberately reject
the first new-clause plan. This tests recovery, not a reproduction of the user's
unknown error. Remove the marker after the run. The separate timing check uses
`--pointing-live-check --speech-mark-check` and reads local 24 kHz mono PCM from
`.local/speech-mark-check.pcm`; no microphone is used in either scripted test.

An initial timing fixture passed too much audio in one buffer; its generic
failure label incorrectly said screen access was needed. Audio is now supplied
in production-sized chunks, and generic pointing failures no longer claim a
permission problem. The old blanket “toggle off and on” advice was removed.
The installed app's real screen and microphone captures passed independently.

### Follow-up: progress labels and passive hovering

The user confirmed drawings appeared, but the companion said “listening” during
tool work and spoke internal “queued” status. The retired mic-off hover demo also
kept following and circling text without a spoken request.

The automatic cursor tracker and its read/point/watch path are removed. Opening
or reopening Cleo now parks it without capturing or marking a document. A real
spoken request still uses the existing precise native marking path. The bot
returns to its parked position when the complete reply is ready to listen again.

The sidecar now distinguishes an intermediate spoken preamble from the end of a
complete tool/reply turn. Native playback takes precedence over delayed provider
status updates. The existing status pill displays “Opening the sketchbook” and
“Sketching”; trusted renderer events keep drawing status active until completion
or interruption. The voice policy asks for natural explanations rather than
announcing that a drawing is queued. There are no new panels or manual openers.

Verification: 78 Node tests, TypeScript, syntax checks, native presentation/audio
checks and a changed signed build passed. A live scripted native run completed
4 then 6 objects while preserving its first drawing; native logs showed both new
progress labels and the spoken transcript contained no “queued” wording. The
new signed build independently captured real microphone samples and a real
2880-by-1800 screen image with the existing grants. Scripted device evidence is
distinct from the user's next natural voice interaction.

### Earlier capability and signing checks

The original installed app, independently launched with `open`, completed the
synthetic two-turn native sketch check (7 then 9 objects, previous objects
retained). This exercises native drawing and speaker playback, not spoken input.
The normal independently launched app then captured microphone samples and
successfully read screen context and the canvas during the user's retry. Both
sketch tools were present in the provider session. This rules out a blanket
missing drawing implementation; it does not by itself prove the original
spoken failure is fixed.

The user's subsequent spoken request queued a seven-object sketch successfully.
Visible completion still requires the user's observation; a tool receipt alone
is not visual acceptance. Marking attempts in that session returned errors, so
successful screen reading should not be reported as successful highlighting.

The changed signed build `6797b62ade2b9393` was then installed at the same path
with the exact same designated requirement. The independent permission check
reported parent PID 1, authorized microphone and screen access, 95,728 microphone
bytes and an actual 2880-by-1800 capture. Both captures passed without any grant
request or reset. Its normal voice startup subsequently reported native sketch
`ready` with the same build ID, and the provider exposed both sketch tools.
Only the canonical app remains registered under the product identifier; three
old duplicate apps were preserved as disabled backups. This verifies this
update on this Mac, not every future macOS update or certificate change.

Validation: 77 Node tests, TypeScript, JavaScript/shell syntax checks, native
presentation/Vision/audio checks and strict signing verification passed. After
the original workflow text and manifest were corrected, the 12 focused legal
library/voice tests passed again. Explicit ad-hoc-signing and alternate-app-name
build attempts failed before changing the installed binary. The accepted visual
styling, sketch renderer and precise mark geometry were not changed.

Remote owner is configured as `vdfrz/athena-hackathon`; GitHub CLI authentication
failed and the connector returned 404. Latest remote main/default-branch state
could not be verified or fetched. Changes remain local on the feature branch;
no push, pull request, merge or deployment is claimed.
