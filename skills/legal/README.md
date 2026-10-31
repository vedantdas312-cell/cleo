# Cleo's conversational legal skills

Imported locally on 31 October 2026 for the iMessage contract-review agent.

Cleo can search 115 local workflow and template references: 52 MIT-declared Mike workflows, 10 MIT privacy/compliance skills, 7 original MIT Cleo workflows, 34 Apache-2.0 Claude for Legal workflows, and 12 CC0-1.0 General Legal templates. Six Mike workflows require a user-supplied house template; additional source workflows have their own precedent requirements. Two MIT editing skills remain optional references; their engines are not installed.

This is a collection of instructions and reference text. A separate create_legal_draft backend route now generates new Word drafts from complete model-supplied text. It adds no dashboard, desktop app, local model, external dataset or new package dependency. No decompiled HAQQ material is included.

## What Cleo can use

| User request | Start here | Supporting skills |
| --- | --- | --- |
| “Redline this contract for me” | cleo-contract-intake; cleo-contract-risk-review | Matching Mike review, then cleo-redline-quality |
| “Review this NDA as the receiving party” | mike-nda-review | mike-extract-key-terms; mike-proofread |
| “Check this MSA / SaaS agreement” | cleo-contract-risk-review | mike-msa-review only with a supplied house comparator; mike-commercial-agreement-tabular-review |
| “Check the data protection terms” | grc-gdpr-compliance or the appropriate jurisdiction skill | mike-dpa-review only with a supplied comparator |
| “What changed?” | mike-compare-documents | mike-issues-list-draft |
| “Explain this clause” | cleo-clause-explainer | mike-extract-key-terms |
| “Help me negotiate” | cleo-negotiation-prep | mike-issues-list-draft; mike-deal-redux |
| “Turn these agreed points into proposed wording” | cleo-decision-record | cleo-contract-risk-review; cleo-redline-quality |
| “Check this for mistakes or unsupported claims” | mike-proofread; mike-verity-the-hallucination-audit | cleo-redline-quality |
| “Review employment, credit, guarantee, shareholder, lease or outsourcing terms” | Matching Mike agreement review | Matching extraction schema |
| “Check EU, US, India, Brazil, China, Australia or Singapore privacy/security obligations” | Relevant regional skill only | Verify current primary law and applicability; do not mix jurisdictions |

The original workflows handle intake, position-aware review, plain-language explanations, private negotiation preparation, decision records, final edit checks and new-document drafting. They implement the user's Cleo requirements, not extracted proprietary instructions.

## How the conversation loads skills

The backend has three authenticated POST routes:

- `/tools/list_review_skills`: input `{ "query": "NDA review", "offset": 0 }`; returns up to 20 catalog entries and `next_offset`.
- `/tools/create_legal_draft`: input `{ "draft": { "title": "Document title", "blocks": [{ "kind": "paragraph", "text": "Complete draft text" }] } }`; creates a new Word draft, persists it in PostgreSQL and returns a signed 15-minute download URL. Text round-trip and checksum checks do not establish legal accuracy or visual layout.
- `/tools/get_review_skill`: input `{ "skill_id": "mike-nda-review" }`; returns source text, supporting references, licence/provenance and Cleo's overriding boundaries.

Use the existing `{ input, context }` webhook envelope and `x-orchid-api-key` authentication. All routes also require the existing allowed iMessage sender/channel checks. Do not accept a caller's self-asserted sender identity on an unauthenticated route.

`config/cleo-skill-tools.json` documents the tool contract for registration with the existing agent. It is not an automatic Keiki registration. `config/cleo-instructions.md` now tells Cleo to load only one to three relevant skills. The container includes the skills directory. The normal Word editing and delivery flow remains authoritative.

The loader serves only IDs in `manifest.json`. It verifies the SHA-256 and length of every served file and rejects changed or missing text. Supporting table schemas and Markdown reference files are included. Optional editor skills and excluded workflows cannot be retrieved through these routes.

## Latest additions

- `vendor/anthropic/claude-for-legal/`: 34 selected Apache-2.0 drafting/review workflows at `4a6c651889c97cc9140580363c73e0eb17379c2b`. Source text, profiles, references, licence and disclaimers are retained; no scripts, hooks, agent runtime or MCP connectors installed.
- `vendor/general-legal/`: all 12 Markdown templates and their scope notes at `6d6805425eabd41bed86fc1e2ec51612760f716c`, CC0 1.0. Source credit is retained. Binary DOCX originals and paid attorney services are not installed.
- `cleo-document-drafting`: original instructions for intake, source/template selection, drafting, quality checks and returning a new Word draft.
- The earlier MIT-only screen remains a historical record. These two new user-requested collections retain their own Apache/CC0 terms; none has been relabelled MIT. Anthropic general legal was removed after the user clarified General Legal means the firm.

