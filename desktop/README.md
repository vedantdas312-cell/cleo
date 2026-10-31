# Cleo Mac source preview

First local desktop increment: Control–C opens a floating panel; the native picker binds a clean DOCX to the existing Cleo reader. The panel shows exact saved paragraph text, a SHA-256 file fingerprint and coverage limits. Opening the panel again or pressing **Check saved version** rereads the file. A changed, missing or unreadable source clears the old text. **Forget** clears the in-memory selection, including pending results. Restart starts empty and requires file selection again.

This is a development app, not the connected desktop release in the product spec. There is no desktop login, matter linking, conversation, voice, screen capture, proposal editing or export. It does not upload files or modify the selected source. Unsaved editor changes are outside its view. The fingerprint identifies bytes; it does not prove ownership or membership in an iMessage matter.

## Build and run

Requires macOS 13+, Swift 5.9+ (Apple Command Line Tools suffice), Node.js 24+ and the repository's installed npm dependencies. Use a Node 24+ shell; the default `node` on this development Mac is older.

```sh
npm ci
npm run desktop:build
open output/Cleo.app
```

The app is ad-hoc signed for local development. It is not notarized, sandboxed or a distributable installer. Its bundle includes a snapshot of the read-only inspection code and its required installed libraries, with their licences. It records the absolute path to the current Node executable; keep that runtime in place. Rebuild after changing reader code or moving Node. No credentials are stored in the bundle. The child reader receives only PATH and LANG, not the parent process environment. It runs without a shell, with a 15-second timeout, and reuses the backend's DOCX parsing limits. No local HTTP server is opened. Diagnostics record shortcut invocation, panel visibility/focus and child exit status/response size, not source paths, wording or hashes.

Use **Cleo → Show Cleo** if the hotkey is occupied. This hotkey registers one chord and does not require an all-key event tap. No screen or microphone permissions are requested. Closing the panel hides it; **Cleo → Quit Cleo** ends the app.

Control–C is reserved globally while this development app runs, including when Terminal is active. Quit Cleo to restore Terminal's usual Control–C interrupt behaviour.

## Check

```sh
npm test
npm run typecheck
npm run desktop:test
```

Swift checks use an executable assertion harness because the command-line-only Apple installation lacks XCTest. They verify matching/changed versions, failed reads, forgetting during a pending read, replacement by a newer selection, and empty state on restart. Node tests exercise the actual read-only CLI and document parser. To exercise Swift → Node → DOCX too, supply a synthetic fixture:

```sh
mkdir -p output/desktop-fixtures
node scripts/draft.ts examples/desktop-source-draft.json output/desktop-fixtures/Cleo-synthetic.docx
swift run --package-path desktop CleoSourceChecks "$(command -v node)" "$PWD/output/Cleo.app/Contents/Resources/reader/scripts/desktop-source.ts" "$PWD/output/desktop-fixtures/Cleo-synthetic.docx"
```

The fixture generator refuses to overwrite an existing file; reuse an existing synthetic fixture or choose a fresh filename.

Manual acceptance: launch, use the hotkey from another app, choose a synthetic DOCX, confirm exact text, dismiss/reopen, cancel the picker without changing the selection, change the saved fixture and recheck, then choose a file with existing revisions. Confirm stale text disappears and revisions are rejected. Restart must show an empty selection. No provider calls are needed.

## Upstream

The status-item and floating-panel lifecycle are adapted from [Glide](https://github.com/shujanshaikh/glide/tree/b2914f19b758b63927fcd6430fcffddeed6f171e), specifically `MenuBarPanelManager.swift` and the window/manager portion of `GlideDynamicIslandManager.swift`. The MIT copyright notice is preserved in [ThirdParty/Glide-LICENSE](ThirdParty/Glide-LICENSE) and copied into the built app. The source inspector, review UI and single-chord hotkey are Cleo additions. This is a reduced shell adaptation, not a copied full Glide app.

See [architecture and integration findings](../docs/cleo-desktop-source-slice.md) for the next authenticated increment and excluded upstream features.
