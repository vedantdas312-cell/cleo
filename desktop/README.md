# Cleo native companion

Control-C opens an OpenAI voice conversation. Hover over a visible clause and speak. Cleo binds the visible text to that turn, waits for speech to finish, then can glide beside relevant wording, outline it, explain aloud and show a notepad with a short explanation or linked steps. Hovering during a voice session does not itself trigger an answer or mark. Quit Cleo from its menu to end the microphone and connection.

OpenAI handles conversation and voice; no Qwen API key, ElevenLabs or AssemblyAI is needed. Selected Apache-2.0 Qwen Audio Agent modules handle turn correlation and background-result timing. See [sources, boundaries and verification](../docs/cleo-voice-upstream.md).

## Development setup

Requires macOS 14+ for screen capture, Swift 5.9+ and Node.js 24+. Run `npm ci` in this checkout. Put `OPENAI_API_KEY=...` in `.local/voice.env` with permissions `600`. This directory is ignored by Git; never include credentials in source or PRs.

```sh
npm run desktop:test
npm run desktop:dev
```

The build embeds paths to this checkout and Node, not the key. This is a development app, not a portable installer. The native app starts a private Node child process for the official SDK; no local network server is opened.

Opening the app keeps the microphone off and parks Cleo at the bottom-left of the screen. Idle cursor movement never reads, follows or marks text. Control-C or menu-bar sparkle → Show Cleo switches to voice. macOS requests microphone access on the first voice session. Screen Recording access is also needed to read the document. Failed screen access does not prevent general voice conversation.

The build requires the stable Apple Development identity configured in ignored `.local/desktop-signing.json`. It refuses ad-hoc signing or a changed signing requirement, preserves a recoverable backup and installs only at `output/Cleo.app`; it never changes privacy grants. See the [development workflow](../docs/cleo-desktop-development.md). Control-C is reserved globally while Cleo runs, including Terminal. Quit Cleo to restore Terminal's normal interrupt.

The voice prompt (`src/voice-policy.mjs`), Node runtime and legal references load from the workspace at the start of each voice session. Changing them does **not** rebuild or re-sign the native app. End the current session and summon Cleo again to load changes. Native Swift changes do need a new signed build. Use `npm run desktop:build -- --stage-only` to verify a staged build without replacing or restarting the working app. Alternate app names are rejected.

Local development does not require paid Apple Developer Program enrollment. A free Apple Account signed into Xcode provides a Personal Team; Xcode manages its development certificates. Configure `CLEO_CODESIGN_IDENTITY` with the installed Apple Development identity, retaining the bundle ID and install path. Changing from ad-hoc to certificate signing can require one new permission grant; certificate renewal or identity changes can still affect grants. Developer ID/notarization for distribution is a separate paid-program concern. See [Apple account options](https://developer.apple.com/help/account/basics/about-your-developer-account/) and [Apple's explanation of ad-hoc screen-permission resets](https://developer.apple.com/forums/thread/819406).

## Data and behavior

During voice sessions, microphone audio and bounded visible OCR text go to OpenAI. Screen images stay in memory on the Mac. The app does not save audio recordings. With shared contract context configured and a contract explicitly selected, completed user speech transcriptions are persisted to that private contract context. Unbound speech is not saved. See [shared context setup and boundaries](../docs/cleo-shared-memory.md). Audition scripts intentionally save generated samples under ignored `output/voice-previews`.

The native side validates opaque snapshot/line IDs, current window position, image changes and fresh target OCR before preparing a mark. The mark remains invisible until Cleo's actual speaker playback starts; it is revalidated before appearing during the explanation. Scrolling, clicking, switching apps or interrupting discards pending marks. Independent notes remain. OCR can misread or miss text. With macOS Accessibility permission, a separate reader obtains the exact Google Doc URL from the browser web area under the pointer; the backend must resolve it to this paired user’s verified review copy. It never selects a contract from OCR or quoted links. Without that permission, explicitly identify the Doc link once.

Voice tools can read, mark, draw and perform a bounded clause review. With the updated paired backend, read_google_doc and suggest_google_doc make explicitly requested tracked suggestions in the same verified Google review copy. They check the revision, exact quote, proposed text and unchanged rejection baseline. They cannot accept suggestions, sign, send messages or execute code. Review jobs survive speech interruptions but end with the session; they are not persistent Maritime work. A separately authenticated context bridge connects recorded contract discussion with the DOCX/iMessage backend when both surfaces use the same configured service. The hosted service and local pairing were updated on 1 November 2026; a new voice session loads the shared instructions. The actual microphone walkthrough with the user’s contract remains pending.

The voice agent now searches and reads the same 115-entry hash-verified legal workflow library as the document backend. It loads applicable guidance rather than putting every workflow into the system prompt. Deeper reviews use the risk-review workflow plus up to two chosen specialist references and only the selected excerpt. References do not provide current-law verification; actual document edits use the separate verified editing tools.

The default clause-explanation flow is guidance → precise mark → sketchbook → 20–40 spoken words, then listening. This is model policy, not a guaranteed word-count limit. Short phrases receive an exact highlight; wrapped sentences receive a faint tint and dashed frame, and circle/underline remain available on request. Stale, ambiguous and oversized targets are rejected rather than broadened.

The sketchbook opens automatically for a visual explanation and retains completed objects across follow-ups. The status pill shows “Opening the sketchbook”, then “Sketching”. Renderer lifecycle events keep that status active while the drawing completes, even if speech finishes first. A spoken preamble ending does not return the UI to listening while tools are still running. Interruption cancels unfinished strokes and retains completed ones. The companion returns to its parked position when ready to listen again. The preferred sketch_diagram tool compiles short nodes and links into valid geometry. Custom drawing remains available; rejected plans return specific recovery guidance.

## Validation

`npm test`, `npm run typecheck`, `npm run lint`, `npm run desktop:test` and `npm run desktop:build` check local code. `node scripts/voice-preview.mjs marin cedar` makes paid, microphone-free auditions. `node scripts/voice-smoke.mjs --live` runs a paid synthetic clause/tool check with simulated native replies; neither proves the microphone or on-screen flow.

Native acceptance: open a synthetic agreement, press Control-C, approve microphone access yourself, hover over a clause and ask about it. Check that Cleo waits, points correctly, explains aloud and uses the notepad when useful. Interrupt, ask a follow-up, scroll during a reply, then stop and confirm the microphone indicator disappears. These device checks remain distinct from automated/provider checks.

The bot artwork is original. The retired Clicky mouse-tracking adaptation and historical Glide increment retain their licence notices; the automatic tracker itself has been removed. No proprietary recovered HeyClicky code, prompts or artwork are included.

The paired local backend also exposes `create_meeting_link` for requested Google Meet links. It needs Meet OAuth approval and the Meet API enabled. A generated open link is not a calendar booking or Cleo meeting attendance.
