# Cleo native companion

Control-C opens an OpenAI voice conversation. Hover over a visible clause and speak. Cleo binds the visible text to that turn, waits for speech to finish, then can glide beside relevant wording, outline it, explain aloud and show a notepad with a short explanation or linked steps. Hovering during a voice session does not itself trigger an answer or mark. Stop or dismiss ends the microphone and connection. The menu-bar app remains available for the next shortcut.

OpenAI handles conversation and voice; no Qwen API key, ElevenLabs or AssemblyAI is needed. Selected Apache-2.0 Qwen Audio Agent modules handle turn correlation and background-result timing. See [sources, boundaries and verification](../docs/cleo-voice-upstream.md).

## Development setup

Requires macOS 14+ for screen capture, Swift 5.9+ and Node.js 24+. Run `npm ci` in this checkout. Put `OPENAI_API_KEY=...` in `.local/voice.env` with permissions `600`. This directory is ignored by Git; never include credentials in source or PRs.

```sh
npm run desktop:test
npm run desktop:build
open output/Cleo.app
```

The build embeds paths to this checkout and Node, not the key. This is a development app, not a portable installer. The native app starts a private Node child process for the official SDK; no local network server is opened.

Opening the app alone keeps the microphone off and currently retains the earlier local hover demo. Control-C or menu-bar sparkle → Show Cleo switches to voice. macOS requests microphone access on the first voice session. Screen Recording access is also needed to read the document. Failed screen access does not prevent general voice conversation.

The app is ad-hoc signed by default. A changed build can invalidate the previous screen grant even while its switch appears on. An installed Apple Development identity configured through `CLEO_CODESIGN_IDENTITY` provides stable signing; the build does not create certificates or change privacy settings. Control-C is reserved globally while Cleo runs, including Terminal. Quit Cleo to restore Terminal's normal interrupt.

## Data and behavior

During voice sessions, microphone audio and bounded visible OCR text go to OpenAI. Screen images stay in memory on the Mac. The notepad labels OpenAI/AI voice and the sharing boundary. The app does not save audio recordings or transcripts. Audition scripts intentionally save generated samples under ignored `output/voice-previews`.

The native side validates opaque snapshot/line IDs, current window position, image changes and fresh target OCR before marking. Scrolling, clicking or switching apps invalidates screen marks. Independent notes remain. OCR can misread or miss text; this is not browser accessibility-tree integration or authoritative document identity.

Voice tools can read, mark, show a note and perform a bounded read-only clause review. They cannot edit documents, sign, send messages or execute code. Review jobs survive speech interruptions but end with the session; they are not persistent Maritime work. The separate DOCX/iMessage backend is unchanged.

Notepads support concise text and up to four connected explanation steps. The older Drawing demo remains explicitly labelled as a sample. Generated freehand/3D explanations and precise alignment of strokes to spoken words are future work.

## Validation

`npm test`, `npm run typecheck`, `npm run lint`, `npm run desktop:test` and `npm run desktop:build` check local code. `node scripts/voice-preview.mjs marin cedar` makes paid, microphone-free auditions. `node scripts/voice-smoke.mjs --live` runs a paid synthetic clause/tool check with simulated native replies; neither proves the microphone or on-screen flow.

Native acceptance: open a synthetic agreement, press Control-C, approve microphone access yourself, hover over a clause and ask about it. Check that Cleo waits, points correctly, explains aloud and uses the notepad when useful. Interrupt, ask a follow-up, scroll during a reply, then stop and confirm the microphone indicator disappears. These device checks remain distinct from automated/provider checks.

The bot artwork is original. Public MIT Clicky mouse-tracking code and the historical Glide notice retain their licences. No proprietary recovered HeyClicky code, prompts or artwork are included.
