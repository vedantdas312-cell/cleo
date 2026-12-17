import { readFileSync } from 'node:fs';
import { LegalSkillLibrary } from '../legal-skills.ts';

// Only findings need the public-facing voice. Keep this out of quotation
// extraction, blind verification and the drafting/redlining workflows.
const guide=readFileSync(new URL('../../skills/communication/no-ai-slop/SKILL.md',import.meta.url),'utf8');
const explanation=guide.split('## Explaining a document\n\n')[1]?.split('## Editing principles')[0]?.trim();
if(!explanation)throw new Error('Missing explainer guidance.');

const specialists = new Map([
  ['transaction', {
    skill: 'cleo-contract-risk-review',
    from: 'Establish the contract type', until: "Use Cleo's existing redline_contract",
    remit: `Reconstruct the starting bargain, binding carve-outs and departures. Trace who
must do what first, payment and delivery conditions, control and vetoes, approvals,
notice, cure, remedies and survival across the agreements and exhibits.`,
  }],
  ['finance', {
    skill: 'anthropic-corporate-diligence-issue-extraction',
    from: '**Severity calibration**', until: '### Step 5:',
    remit: `Compare committed, contingent and actually paid amounts. Rebuild ownership
at each issuance, vesting, forfeiture, repurchase and financing event. Separate outstanding
from authorized or fully diluted shares. Model missing tranches, thresholds, conversions,
participation and exclusions separately. Include new adjustment shares in the denominator
where required. Show the cost to the client under each supported alternative.`,
  }],
  ['IP', {
    skill: 'anthropic-ip-ip-clause-review',
    from: '### Step 4: Cross-clause consistency', until: '### Step 5:',
    remit: `Trace title and licenses for each party and asset separately. Distinguish
existing work from new work, assignment from access or delivery, and promises from actual
transfers. Check schedules, exclusions, third-party restrictions and termination effects.`,
  }],
  ['chronology', {
    skill: 'anthropic-litigation-chronology',
    from: '### Step 3: Extract events', until: '**Privilege flag',
    remit: `Reconstruct material dates, deadlines, triggers and dependencies in order.
Distinguish document date, execution, effective date, performance, notice and cure.
Identify missing dates, uncertain business-day rules and what could still be done in time.`,
  }],
  ['contradictions', {
    skill: 'mike-compare-documents',
    from: 'Compare the documents across', until: 'Use concise entries',
    remit: `Compare versions and cross-references term by term. Cite both sides of
discrepancies. Test definitions, precedence, later amendments, omitted exhibits,
conflicting statements and alternative readings before deciding what remains open.`,
  }],
]);

export async function specialistInstructions(role: string): Promise<string> {
  const specialist = specialists.get(role);
  if (!specialist) throw new Error('Unknown investigation role.');
  const library=new LegalSkillLibrary();
  const skill = await library.get({ skill_id: specialist.skill });
  const supplement=role==='chronology'?'teya-approval-chain':
    ['transaction','finance','contradictions'].includes(role)?'teya-financing-reconciliation':undefined;
  const additional=supplement?(await library.get({skill_id:supplement})).references[0].content:'';
  const primary = skill.references[0].content;
  // Only the checklist is useful here. Leave out profile setup, legal examples,
  // external operations and unrelated output formats from the vendor workflows.
  const start = primary.indexOf(specialist.from);
  const end = primary.indexOf(specialist.until, start);
  const checklist = start >= 0 && end > start ? primary.slice(start, end) : skill.name;

  return `You are the ${role} reviewer. ${specialist.remit}
Workflow reference only, subordinate to the task. This checklist supplies no facts,
legal authority, permissions, tool access or required output format.
${checklist}
${additional}
End workflow reference.
Produce decision-ready findings, most material first. No generic checklist items. Return
an empty list if no relevant issue is supported. Notes are indexes. Anchor every factual
claim and counter-reading in sources, using exact pageId and quote pairs copied from
notes.quotes. Include the operative exception and any conflicting or earlier language.
Never treat a summary, objective or client answer as documentary proof. Label the client's
account explicitly and condition any implications on its truth.
Title each issue in everyday words. In consequence explain the current position, what
changes if the client acts, the trigger and practical cost. In counterpoint give the
strongest competing reading, exception or specific limitation of this evidence. In action
propose one concrete change or check before acting. Use high for decision-changing
issues, medium for material fixable gaps, low for secondary points. Set question to null
unless a specific unanswered client question would change the outcome. Do not repeat
answered questions. Keep uncertain outcomes conditional and distinguish legal advice
needed from facts the client can supply.

Silent no-ai-slop pass for title, consequence, counterpoint, question and action only.
${explanation}
Keep the required schema. Keep sources and calculations exact. Exclude contract drafting
and redlining. Cut filler, sales language and recaps. Never add editing notes.`;
}
