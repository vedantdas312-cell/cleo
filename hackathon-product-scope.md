# Hackathon product scope: Athena

The assistant was named Athena on 30 October 2026. This file retains planning history; README.md records current implementation status.

> Planning history. The current consolidated decisions, setup status and build commands are in [README.md](README.md).

Version 0.3 — 30 October 2026. Updated for a negotiation partner and actual Google Docs suggestions after the call. Google Docs is the recommended editor following the user's preference for whichever is easier. No implementation is claimed. This supersedes the product direction in `notch-voice-agent-assumptions.md`.

## Product promise

A voice-assisted contract companion that lives in the Mac notch, explains the contract on your screen through interactive visuals, joins you and the counterparty in Google Meet to help negotiate, and prepares and saves the resulting redlines in the same Google Doc afterward.

The demo must prove one continuous journey: understand the clause → prepare your position → negotiate together → review and save document changes. The same assistant remembers the matter across the desktop and meeting.

## Confirmed by the user

- Hackathon submission, with the deadline of 3 November stated in Darshan's email. Cutoff time/timezone and competition rules remain unverified.
- Mac notch available while the app is running; hotkey activates desktop voice input.
- The contract stays open in the user's existing application. Uploading into a separate contract editor is not the primary flow.
- The assistant can point, glide its visual pointer, circle relevant material and draw interactive explanations over the screen while speaking. The earlier interpretation of a primarily text-based notepad was too narrow.
- Contract review and redlining are the intended use case.
- A live Google Meet conversation with the assistant, through Attendly, chosen by the user.
- Shared memory between the notch and Meet.
- The assistant participates as the user's negotiation partner with a counterparty; this is more than an internal review or meeting summary.
- After the call, the user invokes her from the notch to update the actual contract. Copyable text alone does not satisfy this requirement.
- The user accepts Google Docs if it is the easier integration. This scope selects it as the recommended first editor after checking current API support.
- Glide is the candidate code foundation. Sentient is no longer the chosen foundation.
- Use Maritime, Keiki and Supermemory meaningfully. PumpGTM access is conditional on top-25 selection after submission, according to the email.
- REA is of interest for selected HeyClicky features; research is separate from implementing this scope.

## Recommended demo boundaries

These are proposed limits, not user decisions already made:

| Area | Proposed boundary |
| --- | --- |
| Primary user | A lawyer or legal-operations reviewer discussing a draft contract |
| Contract | One synthetic English-language commercial agreement; demonstrate three clauses |
| Review coverage | Three selected clauses grounded in the connected document text and associated with the visible page; no claim of a comprehensive legal review |
| Desktop | One Mac, one selected display, one Google Doc open in the browser |
| Conversation | One active contract matter and one meeting at a time |
| Meeting | User plus one counterparty and the labelled AI participant; she explains, clarifies and proposes options when invited, with the user present |
| Redline output | Reviewable original/proposed comparison linked to the call, followed by real suggestions saved in the original Google Doc |
| Document mutation | One Google Docs integration. User reviews the changes and requests their insertion; final acceptance remains available in Docs. No automatic acceptance or sending |
| Language | English voice and contract text |
| Distribution | Working demo build and clear setup instructions; no App Store release requirement unless the hackathon rules require it |

The distinction about redlining is material: a circle is an annotation; a before/after text diff is a proposal; a saved Google Docs suggestion is an actual change pending acceptance in the original document. The demo requires all three. Describe saved suggestions accurately rather than claiming that the final contract has already been accepted.

## The complete user journey

