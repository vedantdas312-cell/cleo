# Cleo: legal workflow source and licence screen

Initial MIT-only screen, checked 31 October 2026. Follow-up: the user requested Claude for Legal and General Legal; the new Apache/CC0 additions and drafting implementation are recorded in [cleo-drafting-import-audit.md](cleo-drafting-import-audit.md). The counts below describe the initial import, not the expanded current catalog. Scope: every entry in the 89-entry LegalOSS directory, all 169 Mike workflow definitions, the four Open Legal Products repositories found, and selected workflow upstreams. This is source/licence screening, not full clearance of every product's dependencies or ownership history.

The implementation follows the user's newer scope: a conversational iMessage agent that returns a redlined Word copy. The README's Mac/notch/Meet/Google Docs vision is a later roadmap; its older Athena name and Word exclusion do not override the user's newer instruction. No application UI was imported.

## Initial import result

68 indexed skills are local: 52 Mike workflows, 10 GRC skills and 6 original Cleo workflows. Six indexed Mike workflows require an authorised user template. Two editing skills are stored separately for future backend integration. The active collection is about 1.25 MB of text including references; it is loaded on demand rather than injected wholesale.

The full directory contains 50 MIT labels. Source screening found 38 directory rows with an MIT root/declaration (including duplicate product listings); this is not 38 cleared MIT-only software stacks. The complete row-by-row evidence is in [legaloss-directory-audit.csv](legaloss-directory-audit.csv). All 169 Mike decisions are in [mike-workflow-audit.csv](mike-workflow-audit.csv).

## Why the whole Mike library was not copied

| Group | Workflows | Result |
| --- | ---: | --- |
| Standalone assistant workflows | 25 | MIT text imported; six require user templates; binary templates excluded |
| Standalone tabular schemas | 11 | MIT text/schema imported; used for structured analysis, no UI |
| China PIPL | 4 | MIT text imported, jurisdiction-specific |
| Australia digital | 6 | MIT text/schema imported, jurisdiction-specific |
| Singapore digital | 6 | MIT text/schema imported, jurisdiction-specific |
| Finnish law | 80 | Upstream MIT verified; outside current scope, not imported |
| MateMatic EU AI / GDPR / verification | 14 | Held: upstream per-skill Apache licences despite MIT curation root |
| German liquidity | 20 | Held: named upstream currently Apache; separate MIT permission/version not established |
| Polish law | 3 | Held: named source is in AGPL Patron; no relevant MIT exception established |

Mike's [root licence](https://github.com/open-legal-products/mike-workflows/blob/20bed204ce9ef07e1bc2df0b16b35ee8ad997fb1/LICENSE) permits reuse, but its [provenance policy](https://github.com/open-legal-products/mike-workflows/blob/20bed204ce9ef07e1bc2df0b16b35ee8ad997fb1/PROVENANCE.md) says more-specific upstream licences must be respected.

