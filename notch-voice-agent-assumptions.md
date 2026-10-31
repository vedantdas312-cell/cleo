# Notch voice agent: assumptions and build boundaries

> Product direction superseded on 30 October 2026 by [hackathon-product-scope.md](hackathon-product-scope.md): Glide-based visual contract review, Google Meet via Attendly, and shared matter memory. Sentient is no longer the selected foundation. The analysis below records the earlier options.

Prepared 30 October 2026 using the identify-assumptions-new skill. This is a discovery assessment, not a legal clearance or a tested implementation.

## Product scope

Confirmed: a Mac notch interface that stays available, with a hotkey to speak. No continuously listening microphone or proactive background agent. Sentient OS is a possible starting point; HeyClicky is a product reference the user already has.

The likely reverse-engineering tool is [morluto/rea — Reverse Engineer Anything](https://github.com/morluto/rea). Its README identifies that repository as the official source. No tool was installed and no HeyClicky binary was inspected.

Still undecided: private prototype versus public/commercial distribution; open-source versus proprietary code; first target customer; first three workflows; whether the assistant advises, performs actions, or both. Use Italy/EU as a provisional legal lens, not a conclusion about governing law or every market where the app might be sold.

Working product hypothesis: people who regularly interrupt desktop work to ask an AI for help would use an assistant that appears immediately, accepts a spoken request, and uses only context they deliberately share.

## Decisions before implementation

### 1. Sentient is usable, but its licence matters

Sentient is AGPL-3.0. Private local modification is generally possible without publishing it. Distributing a covered derivative requires AGPL compliance, including corresponding source and notices. Modified versions used remotely over a network have an additional source-offer obligation. Charging money is permitted; AGPL does not mean noncommercial only. Copying UI code can still create a derivative after removing other features. The scope of the combined work needs assessment; unrelated independent software is not automatically covered. [Licence, sections 2, 4–6 and 13](https://github.com/Sentient-OS-Labs/sentient-os/blob/main/LICENSE).

Sentient offers a separate commercial licence. Choose an AGPL-compatible fork, negotiate that licence for proprietary reuse, or independently build your own UI without copying its code/assets. Its licensing summary should not be read as requiring every private company experiment to be published. [Sentient licensing options](https://github.com/Sentient-OS-Labs/sentient-os/blob/main/LICENSING.md).

The README describes a notch, hotkey speech, computer use, local knowledge processing and overnight scheduling. It currently lists Apple silicon and macOS 15.4+ as requirements. This establishes relevant starting features, not easy separation: removing ingestion, scheduling, onboarding dependencies and associated permissions needs a code-level dependency review. That review has not been performed. [Sentient README](https://github.com/Sentient-OS-Labs/sentient-os).

### 2. ChatGPT sign-in has a documented Codex route

OpenAI documents app-server as an integration interface for custom products, including authentication, history, approvals and streamed events. Its managed ChatGPT login handles OAuth and refreshes credentials. A prototype could use your notch interface as a client of a local Codex process. Give the client its own identity; let Codex manage login rather than copying credentials from other applications. Current documentation marks the app-server command/WebSocket transport experimental and unsupported for production workloads, so technical maturity remains a release risk. [Official app-server documentation](https://developers.openai.com/codex/app-server).

[Jcode's authentication notes](https://github.com/1jehuang/jcode/blob/master/OAUTH.md) describe subscription-backed calls to the Codex backend and a separate API-key route. They establish how Jcode works, not an OpenAI commercial permission grant for any third-party voice service. Do not base the product's rights or availability on reproducing Jcode's private-backend requests.

Separate the capabilities:

| Need | Candidate route | What remains unproven |
| --- | --- | --- |
| User signs into Codex with ChatGPT | Official managed app-server login | Appropriate release terms, eligible accounts, quotas and production stability for this product |
| Spoken request becomes text | Local speech recognition or a separately authorised speech API | Accuracy, supported hardware/languages, latency and data handling |
| Agent reasons and performs allowed tasks | Codex through the documented interface, or a public model API | Whether its tools fit the desired desktop tasks; login alone does not provide computer control |
| Assistant speaks back | Local speech synthesis or a speech API | Voice quality and interruption behaviour |
| Natural speech-to-speech conversation | Public Realtime API | API credentials, usage costs and integration work |

The [Realtime guide](https://developers.openai.com/api/docs/guides/realtime) describes a separate voice API with session credentials. Codex login does not establish entitlement to that API or to ChatGPT's consumer voice service. ChatGPT and API billing remain separate. Eligible subscriptions may currently claim API credits, but that requires activation and does not turn a Codex OAuth token into an API credential. [Billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform), [eligible API credit benefit](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions).

OpenAI's consumer terms restrict automated extraction and bypassing restrictions. Read those together with the documented integration surface and applicable service terms; they are not a reason to declare all Codex integrations forbidden, nor does working authentication establish unrestricted permission. Obtain clarification for any commercial use that goes beyond the documented scope. [Europe terms](https://openai.com/policies/eu-terms-of-use/).

### 3. REA is a tool, not permission to reproduce HeyClicky

REA connects agents to application and binary analysis tools. Its MIT licence covers REA itself; it does not license the target application or automatically grant rights to generated reconstructions. Backend tools may have separate licences. [REA README](https://github.com/morluto/rea), [REA licence](https://github.com/morluto/rea/blob/main/LICENSE).

EU software law distinguishes ideas/functionality from protected expression. Article 5(3) permits a lawful user to observe, study or test during acts they are entitled to perform. Article 6 has a narrower decompilation exception for necessary interoperability, with conditions; building a competitor is not itself that exception. Article 8 limits contractual overrides of specified exceptions, while preserving other areas of law. [Directive 2009/24/EC](https://eur-lex.europa.eu/legal-content/EN/ALL/?uri=CELEX%3A32009L0024).

The CJEU's SAS decision supports the functionality/expression distinction. Its BSA decision recognises that an original graphical interface can receive copyright protection under general copyright rules. A new implementation should therefore also have an independently created appearance, wording and assets. [SAS case summary](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=celex%3A62010CJ0406_SUM), [BSA judgment](https://eur-lex.europa.eu/legal-content/EN/TXT/PDF/?uri=celex%3A62009CJ0393).

Recommended research method:

1. Use HeyClicky normally and document user-visible requirements: trigger, context selected, response, cancellation and failure states.
2. Write those requirements in original words. Avoid extracting implementation code, hidden prompts, bundled art, sounds or other proprietary material into the build inputs.
3. Implement from that behavioural specification, public platform documentation and appropriately licensed components. Keep a record of sources and original design decisions.
4. Do not feed decompiled code into an AI and treat a rewrite as proof of independent creation. A separate build session is not automatically a legally sufficient clean-room process.
5. If a specific interoperability problem genuinely needs binary analysis, define that problem and have the applicable licence, method and legal basis reviewed before proceeding.

I could not verify HeyClicky's applicable end-user licence/terms from the public pages checked. Owning a paid copy does not settle that question. Patent, design, trademark, trade-secret and unfair-competition issues were not cleared. For distribution, an Italian/EU software-IP lawyer should review the concrete feature list and research method; nobody can promise zero legal trouble.

HeyClicky's published Mac page already describes hotkey-triggered screen context and a notch interface. The broad interaction concept can be studied without decompiling it. These are vendor statements, not behaviour verified in the installed app. [HeyClicky for Mac](https://www.heyclicky.com/for-mac).

## Three perspectives on failure

**Product manager:** a convenient notch might attract trial without replacing any recurring workflow. “HeyClicky, but mine” does not identify a customer benefit or a reason to pay. Test an outcome such as helping a user understand the current screen without breaking their flow.

**Designer:** users may not understand when the microphone is active, which screen was shared or whether a request is advice versus permission to act. Permission prompts may overwhelm the first session. Test comprehension and recovery, not just visual appeal.

**Engineer:** a full personal-OS fork may contain more background infrastructure than the product needs. Subscription login, speech, desktop control and secure tool execution are separate systems. Prove one complete path before expanding the feature list.

## Assumption register across eight risk categories

Confidence means evidence that the assumption is true, not the size of its risk. High = directly supported; medium = credible but untested here; low = weak evidence; unknown = missing a required decision. All thresholds below are proposed discovery gates, not measured results or industry benchmarks.

| ID / category | Assumption | Confidence | Test and proposed evidence threshold |
| --- | --- | --- | --- |
| V1 — Value | A defined group encounters at least three useful voice-assistance moments each working day. | Low | Interview 8 people from one chosen segment using examples from their last week; seek at least 5 with repeated concrete tasks and an existing workaround. |
| V2 — Value | A notch and speech save enough effort to become a habit. | Low | Five-person, seven-day pilot; seek at least 3 people returning on 4 days and identifying an actual task made easier. Measure task time against their normal method. |
| U1 — Usability | People can invoke, speak, interrupt and dismiss without instruction. | Medium | Five first-use sessions; at least 4 complete all four actions unaided. Observe accidental triggers and focus loss. |
| U2 — Usability | People know what is captured and what the assistant may do. | Low | After onboarding, ask 5 users to explain microphone, screen and action permissions; require all to understand that idle means no microphone capture and that sending requires approval. |
| B1 — Viability | The intended distribution model is compatible with the selected code and research method. | Unknown; critical | Choose private/open-source/proprietary distribution; inventory copied code and assets; verify dependency licences and HeyClicky terms. Resolve any incompatible reuse before distributing. |
| B2 — Viability | Users will pay enough to cover speech/model usage and support. | Low | Measure 100 representative sessions including failures/retries; test a real priced offer with 5 pilot users. Set an acceptable margin before recruiting paid users. |
| F1 — Feasibility | A documented provider integration supports the needed tasks and account lifecycle. | Medium for Codex login; low for the whole product | Isolated prototype covering login, logout, restart, expired session, quota exhaustion and a representative task. Record permission/production limitations separately from technical success. |
| F2 — Feasibility | A lightweight hotkey assistant can be extracted or built with acceptable delay and resource use. | Low | Compare a minimal original shell with a Sentient dependency map. Run 30 end-to-end requests on target hardware; proposed p95 target: first useful response within 3 seconds for simple requests. Also measure idle CPU, memory and battery. |
| E1 — Ethics | Idle/capture behaviour matches the privacy promise. | Low until measured | Inspect microphone sessions, screen-capture calls, logs and network traffic across idle, trigger, cancellation and crash recovery; require zero idle audio/screen capture and no retained raw audio by default. |
| E2 — Ethics | Accidental speech or hostile content cannot silently cause consequential actions. | Low | Test 20 ambiguous/adversarial scenarios; require approval for sending, deleting and purchasing, and reliable cancellation. Enforce checks in tool execution, not only in prompts. |
| G1 — Go-to-Market | One reachable group has a reason to try this despite existing assistants. | Low | Show an outcome-focused demo to 15 qualified people in one community; seek 5 willing to install and complete a task. Do not count video views as demand. |
| G2 — Go-to-Market | Installation, provider setup and permission prompts do not destroy activation. | Low | Observe 5 fresh-machine installs; target 4 users reaching a first useful result within 5 minutes. Record each abandonment point. |
| S1 — Strategy & Objectives | The benefit survives competitors adding a notch or hotkey. | Low | Ask pilot users what specific outcome they would miss. Select one repeatable workflow advantage beyond interface placement; compare against current alternatives on that task. |
| S2 — Strategy & Objectives | The product remains useful if subscription access or upstream code changes. | Low | Test a provider fallback and document migration cost. Reject a plan that depends economically on indefinite private-endpoint access. |
| T1 — Team | The builder can maintain native desktop behaviour, speech and security. | Unknown | Time-box one complete interaction including permissions, failure handling and packaging; identify gaps requiring review or help before scheduling a launch. |
| T2 — Team | Support and release maintenance are manageable alongside development. | Unknown | Run a small beta with an issue log; estimate support minutes per user, reproduce the top failures, and demonstrate an update/rollback procedure. |

The privacy tests are design proposals, not a finding of GDPR compliance. A distributed voice product needs its data flows, legal bases, retention, processors, transfers and bystander handling assessed. Hotkey activation reduces collection but does not eliminate these questions. [EDPB voice-assistant guidance](https://www.edpb.europa.eu/documents/guideline/guidelines-022021-on-virtual-voice-assistants_en).

## Recommended first experiment

Test one journey: hotkey → visible listening state → spoken question → optionally share the current screen → useful answer → dismiss. Keep speech and model providers replaceable. Add tool actions only after the advice flow works and users want them.

Order of work: decide distribution and licensing; choose one customer/problem; test the provider and speech path; prototype the interaction; run the small pilot. Defer overnight ingestion, persistent personal memory and broad desktop automation unless evidence supports adding them.

If proprietary distribution is likely, my recommendation is an original small shell rather than copying Sentient before settling its licence. If an AGPL fork is acceptable, Sentient becomes a viable candidate, subject to dependency review. REA is unnecessary for the first behavioural prototype.

## Evidence limits

Reviewed public project documentation/licences, official OpenAI integration documentation, EU sources and vendor product pages. Some EUR-Lex full-text requests were blocked; indexed official text and case summaries informed the legal overview. No complete source/dependency audit, legal opinion, patent/design search, live OAuth test, speech benchmark, user study or installed-app examination was performed. The workspace had no commits or remote, so there was no upstream main to synchronise. Only this assessment was created.
