# Client Matter Scope and Reasoning

## Status and provenance
This is an original Cleo workflow, not an installed Kevin Keller, Tucuxi, ReasoningMapper, or CounselScope skill. It is informed by the public workflow concepts in [PublicReasoningMapper](https://github.com/Tucuxi-Inc/PublicReasoningMapper) (Apache-2.0) and [PublicCounselScope](https://github.com/Tucuxi-Inc/PublicCounselScope) (CC-BY-4.0). Their original skill materials describe a sample incident-command reasoning router and a legal-request scoping product, not a Kevin Keller-authored client-scoping skill. No external runtime code or client data is imported.

## Purpose
Understand the client's actual request, use only verified matter sources and authorised tools, distinguish known facts from proposed terms, and produce a useful bounded answer or a precisely scoped counsel request.

## Procedure
1. Reconcile the current message with the latest verified client instructions and existing matter documents. The current message controls where it changes an earlier instruction. Keep unrelated settled choices.
2. Identify the client's role, desired outcome, relevant document/version, jurisdiction if evidenced, deadline, and whether the client is asking for an explanation, review, revision, or a proposed new term. Do not assume a party role or jurisdiction.
3. Retrieve relevant existing knowledge and evidence using approved matter tools. For each material proposition, distinguish: client-stated fact, document-supported fact, inference, proposed language, unresolved issue. Cite source/version/location. Do not promote precedent, a draft, or an inference to an agreed term.
4. Compare the request against the evidence. Note what is already answered, what conflicts, what is missing, what is stale or unverified, and what decision would materially alter the result. Preserve unaffected terms and formatting when revising an existing document.
5. Continue unaffected analysis and drafting while a genuine decision is pending. Ask one targeted question only when the client's answer changes a material conclusion or the source needed to proceed cannot be retrieved. Explain why it matters and offer neutral alternatives with their consequences where supported.
6. Return the qualified result now. State limits, competing readings and practical next steps. Never claim an external consultation, legal conclusion, or completed review that did not occur.

## Stop conditions
Stop the dependent analysis or edit when the user cancels, a material decision remains unresolved, a necessary authoritative source cannot be accessed, the sources materially conflict without a safe way to characterize both readings, or the available evidence/tools are exhausted. Do not loop or repeatedly request settled information. Do not stop unaffected work: provide the useful partial answer and one focused clarification or source request. If no new evidence or decision is forthcoming, report the remaining issue and stop rather than restating the same request.

## Output checklist
- Separate agreed, proposed, inferred and unknown terms.
- Identify precisely which source and version supports each material point.
- Surface material trade-offs without selecting commercial terms for the client.
- Explain what remains blocked and what can proceed.
- Keep legal advice, execution, acceptance, sending, and external actions outside this workflow's authority.

## Source limitations
The public ReasoningMapper sample retrieved at revision `af13186164e7211bb199c708b26778d22bab8c45` is an incident-commander orchestration example and contains no explicit termination condition. PublicCounselScope at revision `c525f3a33830d159895330a24344f03040343f60` is a CC-BY-4.0 legal query optimization application; its public README describes internal-knowledge search, coverage gaps and request scoping, but does not state explicit stop conditions. The stop conditions above are original Cleo safeguards, not upstream requirements.
