# Cursor tracking and the silent hover failure

## Verified public sources (31 October 2026)

- [farzaa/clicky](https://github.com/farzaa/clicky/tree/e71105ce091d71dff4d89cf5d8d37ea1df460961), commit `e71105ce091d71dff4d89cf5d8d37ea1df460961`. Its MIT licence is copyright 2026 Farza. The README explicitly says this is the older open-source code and newer HeyClicky work is private.
- [shujanshaikh/glide](https://github.com/shujanshaikh/glide/tree/b2914f19b758b63927fcd6430fcffddeed6f171e), commit `b2914f19b758b63927fcd6430fcffddeed6f171e`. Its MIT licence is copyright 2026 Shujan Shaikh.

Inspected Clicky's `leanring-buddy/OverlayWindow.swift`, `CompanionScreenCaptureUtility.swift`, README and LICENSE, plus Glide's `apps/macos/Glide/OverlayWindow.swift` and LICENSE. Both overlays sample `NSEvent.mouseLocation` with a 16 ms native timer; both convert global AppKit points to per-screen coordinates. Their navigation mode suspends cursor following while pointing. They are not a drop-in implementation of Cleo's hover-to-OCR behavior. Clicky's capture utility calls ScreenCaptureKit directly and excludes its own windows.

## Reused code

`CursorTracker.swift` adapts Clicky's `BlueCursorView.startTrackingCursor` timer and mouse sampling (OverlayWindow.swift lines 411–441). It exposes a lifecycle-owned callback, runs in common run-loop modes, and is stopped when Cleo pauses or closes. The Clicky MIT notice is retained in `desktop/ThirdParty/Clicky-LICENSE` and copied into the app. Glide was inspected as a comparison; its existing historical notice remains. No proprietary recovered HeyClicky source, prompts, branding, media or network client was imported. Cleo's bot artwork, native follow interpolation, OCR matching, window filtering, screen ink and notepad remain Cleo code.

## Observed failure and fix

The running build reported `Surface blocked by window layer 1000` followed by `No hover surface found`. Later observations also showed a layer `2147483630`. The resolver stopped at the first nonzero-layer window, including full-display cursor overlays, so it never reached the document or capture permission path. A follow-up live check found additional HeyClicky layers 27 and 26 and a Dock layer 20, which the initial high-level filter still rejected. The resolver now selects the frontmost layer-zero app window as a crop boundary, skipping other window levels. OCR reads the composited display, so visible menus or overlays remain visible in the capture; it does not read hidden backing-window content. Regression fixtures cover both overlay ranges, menu presence and an off-window cursor.

A second issue was visible in the same session: System Settings showed Cleo enabled, while Core Graphics preflight returned false after a development rebuild. The installed app is ad-hoc signed and its designated requirement contains the build's code hash. No valid code-signing identity was installed. Apple DTS confirms that ad-hoc identity changes invalidate previous capture grants: [ScreenCaptureKit permissions lost after every build](https://developer.apple.com/forums/thread/819406).

Cleo now checks ScreenCaptureKit access when summoned, before target lookup, and displays a failure instead of silently doing nothing. It no longer uses the preflight flag as the sole gate. The build accepts `CLEO_CODESIGN_IDENTITY` for an existing Apple Development identity; absent one, it reports that changed development builds may need permission refreshed. It never changes macOS privacy settings itself or weakens signing requirements to preserve permission.