1. **Start a matter.** User names the contract and specifies whom they represent and their review objective. This is the context for the conversation, not an inferred legal conclusion.
2. **Show the clause.** User connects one Google Doc, opens it in the browser and activates the assistant. The notch identifies the matter and shows whether screen sharing is enabled. The document connection supplies exact text; the screen capture supplies visual context.
3. **Ask by voice.** Example: “Explain the termination clause and show me which sentence you mean.” Capture the chosen screen for that turn; do not silently capture other displays.
4. **Explain visually.** The pointer circles the relevant wording, then builds a small interactive diagram beside it as the assistant explains: who is involved, what happens, under which conditions, and with what consequence. The current part of the diagram highlights with the spoken explanation. The original excerpt remains available.
5. **Explore and revise.** User clicks a diagram element or asks “what does this part mean?” to expand the explanation. “Show me a narrower version” displays a clearly labelled proposed alternative and its text difference. Save a useful explanation to the matter's notes or copy proposed wording; a text notepad is a supporting view rather than the main interaction.
6. **Negotiate in Meet.** User briefs the assistant privately, chooses which context is shareable and starts the Attendly participant with a Meet link. With the user and counterparty present, she can explain the clause, ask a clarifying question and propose an alternative within the brief. She speaks when addressed or invited; she does not independently concede or accept terms for the user.
7. **Record the outcome.** Demonstration example: the parties discuss changing notice from sixty to thirty days, while payment remains unresolved. Capture who said what with transcript references. Distinguish proposed terms, explicit assent, the user's drafting instruction and unresolved issues. Ask about ambiguous speech; do not infer assent from silence or treat a drafting instruction as proof of an executed agreement.
8. **Return to the notch and update.** User asks, “Update the contract based on that call.” She recalls the outcome, shows the exact proposed changes and their meeting sources, and flags unresolved items. On the user's instruction to insert the changes, she saves them as suggestions in the same Google Doc and reads them back to verify success. Payment stays unchanged. Final acceptance can happen in Docs.

No re-upload or repeated explanation of the same matter is required between steps 5 and 8.

## Required features and acceptance checks

| Feature | Required behaviour | Acceptance check |
| --- | --- | --- |
| Notch and voice | Idle, listening, thinking, speaking and error states; hotkey, text fallback, mute and cancel | Start, interrupt and retry a request without restarting the app |
| Screen context | One explicitly identified display; capture on request; show the source excerpt; acknowledge unreadable or unseen text | A second display is not included; tiny/ambiguous text produces a clarification instead of a fabricated quote |
| Visual guidance | Animated pointer, circle, underline/rectangle and clear annotations | Shapes land on the intended clause at the tested zoom; clear them when the window/page moves, or require a fresh capture before pointing again |
| Interactive visual explanation | Build a flow, decision tree or before/after comparison while speaking; click to expand a node, ask a follow-up, switch versions and dismiss | Demonstrate one live follow-up that changes the visual meaningfully; each claim maps to source wording or an explicitly labelled hypothetical; narration highlights the corresponding element |
| Review response | Explain the clause, identify a concern relative to the user's stated objective, offer a drafting option | Each substantive contract statement can be traced to connected document text or an explicit user instruction |
| Saved explanation and notes | Movable visual panel with source excerpt, diagram, explanation, proposed clause and text diff; save/copy controls | Reopening the matter restores the saved explanation and its source; opening it does not replace the original contract |
| Google Docs redlines | Exact original/proposed comparison, user-requested insertion as native suggestions, version check and readback | The same open Doc displays the saved suggestions; unchanged clauses remain unchanged; a stale version triggers a fresh comparison rather than an overwrite |
| Google Meet negotiation | Attendly participant joins an explicitly requested call, explains clauses and proposes options when invited; visible join/leave/mute/error state | Conduct an actual live exchange with a counterparty, including a fresh counterproposal, using earlier notch context; a recording upload after the meeting does not satisfy this feature |
| Negotiation boundaries | Separate private briefing from shareable context; user retains commitment decisions | A private fallback limit is absent from the meeting context; proposed or ambiguous terms do not become confirmed drafting instructions automatically |
| Shared memory | Same matter identity across both channels; source, time, clause and status recorded | A confirmed instruction from the notch is recalled in Meet, and a confirmed meeting instruction is recalled after restarting the desktop app |
| Memory control | View, correct and remove remembered matter facts; distinguish proposals, confirmed instructions and unresolved issues | A superseded instruction stops driving answers; a separate test matter does not retrieve the first matter's information |
| Channel control | One active speaking output for a reply; stop the bot's own speech from triggering new turns | Switching to Meet does not produce duplicate desktop speech or an audio feedback loop |

## How interactive explanations will work

This is an implementation proposal, not a claim about HeyClicky's internal design.

Use two connected layers: transparent annotations anchored to the captured clause, and movable interactive diagrams/cards beside it. Empty overlay areas should let clicks reach the underlying document; interactive nodes receive clicks only within their own bounds. Users can clear, move or dismiss the visual.

