import { createHmac, timingSafeEqual } from 'node:crypto';

// Only explicit routes with reviewed catalog references are eligible. These are
// workflow/topic references, not jurisdictional clearance or template approval.
const STYLE = 'cleo-document-drafting';
const TOPICS = {
  nda: ['anthropic-commercial-nda-review'],
  msa: ['anthropic-commercial-saas-msa-review'],
  dpa: ['anthropic-privacy-dpa-review'],
  terms_of_use: ['general-legal-terms-of-use'],
  privacy_policy: ['general-legal-privacy-policy-gdpr', 'general-legal-privacy-policy-us'],
  employment_offer: ['anthropic-employment-hiring-review'],
  employment_policy: ['anthropic-employment-policy-drafting'],
  ai_governance_policy: ['anthropic-ai-governance-policy-starter'],
  convertible_note: ['cooley-series-seed-notes'],
  seed_equity: ['cooley-series-seed-equity'],
  advisor_agreement: ['general-legal-advisor-agreement'],
  cookie_notice: ['general-legal-cookie-notice'],
  business_associate_agreement: ['general-legal-business-associate-agreement'],
  commercial_agreement: ['anthropic-commercial-review'],
} as const;

type DraftType = keyof typeof TOPICS;
const types = Object.keys(TOPICS) as DraftType[];
// Additional routes require the harness's independent review and file checks.
const harnessOnly = new Set<DraftType>(['advisor_agreement','cookie_notice','business_associate_agreement','commercial_agreement']);
const isType = (type: unknown): type is DraftType => typeof type === 'string' && Object.hasOwn(TOPICS, type);
const titleHints: Record<DraftType, RegExp> = {
  nda: /\b(?:nda|non\s*disclosure(?:\s+agreement)?|confidentiality\s+(?:agreement|undertaking))\b/,
  msa: /\b(?:msa|(?:master\s+)?(?:saas|software\s+subscription)\s+agreement|master\s+services?\s+agreement)\b/,
  dpa: /\b(?:dpa|data\s+process(?:ing|or)\s+(?:agreement|addendum))\b/,
  terms_of_use: /\bterms\s+of\s+(?:use|service)\b/,
  privacy_policy: /\bprivacy\s+(?:policy|notice)\b/,
  employment_offer: /\b(?:(?:employment|job|employee)\s+offer|offer\s+(?:of\s+employment|letter))\b/,
  employment_policy: /\b(?:(?:employment|workplace|employee)\s+policy|employee\s+handbook)\b/,
  ai_governance_policy: /\b(?:ai|artificial\s+intelligence)\s+(?:governance\s+)?policy\b/,
  convertible_note: /\b(?:convertible|series\s+seed)\s+notes?\b/,
  seed_equity: /\b(?:series\s+seed\s+(?:preferred|equity|stock)|seed\s+equity)\b/,
  advisor_agreement: /\badvis[oe]r(?:y)? (?:services? )?agreement\b/,
  cookie_notice: /\bcookie (?:policy|notice)\b/,
  business_associate_agreement: /\b(?:baa|business associate (?:agreement|addendum))\b/,
  commercial_agreement: /\b(?:statement of work|sow|(?:pilot|trial|equipment loan|design partner|consulting|distribution|supply|independent contractor) agreement)\b/,
};

const ttlMs = 10 * 60_000;
const receiptPattern = /^v1\.([0-9]{13})\.([a-f0-9]{64})$/;
const mandatoryIds = new Set<string>([STYLE, ...Object.values(TOPICS).flat()]);

export type DraftSkillCaller = {
  owner: string; agent: string; line: string; auth: 'signed' | 'webhook';
  messageId: string | null;
};

function audit(outcome: 'retrieved' | 'retrieval_failed' | 'blocked' | 'verified',
  details: { draft_type?: DraftType; skill_id?: string; reason?: string } = {}) {
  // Call with server-controlled enums and allowlisted IDs only.
  console.info(JSON.stringify({ event: 'draft_skill_enforcement', outcome, ...details }));
}

const required = (type: DraftType) => [STYLE, ...TOPICS[type]];
const route = (type: DraftType) => ({
  draft_type: type,
  required_skill_ids: required(type),
  instruction: 'Call get_review_skill for each required ID and read the actual references before composing. Pass each returned draft_skill_receipt in draft_skill_receipts on the standalone call. These references do not validate local law or authorize use of an unsuitable template.',
});

