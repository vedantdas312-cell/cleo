# Cleo drafting sources and implementation

Checked 31 October 2026. This change adds 34 selected Claude for Legal workflows, all 12 General Legal Markdown templates and one original Cleo drafting workflow to the existing 68-reference library: **115 indexed entries** (69 MIT, 34 Apache-2.0, 12 CC0-1.0).

The user clarified that General Legal means the AI-native law firm. The eight Anthropic general-plugin references initially imported under the wrong interpretation were removed. No new reference from anthropics/knowledge-work-plugins remains in the catalog.

## Sources and licence findings

| Source | Pinned main commit | Terms and treatment |
| --- | --- | --- |
| [anthropics/claude-for-legal](https://github.com/anthropics/claude-for-legal) | `4a6c651889c97cc9140580363c73e0eb17379c2b` | Apache 2.0. Selected text and supporting profiles/references copied unchanged. Licence and source disclaimers retained. No NOTICE or separate selected-file licence override found. No upstream runtime, scripts, hooks or connectors installed. |
| [General-Legal/legal-templates](https://github.com/General-Legal/legal-templates) | `6d6805425eabd41bed86fc1e2ec51612760f716c` | CC0 1.0. All 12 Markdown forms, sibling scope notes, README and licence copied unchanged. Publisher requests retaining the General Legal credit, although CC0 does not require attribution. No original DOCX assets, scripts or paid attorney-service connector imported. |
| Cleo document drafting | Original local work | MIT workflow under the existing Cleo notice. New application code packages drafts; it does not establish their legal accuracy. |

Apache 2.0 permits commercial reuse with its conditions: provide the licence on redistribution, retain relevant notices, mark modified source files, and reproduce applicable upstream NOTICE attributions if present. It does not require publishing Cleo's proprietary application source merely because these references are used. Trademark permission and endorsement are not granted. Source files here are unchanged; integration notes and Cleo boundaries are separate.

CC0 permits commercial adaptation and reuse of the affirmer's covered rights. It does not clear unrelated third-party rights or provide warranties. Preserve General Legal's requested credit by default and never imply that General Legal reviewed a generated document or represents the user.

This is a source/terms screen, not a contributor chain-of-title investigation or a legal-accuracy review. Templates, precedents, standards and policies referenced externally are not automatically licensed by either repository. The earlier MIT-only screen remains historical; these newly requested sources retain their actual Apache/CC0 terms. No withheld Mike workflow was reintroduced.

## Installed Claude for Legal workflows

- Commercial (7): amendment history, escalation flagger, NDA review, review routing, SaaS/MSA review, stakeholder summary, vendor agreement review.
- Corporate (5): board minutes, written consent, material-contract schedule, closing checklist, diligence issue extraction.
- Employment (4): policy drafting, handbook updates, hiring review, termination review.
- Privacy (3): DPA review, data-subject request response, privacy impact assessment.
- AI governance (3): policy starter, AI impact assessment, vendor AI review.
- Intellectual property (3): cease-and-desist, takedown, IP clause review.
- Litigation (5): demand draft, demand intake, brief-section drafting, chronology, legal hold.
- Regulatory (2): policy redraft, policy comparison.
- Legal clinic (2): client letter, memo.

All are reference workflows only. Runtime actions described by the source, including issuing holds, sending letters, scheduling, signing, employment actions and filing, remain unavailable or require separate user authority. Profiles are templates, not populated facts. Required source/precedent and professional-review gates remain. Whole-plugin installation, background monitoring, practice administration and third-party service access are outside this import. The per-workflow decisions are in [anthropic-legal-import.csv](anthropic-legal-import.csv).

## Installed General Legal templates

Advisor agreement; HIPAA business associate agreement; cookie notice; US DPA; global DPA; California exempt employee offer letter; technology MSA; mutual NDA; one-way NDA; US privacy policy; US-company privacy policy with European disclosures; website terms of use.

Scope findings that are explicitly surfaced to Cleo:

- The offer letter is for California exempt employees, not all employment arrangements.
- The privacy forms assume a US-company setting; the enhanced form's heading specifies no EEA/UK establishment. They are not universal GDPR templates.
- The US-only privacy form has a heading mentioning GDPR. This source inconsistency is recorded rather than silently corrected or treated as assurance.
- Template privacy/security assertions must be checked against actual business practices. Company promises, model clauses, legal thresholds and arbitration provisions are not user-approved facts.
- `policy-starter` references external model policies; those policies are not bundled and need separate rights/source verification before copying.

## New Word draft path

`POST /tools/create_legal_draft` takes a complete title and ordered heading/paragraph blocks after the conversational intake and source-selection steps. It does not draft legal wording autonomously: Keiki supplies the wording using selected references and the user's instructions.

The backend validates bounded literal text, escapes XML, builds a new Word file, verifies text round-trip, persists it in a separate `cleo_drafts` PostgreSQL table and returns a signed 15-minute download URL. All tool calls require existing webhook authentication and the allowed iMessage sender/channel. Draft download signatures cannot be replayed on the redline route. Repeated identical requests reuse the saved file. Downloads verify its checksum. The original redlining path is preserved.

`generated_draft` means a file was generated and stored. Legal accuracy and visual layout remain explicitly unverified in the runtime result; delivery remains `not_sent`. Files are always labelled DRAFT FOR REVIEW. The renderer supports headings and paragraphs, not tables, footnotes, drawings, complex numbering or source-template layout fidelity. Required content must not be silently omitted to fit those limits. Internal strategy and drafting notes stay separate.

At the import stage, tool definitions and instructions were changed locally only. The subsequent Keiki and Maritime setup is recorded in [the setup report](cleo-imessage-setup.md). No iMessages were sent during either stage.

## Verification

- Node 24.22.2: **34 tests pass**, including loading and hash-checking every indexed source; existing redlines; new draft text integrity; XML-injection handling; invalid input; authentication; owner separation; signature-route separation; idempotency; checksum tampering; HTTP creation and download.
- TypeScript checking passes.
- An isolated PostgreSQL 17 instance passed repeat migration, actual draft persistence/readback, idempotency, owner isolation and signed download. The instance was stopped and removed after the test.
- The synthetic generated memo is at `.local/drafting-proof/Cleo-drafting-verification.docx`. It rendered successfully through the bundled document renderer; the complete one-page PNG was visually inspected with no clipping, overlap or missing text observed. The memo tests layout and plumbing, not model-generated legal quality.

## Remaining integration

Tool registration and Maritime hosting are now complete; see [the setup report](cleo-imessage-setup.md). Next, prove a real iMessage draft and redline delivery. The import has not been legally benchmarked, and live delivery is not established by local tests.

Git remains on `codex/cleo-imessage-redlines`. The checkout has no configured remote. `gh repo view vdfrz/athena-hackathon` verified personal ownership and an empty repository with no default branch. There is no remote main to fetch or base for a PR; no baseline was invented, pushed or merged. Earlier unfinished local work was preserved.
