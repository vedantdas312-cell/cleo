# Cleo product specification

Version 1 · 31 October 2026 · Owner: Vedant Mishra

## 1. Summary

Cleo helps a person understand a contract, discuss their position and prepare proposed changes. The current hackathon MVP works through iMessage and returns Word tracked changes. The next slice puts the same assistant beside the document on a Mac: “Cleo, redline this from my side, and walk me through it.”

This spec freezes the submission baseline and defines the next increment. A local [source-selection preview](../desktop/README.md) implements the first preparatory step; the connected desktop experience and acceptance journey below remain unimplemented.

## 2. Background

The iMessage flow has demonstrated document reading, relevant-workflow retrieval and a returned Word redline. Phone previews hid native revisions, and whole-clause changes were hard to review. The deployed update adds finer edits, comments and a visible-markup PDF; its full updated iMessage flow still needs a fresh user test.

The review audit found useful issue spotting but weak negotiation prioritisation and incomplete explanation of surviving obligations. Those improvements are recorded in the README backlog. The desktop slice should expose uncertainty and let the user refine proposals through conversation.

## 3. Objective

Make contract review a shared discussion while the source stays open, with an exact, inspectable connection between what the user sees, what Cleo says and what changes in the returned document.

Proposed acceptance targets for the next slice:

- Complete three consecutive synthetic-document journeys: summon, identify source, discuss, revise a proposal, export and inspect tracked changes; include an app restart.
- In every fixture, rejected revisions restore the original, accepted revisions match the approved proposal, and unrelated clauses stay unchanged.
- Pass stop, changed-source, ambiguous-clause, missing-permission and failed-provider scenarios without a false completion claim. Record actual response and generation latency; set performance targets after the first working path.

## 4. Market segment

Initial segment: a person reviewing their own contract who needs to understand the tradeoffs and prepare a counterproposal. Contractors and small-business operators are the initial product hypothesis, not a validated market finding. A legal professional may review the resulting draft; Cleo does not replace that professional's judgment.

The first desktop release is a single-user Mac prototype with one active document and a small set of English synthetic contracts. Team legal operations and multi-client case management come later.

## 5. Value proposition

- **Who:** someone reviewing a contract that affects their work or business.
- **Why:** they need to understand obligations and negotiate changes without losing their place or accepting unexplained wording.
- **What before:** copy clauses into chat, reconcile advice with the document and manually edit a separate file.
- **How:** summon Cleo beside the open document, discuss a source-linked proposal and generate checked native Word revisions.
- **What after:** understand the main tradeoffs and retain control over the exact proposed changes.
- **Alternatives:** ordinary chat plus manual Word edits, document-review software or direct professional review. The intended advantage is conversation anchored to the current document, not a claim of superior legal accuracy.

Cleo keeps explanation, proposed wording and reviewable output together while the user makes the decisions.

## 6. Solution

### User journey

1. Open a contract and invoke Cleo with a hotkey. The app shows when the microphone or selected-window capture is active. No continuous listening or background screen monitoring.
2. Say, “Review this from the contractor's perspective.” Cleo identifies the document and scope. Ask one short question if the represented party or requested approach materially changes the review.
3. Bind the visible document to an exact readable source. For this first slice, select the corresponding DOCX through a native file picker; reuse an already verified binding when available. Screen context helps locate and explain text but is not authority to reconstruct an entire contract.
4. Show the source clause and proposed wording in a companion panel. Explain why the change matters, which parts are requests rather than existing rights, and any important missing facts.
5. Discuss alternatives by voice or text: “Keep the fee unchanged,” or “Make that less aggressive.” Update only the relevant proposal and show its latest state. Reading or discussing a proposal does not accept it.
6. On “Create the reviewed copy,” reconcile the latest instructions, source version and proposal. Return a separate tracked-changes DOCX and visible-markup PDF through the existing backend. Open the Word copy for review; do not claim the original open file was changed.

Direct edits inside Google Docs or another editor are a later integration unless a supported API, revision checks and native suggestion readback are proven. This first-slice choice reuses the working Word writer rather than making arbitrary screen clicking the editing mechanism.

### Required behaviour

| Situation | Expected behaviour |
| --- | --- |
| Only a screenshot is available | Explain the visible excerpt with a coverage limit; request the source file before whole-document redlining. |
| Source text appears more than once | Ask the user to identify the clause; do not guess a replacement location. |
| The document changes after review | Detect the mismatch, read again and refresh the proposal before export. |
| User changes position | Supersede incompatible edits; retain a clear latest proposal. |
| User says stop | Stop speech and new actions promptly; mark pending results obsolete. An in-flight operation is not assumed cancelled. |
| Capture permission is denied | Offer file selection and typed conversation; do not claim screen access. |
| The document scrolls or moves | Clear or refresh source highlights; never leave a pointer on unrelated wording. |
| Output or a provider fails | State the last completed stage, retain the proposal and allow a deliberate retry without duplicate sends. |

Use a simple source/proposal panel and source highlighting first. Rich diagrams, a general whiteboard and meeting overlays are outside this increment. Do not put private negotiating fallbacks in exported comments.

### Technology and boundaries

Adapt Glide's native Mac shell rather than starting a new desktop UI. Its upstream describes Swift/AppKit, push-to-talk, screen capture, spoken playback and cursor pointing, with a separate cloud backend. These are upstream capabilities, not verified Cleo integrations. [Glide source](https://github.com/shujanshaikh/glide), [MIT licence](https://github.com/shujanshaikh/glide/blob/main/LICENSE).

Keep Cleo's backend in TypeScript on Maritime with PostgreSQL. Add an authenticated desktop endpoint that resolves the signed-in user to an owner and matter; never accept a client-supplied phone number as proof of identity. Keep provider credentials on the server and desktop credentials in the platform's secure storage.

Keiki remains the conversation/reasoning layer. Verify its supported screen-context transport before implementation; if necessary, extract authorised visible text and disclose the limit rather than claiming unsupported vision. Use ElevenLabs for spoken replies per the user's preference; confirm the available model identifier and account access before selecting it. Speech recognition remains an integration decision. Glide's existing provider wiring is not automatically retained or assumed compatible.

Persist document identity/hash, clause references, user instructions, proposal version, unresolved questions and output hashes. Screen coordinates are temporary. Explicitly link the desktop identity to the existing iMessage user before reusing matter context. Supermemory recall and Attendly meetings are later work; summaries never authorise exact document changes.

### Assumptions to verify

The first source target is a clean DOCX open on the Mac. Automatic source discovery, live editor mutation, Keiki multimodal support, audio transport, app signing and permission behaviour need an integration spike. Choose the exact screen/window only with the user's knowledge. Do not silently broaden to capture unrelated windows or connect additional accounts.

## 7. Release sequence

1. **Submission baseline:** preserve the current iMessage MVP and known limitations. No desktop dependency blocks submission.
2. **Glide connection:** run the upstream Mac app, retain its licence, connect typed discussion to Cleo through Maritime and prove user/matter isolation with a synthetic file.
3. **Screen and voice:** explicit activation, source binding, spoken discussion, stop behaviour and source/proposal display.
4. **Review and export:** refine a proposal conversationally, verify source version, produce both outputs and complete the acceptance scenarios above.

Do not estimate dates until the first integration spike. No meetings, autonomous commitments, signatures, counterparty sending, universal editor control or always-on capture in this slice. The next increment is complete when the user can discuss the open document, revise an exact proposal and inspect the generated redline across the three verified journeys.