The assistant generates a constrained description of the explanation: source text references, diagram type, nodes, arrows, highlighted wording and ordered narration steps. Our application renders those supported elements and handles their interactions. Do not make arbitrary model-generated executable UI code a prerequisite for the demo.

Each spoken segment is paired with the corresponding highlight or drawing step. A click sends the selected node and current matter context back to the assistant. Follow-up speech can expand a condition, simplify a term or compare a proposed change. Cancel stops both narration and animation; a stale capture invalidates document-anchored markings.

Keep the first version to three reusable visual forms: (1) actor/action/consequence flow, (2) conditions and exceptions as a decision tree, and (3) original versus proposed wording/meaning. No general-purpose whiteboard or 3D engine is required. Conditional examples are labelled as examples; missing or ambiguous terms remain marked as unknown rather than being invented to complete a diagram.

Example with a synthetic clause: “Supplier may change fees at any time.” The assistant circles “at any time,” draws Supplier → fee change → Customer, and lets the user expand the timing condition. Asking for thirty days' notice switches to a labelled proposal with a notice step. This illustrates wording; it does not establish legal enforceability or the effect of unseen contract terms.

Persist the meaningful explanation and source references with the matter. Screen coordinates belong to the current desktop capture and are not durable memory. The Meet assistant should recall the explanation's substance; broadcasting the desktop overlay to all attendees is a separate feature and is not required for the first live voice handoff.

## What memory means in this product

Remember selected contract excerpts, source references, user-provided objectives, proposed revisions, confirmed drafting instructions and unresolved questions. Associate everything with the authenticated user and a matter ID.

The original clause text and decision history need a reliable stored record. Supermemory helps retrieve relevant context; a generated memory summary must not be the sole source of truth for exact contract wording or approval status.

Before a meeting, show which matter and notes will be shared. Keep the private brief, opening proposal and private fallback limits separate from shareable clause explanations and offers. Filter context before it reaches the meeting assistant; do not rely only on a prompt asking it to keep secrets. The private notch can use the full authorized brief, while the public meeting uses only selected material. Meetings explicitly process call audio while joined; desktop hotkey mode does not mean the meeting participant only hears the local hotkey.

Store each meeting outcome with clause ID, speaker, source excerpt/time, status (proposal, explicit assent, user-confirmed drafting instruction, unresolved or superseded) and document version. A vague summary such as “everyone agreed” is insufficient evidence for changing a clause. Keep exact source records separate from retrieval summaries.

For the demo, use synthetic material and consenting participants. No blanket claim of legal accuracy, confidentiality, privilege preservation, zero retention or compliance is supported by selecting these providers. Do not invent authority or represent a draft proposal as an executed agreement.

## Tools and responsibilities

These are proposed integration responsibilities, not claims of completed integration.

### One assistant across text, desktop voice and meetings

The user is considering iMessage as an additional way to reach the same assistant. Recommended design: one assistant configuration in Keiki, with the Mac app and Attendly calling it through our application service. iMessage connects through Keiki's messaging channel. Maritime hosts our application service and contract tools; it does not need to run a second independent reasoning agent. Supermemory retrieves selected matter history for all channels. Google Docs holds the live contract. Local screen capture, drawing and desktop audio remain in the Mac app.

The notch's voice session means speaking to the assistant through the Mac microphone and hearing her response. A telephone or FaceTime call is not required. Speech recognition and spoken playback still need wiring; Keiki's text agent API alone does not implement live audio or the overlay.

Possible opening: text “For Acme, I want thirty days' notice. Let's review it when I'm at my Mac.” Later invoke the notch: “Let's look at Acme.” The assistant retrieves that instruction, opens the matter's context and explains the connected clause visually. The Meet negotiation and saved Google Docs suggestions then proceed as scoped above.

