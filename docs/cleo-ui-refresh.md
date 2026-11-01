# Cleo UI refresh — 1 November 2026

Implemented from the approved StageShow study as a native SwiftUI companion and a CSS-only notepad refresh. The app remains native; no React runtime or npm UI dependency was added.

## Visible changes

- A 48px dark circular face with two quiet capsule eyes, alongside a 36px status pill and a small native dotted sphere. The existing gaze animation is retained.
- No buttons or sketchbook opener in the floating companion. The existing menu-bar Quit action remains available to end Cleo. Automatic sketchbook opening is unchanged.
- Listening, thinking and speaking receive the friendly “Cleo is …” wording. Connection, permission, paused and microphone-off states retain their existing messages. The raw state is also available to accessibility and text help.
- The dotted indicator is presentation only, pauses for inactive states, and respects Reduce Motion. It never controls speech or drawing timing.
- Softer paper, quieter dots, a serif heading and restrained green text in the notepad. The default window is 470 × 680 so its heading, square canvas and footer fit. Minimum size, close behavior and resizing remain unchanged.

The study's hard-coded centered labels and forced 36px label size were deliberately not transferred: they were tailored to one fixture and would override the existing arbitrary-sketch fitting and positioning. Label anchors, computed sizes, shapes, arrow routing and stroke geometry remain owned by the original renderer.

## Preserved behavior

Verified byte-identical to baseline commit `d5935db`: `book.mjs`, `canvas.mjs`, generated `renderer.js`, `SketchCanvas.swift`, `VoiceBridge.swift`, `VoiceScreen.swift`, `ScreenCompanion.swift`, `ScreenInk.swift`, `voice-runtime.mjs` and `voice-policy.mjs`. The build regenerated the renderer without changing its bytes.

No queue, speech synchronization, revision validation, interruption, persistence, OCR, screen marking or voice-tool changes. UI callback properties/wiring outside the view remain intact to avoid unrelated changes to the companion controller.

## Local verification and installation

- Swift compilation and certificate-signed staged build passed.
- 14 existing sketch, voice-runtime and turn-correlation tests passed, including retained follow-ups, collision/arrow layout and interrupted/stale drawing rejection.
- An offline native fixture using the production `NotepadPanel`, `SketchCanvas`, `BotPanel` and `BotView` passed: three initial objects remained after a fourth was appended. No microphone, provider call or real document was used. The complete native notepad capture includes the footer.
- The installed companion was inspected through accessibility and captured on screen: the face and status pill are present, with no opener/stop/close buttons. The live hover state correctly displayed “Here · mic off”.
- The update was installed at `output/Cleo.app`, retaining the bundle identifier and exactly the same designated signing requirement. Strict signature verification passed. The previous bundle is retained at ignored `output/Cleo-before-ui.app`. The normal executable is running.

Local proof artifacts are ignored under `output/ui-proof/`: core hashes, the offline native receipt, notepad screenshot and installed companion screenshot. No new natural microphone-to-voice journey was performed; the fixture does not replace the earlier user acceptance of that flow.

The other Cleo chat confirmed no overlapping work and supplied the current signing/install instructions. GitHub fetch and publication remain blocked by CLI authentication and connector access; no synchronization with current remote main, push, PR, merge or deployment is claimed.
