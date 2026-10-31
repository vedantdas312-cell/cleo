# Cleo hover companion

Control-C summons a small floating bot that follows the mouse using Clicky’s adapted native tracking timer. Pause your mouse over visible text for about 600 ms: Cleo reads a bounded area around the cursor locally, glides beside the nearest text line and draws a mint outline. There is no selection button, drag selection, notch or Word source-inspection window.

Moving the pointer to another passage, scrolling, switching apps or changing the observed pixels invalidates the mark. The notepad retains earlier text but labels it stale. Its Drawing demo is an original, rotatable block diagram, not an AI-generated explanation. The microphone stays off. This increment does not interpret requests, edit Google Docs, generate redlines or call Keiki, Maritime, AssemblyAI or another provider.

## Build and run

Requires macOS 14+ for screen capture, Swift 5.9+ and Node.js 24+ for the build script. The app itself runs natively without Node or npm libraries. Apple Command Line Tools suffice.

```sh
npm run desktop:test
npm run desktop:build
open output/Cleo.app
```

Allow Cleo in System Settings → Privacy & Security → Screen Recording when macOS requests it, then reopen Cleo. The app is ad-hoc signed for development, not notarized or packaged as an installer. It retains its existing bundle identifier to preserve shortcut/permission identity. Rebuilding with ad-hoc signing can leave an old permission switch on while the new app lacks access; refresh Cleo’s switch after the final build and reopen it. For repeat development builds, set `CLEO_CODESIGN_IDENTITY` to an installed Apple Development signing identity. The build does not create a certificate or alter privacy settings.

Use the menu-bar sparkle → Show Cleo if the hotkey is occupied. Control-C is reserved globally while the app runs, including in Terminal. Quit Cleo to restore the normal Terminal interrupt. Stop pauses hover capture; Control-C resumes. Close hides the bot and notepad and stops capture. Opening the notepad is optional and does not select a document.

## Screen data and limitations

Capture runs only while the summoned companion is active. ScreenCaptureKit excludes Cleo's own windows and the cursor. A crop of at most 760 × 300 screen points is clipped to the window beneath the pointer and the current display. Apple Vision recognizes text on-device. Images remain in memory, with no disk persistence or network upload. No microphone permission is requested. Screen text is an observation, never document identity or permission to edit.

The nearest OCR line must be within 10 horizontal and 8 vertical points of the cursor. Recognition can fail or misread text. This is geometric hover targeting, not semantic clause understanding or browser accessibility-tree integration. A small grayscale image signature is checked every 750 ms while a target exists; this conservative heuristic can clear marks on animations and cannot guarantee detection of every tiny text edit. Scroll, click, app and window changes provide additional invalidation. Independent notepad content remains available.

## Checks

`npm run desktop:test` runs executable Swift assertions for multiple-display coordinate conversion, cursor-to-line matching, high-level overlay filtering and menu occlusion, rejection of stale capture results, real Vision recognition of a synthetic text image, and changed-image detection. CI also builds and verifies the app signature. The backend's DOCX CLI remains separate and retains its Node tests.

Native acceptance requires a real desktop: summon from another app, hover over a synthetic passage without selecting it, confirm the mark and bot arrive at that line, move to another line, scroll and verify the old mark clears. Open the notepad, rotate the sample drawing, close and summon again. Check screen-permission denial and resume after granting access. Automated OCR checks do not establish this end-to-end behavior.

## Provenance

The bot artwork and presentation are Cleo code. Mouse sampling adapts the MIT-licensed public Clicky timer, with its notice retained in the repository and app. See [upstream inspection and hover diagnosis](../docs/cleo-hover-upstream.md). HeyClicky's observable behavior informed the requirements; no decompiled code, prompts, assets or proprietary drawing engine were imported. The earlier Word inspector and selection overlay have been removed. The historical Glide MIT notice remains in `ThirdParty/Glide-LICENSE` and the built app; the [earlier inspection record](../docs/cleo-desktop-source-slice.md) describes that retired shell and the broader integration plan.