Continuity requires explicit linking of the verified messaging identity, signed-in Mac user and authorized matter. Keiki documents agent API conversations and iMessage support, but that does not establish automatic cross-channel identity or shared history in our app. Use separate private and meeting conversations, retrieving only context allowed in each. Do not reuse a private conversation wholesale in a public meeting. [Keiki channels](https://onkeiki.com/docs), [agent API conversations](https://onkeiki.com/docs/agent-api).

Use Keiki conversation history for the immediate exchange; Supermemory for selected preferences and matter recall; and exact source/decision records in the application service for document writes. These roles avoid three competing versions of the agreement.

For scope control, iMessage is a proposed thin opening to the demo, contingent on channel provisioning and a verified identity/memory handoff. The existing notch → Meet → notch → Google Docs journey remains the completion gate. If included, keep iMessage to briefing and recall; do not add phone calling, every messaging platform or interactive screen diagrams inside Messages. This is a recommendation, not a claim that the user has committed to expanding the core scope.

| Component | Bounded responsibility |
| --- | --- |
| Glide | Reuse candidate for the native Mac shell, notch, voice input, response UI, capture and pointer infrastructure; adapt to the contract workflow |
| Keiki | One configured contract assistant called through its documented agent API; receives matter context and allowed tools; serves both desktop and meeting turns |
| Maritime | Host the application service, persistent matter workspace, notes, source records and the coordination of requests |
| Supermemory | Retrieve matter-specific context across channels; update/correct remembered facts with source IDs; application enforces access and matter boundaries |
| Attendly | User-selected Google Meet connection; wire incoming speech/transcripts and outgoing spoken replies into the same assistant |
| Google Docs REST API | Read the connected contract, create targeted native suggestions after user review, check document revision and verify saved results |
| Speech providers | Reuse a suitable existing Glide speech path where possible; Meet audio support and account access still need integration verification |
| PumpGTM | Find pilot users after access is awarded; no dependency in the runtime or November 3 demo |

Keiki documents an agent API usable by custom clients. Maritime documents persistent agent hosting. Supermemory documents scoped memory and metadata filtering. Attendly was selected by the user; its implementation and account access were not inspected here. No alternative meeting provider is selected. [Keiki](https://onkeiki.com/docs/agent-api), [Maritime](https://maritime.sh/), [Supermemory documentation](https://supermemory.ai/docs).

ChatGPT subscription OAuth is not a required dependency in this proposal: using Keiki as the common assistant keeps the first demo to one reasoning path. OAuth can be reconsidered later; the earlier question does not establish it as a must-have alongside all sponsor integrations.

## Why Google Docs for the first demo

Google Docs is the recommended integration because it supports the shared browser document and a direct service-side writing path. The documented Word approach for tracked changes uses an Office add-in, adding a separate integration surface. This is an implementation judgment, not a measured build-time comparison. [Word tracked changes](https://learn.microsoft.com/en-us/office/dev/add-ins/word/manage-tracked-changes).

Google announced general availability of programmatic comments and suggestions on 30 September 2026. The REST API can create suggestions using `writeControl.writeMode: SUGGEST`; the current guide documents that capability. The separate Google Docs MCP server has preview requirements and is not required for this integration. [Google release notes](https://developers.google.com/workspace/docs/release-notes), [suggestion guide](https://developers.google.com/workspace/docs/api/how-tos/suggestions).

Read document content with `SUGGESTIONS_INLINE` for valid edit indexes. Associate the selected clause with exact text, tab and revision; do not derive edit positions from screenshot coordinates. Re-read before writing, use revision checks, and stop on a changed or ambiguous clause. Create only the reviewed insertions/deletions, then read back their text and suggestion IDs. Existing conflicting suggestions require review. Do not silently switch to direct replacement if suggestion creation fails. [Write controls](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate).

The first integration check should use one synthetic Doc in the demo account: authorize access, read one clause, create a suggestion, verify it through the API and browser, and reject it for cleanup. Account access, OAuth setup, library support and actual behaviour remain untested. This check precedes building the full post-call editing experience.

## Glide: reuse versus new work

Read-only inspection of upstream main at `b2914f19b758b63927fcd6430fcffddeed6f171e` found:

| Evidence | Consequence for scope |
| --- | --- |
| `GlideDynamicIslandManager.swift` defines a notch panel and voice-state UI | Adapt the existing notch rather than assuming it must be built from nothing |
| `GlobalPushToTalkShortcutMonitor.swift` publishes press/release transitions | Reuse candidate for desktop activation; microphone lifecycle still requires runtime validation |
| `CompanionScreenCaptureUtility.swift` loops through all displays | Restrict this path to the selected display; its existing behaviour is broader than our intended capture boundary |
| `apps/server/src/routes/chat.ts` calls an AI gateway and optionally loads Composio tools | Keiki and our contract-specific tools require integration work; the sponsor architecture is not already present |

The README describes spoken output and cursor pointing. No runtime flow has been verified. Interactive contract diagrams, narration coordination, text-diff behaviour, Meet continuity, explicit decision records and Supermemory integration remain new work until demonstrated. [Glide at inspected revision](https://github.com/shujanshaikh/glide/tree/b2914f19b758b63927fcd6430fcffddeed6f171e).

## HeyClicky reference and REA boundary

Latest Mac release listed when checked: **v1.1.1, 23 October 2026**. It describes 2D/3D drawing, circles/pointers, explanation cards, memory, computer control and a revised notch. The newer entries at the top are Windows maintenance releases. No feature named “notepad” was found in the published notes; the user clarified that the intended reference is interactive visual explanation. [Release notes](https://www.heyclicky.com/changelog).

Relevant reference behaviours are pointer movement, 2D annotation and presenting explanations beside the work. 3D scenes, general computer driving, browser agents and routines are outside this proposed build.

REA research, if pursued, should answer a named technical question rather than becoming a full application reconstruction. Inspect licensed Glide/original Clicky source first. Binary analysis of private HeyClicky features still needs the applicable rights/terms assessed; changing implementation language alone does not resolve that. No REA installation or binary analysis has been performed.

## Explicit exclusions from the proposed hackathon build

- Always-listening desktop microphone, background screen surveillance and autonomous routines.
- Full-document coverage based only on the visible page; bulk contract ingestion and cross-contract analysis.
- Editing Word, PDFs and arbitrary apps; Google Docs is the only writing integration. Autonomous concessions, acceptance, signing or sending remain excluded; assisted negotiation with the user present is core.
- External legal research, case-law verification, jurisdiction-wide legal advice and guaranteed risk detection.
- 3D visuals, arbitrary desktop control, browser extension, inbox/calendar automation and agent marketplace.
- Simultaneous meetings, Zoom/Teams, multilingual support, avatars and autonomous meeting attendance.
- Team administration, billing, public onboarding at scale and production compliance claims.

## Demo and completion gate

Use three prepared clauses from a synthetic agreement. Show a fresh spoken question, accurate on-screen annotation, a diagram built with spoken explanation, a live click/voice follow-up, negotiation preparation, an actual Meet exchange with a counterparty, and a new outcome recalled from the notch afterward. Then review and save native suggestions in the original Google Doc. Vary one counterproposal live so the demonstration is not just canned output. Show one unresolved clause remaining unchanged and the private brief staying out of the public meeting context.

Completion requires three consecutive successful end-to-end runs on the demo machine, including one app restart before memory recall. Check denied screen permission, disconnected Meet, unclear speech, cancellation, a stale screenshot and one corrected memory. Errors must be visible and must not be presented as successful actions.

Record the real response times and validate whether the conversation feels usable; do not advertise an unmeasured latency target. If Meet speech or cross-channel recall fails, that is an incomplete core feature—not an optional stretch goal quietly removed from the claim.

Build order: prove three essential paths early: (1) connected Doc → native suggestion → verified readback, (2) clause capture → grounded interactive visual → spoken explanation/follow-up, and (3) notch → common assistant → live Meet negotiation → sourced outcome → notch. Then join these paths and add persistence, interruption handling and demo packaging. Interactive explanation, live negotiation support and actual document updates are all core functionality.

Suggested freeze: 2 November for bug fixing and recording; submit on 3 November after confirming the actual cutoff. This is a planning target, not a delivery guarantee. Competition requirements, allowed pre-existing code and disclosure obligations still need verification; the submission form could not be read with the web tool.

## Remaining setup decisions

1. The synthetic contract, three demonstration clauses and the user's negotiation objective.
2. Demo account access and the Attendly connection details when implementation starts.
3. Confirm hackathon rules, submission cutoff and disclosure requirements for reused code. Provider responsibilities and narrow limits above are implementation proposals; there is no need to reopen the settled requirement for actual document updates.

No code, service deployment, account signup, meeting attendance or submission was performed while preparing this scope.