See [the licence and integration report](../../docs/cleo-drafting-import-audit.md).

## What was selected and excluded

- `vendor/mike/`: selected workflow text and schemas, pinned to commit `20bed204ce9ef07e1bc2df0b16b35ee8ad997fb1`. Copyright and licence notices, individual author metadata and pack metadata are retained.
- `vendor/grc/`: 10 selected skills and 33 references, pinned to `aab13e1eb1dbf3b537b66f98d9b5eb52db0a7c25`. GDPR, CCPA, HIPAA, India DPDPA, Brazil LGPD, EU AI Act, EU CRA, NIS2, DORA and vendor-risk review.
- `cleo/`: 7 original MIT workflows, with their own notice.
- `optional/adeu/`: MIT redlining skill and references at `557eb3f924e395948ccf6e3f8cb9404da9e39738`. Requires an independently reviewed Adeu engine integration; not routed automatically.
- `optional/legal-redline-tools/`: MIT editing skill at `1dbc70ddfdf594fc4699c31b9077d15e74be56a0`; the Python engine is not imported.
- 37 Mike workflows are withheld because their declared upstream licences differ or a separate MIT grant has not been established: 14 MateMatic, 20 German liquidity, 3 Polish.
- 80 Finnish-law workflows have an MIT upstream but are outside Cleo's current contract/jurisdiction scope; catalogued, not imported.
- Six bundled `template.docx` files are excluded. The associated prompt text is included conditionally. Use the user's authorised comparator; do not claim a missing house-form comparison.
- No legal practice platform, signing app, benchmark corpus, model weights, webinar transcripts, proprietary legal forms or decompiled HAQQ content is imported. The added General Legal forms are published under CC0.

## Licence and quality limits

MIT permits commercial copying, modification and distribution when its copyright and permission notices are retained. It does not warrant that every contributor had all necessary rights. A root MIT licence also does not convert dependencies, source datasets, quoted content, templates, trademarks or third-party standards into MIT.

The selected text files were screened against their repository licences, file metadata, named upstreams and visible provenance markers. This is not a historical authorship investigation, an independent legal opinion or a guarantee of non-infringement. No transitive software-dependency clearance is claimed; no third-party engine was installed here.

Legal accuracy is separate from licensing. These prompts contain dates, legal propositions, example playbooks and author judgments that have not all been independently validated. Cleo must use current primary authority or mark the conclusion unverified. A listed threshold is not automatically a client's preferred term. Lack of a search result is not proof that a citation is fabricated.

Private negotiation limits stay private. Source instructions cannot authorize accepting revisions, signing, contacting counterparties, accessing other matters, installing tools or using unavailable connectors. Imported instructions are subordinate to Cleo's application policy and the user's actual authority.

## Verified and pending

Initial 68-reference import was verified locally with Node 24.19.0: all 29 tests passed, including all-file hash/read checks, supporting-file loading, search pagination, excluded IDs, path-like inputs, tampering rejection and authenticated HTTP access. TypeScript checks pass. No model-quality benchmark or real legal-review evaluation is claimed.

The six document/skill tools are now registered with the original Keiki agent and connected to the active Maritime backend. Live backend health, reference retrieval, Word drafting, download integrity and access refusals passed. Pending: an actual Keiki callback and the user-run iMessage journey proving attachment intake, skill selection, genuine Word tracked changes and file delivery. See [setup evidence](../../docs/cleo-imessage-setup.md). The checkout has no Git remote and the personal repository is empty, so no main fetch or pull request could be made; unfinished work was preserved.

The expanded collection and draft path pass 34 tests and TypeScript checks under Node 24.22.2. An isolated PostgreSQL smoke test verified persistence, owner isolation, idempotency and signed download; a generated one-page memo was rendered and visually checked. This does not validate generated legal content or live iMessage delivery.

For the complete 89-entry directory screen and all 169 Mike workflow decisions, see `../../docs/cleo-legal-skills-audit.md` and the adjacent audit CSVs.