The MateMatic upstream explicitly distinguishes MIT curation from [Apache-licensed skills](https://github.com/matematicsolutions/awesome-matematic-skills-en/blob/main/NOTICE); individual SKILL.md and LICENSE files were checked. The [German upstream licence](https://github.com/Klotzkette/claude-fuer-deutsches-recht/blob/main/LICENSE) is Apache-2.0. Patron's [licensing decision](https://github.com/matematicsolutions/patron/blob/main/governance/adr/0002-dual-license-agpl-shell-mit-connectors.md) places its frontend/backend under AGPL and limits MIT to separate connectors. The cited Polish source path is frontend/src/app/components/tabular/columnPresets.ts.

These are unresolved permission/provenance discrepancies, not findings that an author infringed copyright. Authors may separately license material they own. No specific separate grant or historical MIT snapshot was established in this review, so those copies are withheld under the user's MIT-only criterion.

## Four Open Legal Products repositories

| Repository | Actual terms checked | Cleo treatment |
| --- | --- | --- |
| open-legal-products/mike | AGPL-3.0 | Application not imported |
| open-legal-products/mikegc | AGPL-3.0 | Application not imported |
| open-legal-products/mike-workflows | MIT root, with upstream inconsistencies above | Selective import only |
| open-legal-products/mikegc-workflows | Apache root; five copied MIT workflows explicitly identified in NOTICE | Use the five originals from mike-workflows; its three new Apache workflows excluded |

MikeGC's NOTICE explicitly identifies proofread, compare-documents, extract-key-terms, draft-from-template and commercial-agreement-tabular-review as copied MIT workflows. A root Apache licence therefore does not make those particular originals Apache-only either. [Source NOTICE](https://github.com/open-legal-products/mikegc-workflows/blob/39a806580fc5dcfd5605e564a62a5dd98855f2ca/NOTICE).

## Directory labels that need correction

| Directory entry | Directory says | Source evidence |
| --- | --- | --- |
| Prowler | MIT | Apache-2.0 |
| Privado | MIT | LGPL-3.0 |
| Blackstone | MIT in one duplicate | Apache-2.0 |
| Comply | MIT | Apache-2.0 |
| CISO Assistant | MIT | AGPL/commercial, with a narrow MIT n8n subtree |
| OpenSign | MIT | AGPL with directory/third-party exceptions |
| Bearer | MIT | Elastic License 2.0 |
| PatZilla | MIT | AGPL-3.0 |
| PolicyEngine US | MIT | AGPL-3.0 |
| doc.haus | MIT | GPL-3.0 root; separate LICENSE.opencode does not relicense whole repository |
| eyecite | MIT | BSD-2-Clause |
| Courtbot | MIT | ISC |
| AI Legal Assistant for Claude Code | MIT | No root licence or README licence grant found |
| Indian LawyerGPT | MIT | No root licence or README licence grant found |
| Legal Crawler | MIT | No root licence; README points to source-specific terms |
| immudb | Apache | Business Source License |
| docassemble | AGPL in one duplicate | MIT root |
| OLDP | AGPL | MIT root |
| CommonAccord | Other | MIT root; individual source-form provenance still matters |
| Probo | Other | MIT root, but third-party runtime data includes Apache terms |

Every row's exact repository and licence URL is in the CSV. No badge was treated as permission by itself. Some directory sources are stale: the contract-review-agent redirect remains unresolved, pypatent and A2J-Viewer returned 404, and patent workflow repositories moved. Those are recorded as unresolved instead of being cleared.

## Other skills and components considered

- **GRC skills:** 10 selected MIT text skills imported from Hemant Naik's repository. No ISO standards, SIG questionnaire, software scanner, certification platform or framework logo was imported. The skills are not evidence of legal compliance or certification. Remaining framework packs were not imported as they are outside the current contract focus and may require separate standards-content review. [Licence](https://github.com/Sushegaad/Claude-Skills-Governance-Risk-and-Compliance/blob/aab13e1eb1dbf3b537b66f98d9b5eb52db0a7c25/LICENSE).
- **Adeu:** MIT agent skill is relevant to genuine Word revisions; its text and references are optional only. No engine, MCP server, Python package or Node package was installed. [Skill licence](https://github.com/dealfluence/adeu/blob/557eb3f924e395948ccf6e3f8cb9404da9e39738/skills/adeu-redlining/LICENSE.txt).
- **legal-redline-tools:** MIT agent instructions optionally retained. Its engine would be a separate implementation/dependency decision. [Licence](https://github.com/evolsb/legal-redline-tools/blob/1dbc70ddfdf594fc4699c31b9077d15e74be56a0/LICENSE).
- **Claude Legal Skill:** root MIT verified, but advertised CUAD/LegalBench/ContractEval lineage was not fully traced and the numerical market benchmarks are not validated. Not imported wholesale.
- **Master Claude for Legal:** public source carries an MIT grant from HAQQ Legal AI and contributors. This is distinct from the user's decompiled app. It includes webinar transcripts/direct quotes and assumptions about Claude/Office; third-party transcript/quote rights were not established. No bulk import, and no conclusion that the authors' own procedural material is forbidden. [Licence](https://github.com/sboghossian/master-claude-for-legal/blob/b5dde5f9d789becc28f33321c9cd29bdb27751dc/LICENSE).
- **Python-Redlines, Docxodus, pdfplumber, CiteURL:** root MIT candidates for future backend functions, not extra conversational instructions. No engine added during this import.
- **OpenContracts, Suzie, OLAW, LawLens, GraphRAG, docassemble, Probo and similar platforms:** screened in the directory; not imported because the request is for Cleo's reusable skills. Root MIT does not establish a fully MIT dependency stack.
- **eyecite/Juriscraper:** BSD rather than MIT. Useful commercially under their own terms, but excluded from this strict MIT import.
- **Patent-specific tools and skills:** catalogued but not imported into a contract-redlining agent.
- **Datasets, court content, pretrained models, CommonAccord forms:** each needs its own rights review; code licensing does not license the data.

## What “MIT” allows here

The [MIT licence](https://opensource.org/license/mit) allows commercial reuse and modification subject to retaining its copyright and permission notice. The copied notices and author metadata are retained. A commercial Cleo product does not have to become MIT merely because it uses MIT components.

Apache, BSD and ISC can also permit commercial use, but they remain their own licences; they were not relabelled MIT to satisfy this request. AGPL likewise is not a blanket commercial ban, but brings different obligations that this import deliberately does not adopt. [Apache terms](https://www.apache.org/licenses/LICENSE-2.0).

No guarantee of “zero upstream problems” is possible from a public repository scan. This review checks observed grants and visible provenance; it does not verify every contributor's chain of title, every past revision, all third-party assets, all transitive dependencies or every jurisdiction's law. Before shipping a specific engine or a particular dataset, audit that pinned dependency graph and its actual assets. For this change, only the selected text and schemas were copied.

## Local implementation and verification

The local backend serves an authenticated searchable catalog and hash-verified reference loader. Cleo's instructions describe how to select a few relevant skills, retain private strategy, avoid invented market positions, and route exact edits through the existing Word tool. Docker now copies the skills directory.

All 29 local tests pass under Node 24.19.0 and type checking passes. The initial test attempt used the shell's Node 20 and could not execute TypeScript; rerunning under the project's existing Node 24 resolved that environment mismatch. Tests verify local mechanics, not the legal quality of generated reviews.

Keiki registration, deployment and a live iMessage redlining/delivery run are pending. No remote configuration, payment, publication or deployment occurred. No Git remote is configured, so a main fetch or personal-account PR could not be completed. Existing unfinished changes were preserved.

See [skills/legal/README.md](../skills/legal/README.md), [manifest](../skills/legal/manifest.json) and [tool contract](../config/cleo-skill-tools.json). Raw source evidence is retained locally at /Users/vedantmishra/.codex/visualizations/2026/10/31/01a18fd4-480c-72e1-9f54-f2872f5703f8.