export function draftSkillRoute(type: unknown, harness=false) {
  return isType(type)&&(harness||!harnessOnly.has(type)) ? { status: 'draft_skill_route', ...route(type) } : {
    status: 'draft_type_unsupported',
    supported_draft_types: types.filter(t=>harness||!harnessOnly.has(t)),
    instruction: 'Confirm the real document type. SAFE, SAFT and client alert are not supported standalone file types, even with a retrieved workflow. If the real type is unsupported, explain the limitation and do not generate a file or relabel it as a supported type.',
  };
}

export class DraftSkillGate {
  private readonly secret: string;
  private readonly clock: () => number;

  constructor(secret: string, clock = Date.now) {
    this.secret = secret;
    this.clock = clock;
  }

  private digest(caller: DraftSkillCaller, skillId: string, expires: number) {
    return createHmac('sha256', this.secret)
      .update(JSON.stringify(['teya-standalone-draft-skill-v1', caller.owner, caller.agent, caller.line,
        caller.auth, caller.messageId, skillId, expires])).digest();
  }

  async retrieve<T extends { id: string; references: { content: string }[] }>(
    skillId: unknown, caller: DraftSkillCaller, load: () => Promise<T>,
  ) {
    if (typeof skillId !== 'string' || !mandatoryIds.has(skillId)) return load();
    try {
      const result = await load();
      // Issue only after the verified library has loaded the actual reference bytes.
      if (result.id !== skillId || !Array.isArray(result.references) || !result.references.length ||
          !result.references.every(ref => typeof ref?.content === 'string' && ref.content.trim())) {
        throw new Error('Missing verified reference content.');
      }
      // Preserve read-only catalog access, but never mint a cross-turn receipt.
      if (!caller.messageId?.trim()) return result;
      const expires = this.clock() + ttlMs;
      const receipt = `v1.${expires}.${this.digest(caller, skillId, expires).toString('hex')}`;
      audit('retrieved', { skill_id: skillId });
      return { ...result, draft_skill_receipt: receipt };
    } catch {
      audit('retrieval_failed', { skill_id: skillId });
      return {
        status: 'draft_skill_unavailable', skill_id: skillId,
        instruction: 'Retry get_review_skill for this ID. If it remains unavailable, tell the user that drafting is blocked. Do not generate or claim the skill was loaded.',
      };
    }
  }

  check(type: unknown, title: string, receipts: unknown, caller: DraftSkillCaller, harness=false) {
    if (!isType(type)||(!harness&&harnessOnly.has(type))) {
      audit('blocked', { reason: 'unsupported_type' });
      return draftSkillRoute(type);
    }
    if (!caller.messageId?.trim()) {
      audit('blocked', { draft_type: type, reason: 'missing_message_id' });
      return { status: 'draft_turn_required', instruction: 'No verified message ID. Stop drafting and retry only from a new inbound message with turn context.' };
    }
    const normalized = title.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(/[^a-z0-9]+/g, ' ');
    const hints = types.filter(candidate => (harness||!harnessOnly.has(candidate))&&titleHints[candidate].test(normalized));
    if(type==='commercial_agreement'&&(hints.some(id=>id!==type)||
      /\b(?:safe|saft|simple agreement for future (?:equity|tokens?)|client alert|financing|securities|convertible|equity investment)\b/.test(normalized))){
      audit('blocked',{draft_type:type,reason:'reserved_instrument'});
      return {status:'draft_type_unresolved',instruction:'Do not relabel a specialized or unsupported document as a commercial agreement.'};
    }
    // The explicit route governs localized and custom titles. Reject clear conflicts.
    if (hints.length && !hints.includes(type)) {
      audit('blocked', { draft_type: type, reason: 'title_type_mismatch' });
      return {
        status: 'draft_type_unresolved',
        ...(hints.length === 1 && { suggested_draft_type: hints[0] }),
        instruction: 'Confirm one supported document type and use its plain document type in the title. Call list_review_skills with that draft_type, retrieve the required references and retry. Do not rename a document to bypass retrieval for its real type.',
      };
    }
    const ids = required(type), now = this.clock();
    // Bound input and reject invalid, duplicate, extra or unrelated receipts.
    const parsed = Array.isArray(receipts) && receipts.length === ids.length
      ? receipts.map(receipt => typeof receipt === 'string' && receipt.length === 81 ? receiptPattern.exec(receipt) : null)
      : [];
    const valid = ids.every(id => parsed.some(match => {
      if (!match) return false;
      const expires = Number(match[1]);
      return expires > now && expires <= now + ttlMs &&
        timingSafeEqual(Buffer.from(match[2], 'hex'), this.digest(caller, id, expires));
    }));
    if (!valid) {
      audit('blocked', { draft_type: type, reason: 'missing_or_invalid_receipts' });
      return { status: 'draft_skills_required', ...route(type) };
    }
    audit('verified', { draft_type: type });
    return null;
  }
}
