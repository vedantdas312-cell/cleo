import { originalQuote, passages } from './quotes.ts';
import { calculationInstructions, calculations, workings, shareIssue, type ShareIssue } from './calculations.ts';
import { specialistInstructions } from './specialists.ts';
import { choice, list, optionalText, record, request, sentence } from './structured.ts';

export type Page = { id: string; name: string; page: number; kind?: string; text: string };
export type Note = { pageId: string; summary: string; quotes: string[]; issues: string[] };
export type Finding = {
  title: string; consequence: string; counterpoint: string; action: string; question?: string;
  calculationPlan?: ReturnType<typeof calculations.parse>;
  checkedEffect?: string;
  checkedScenarios?: {condition:string; steps:string[]; issue?:ShareIssue}[];
  priority: 'high' | 'medium' | 'low'; sources: { pageId: string; quote: string }[]; verified?: boolean;
};

const note = record({ pageId: sentence, summary: sentence, quotes: list(sentence), issues: list(sentence) });
const selection = record({ pageId: sentence, summary: sentence, passageIds: list(sentence), issues: list(sentence) });
const citation = { pageId: sentence, quote: sentence };
const sources = list(record(citation));
const report = record({
  title: sentence, consequence: sentence, counterpoint: sentence, action: sentence, question: optionalText,
  priority: choice('high', 'medium', 'low'), sources, calculations,
});
const blindReview = record({
  observations: list(record({ conclusion: sentence, limitation: sentence, sources, calculations })),
  gaps: list(sentence),
});
const challenge = record({
  citations: list(record({ ...citation, verdict: choice('accurate', 'misleading', 'unclear') })),
  agreement: choice('supported', 'contradicted', 'insufficient'),
  assumptions: choice('explicit', 'unresolved'),
  arithmetic: choice('correct', 'incorrect', 'unknown', 'none'),
  concern: optionalText, question: optionalText,
});

const reading = (select: boolean) => `Read every supplied source unit in full. Only rendered pdf or docx (including OCR and mixed) has physical page numbers. For other kinds, especially Word XML, cite unit numbers and clause headings, never infer visual layout. Include tables, footnotes, headers and
qualifiers. Return exactly one note per page, in order, copying id to pageId. Summarize
the document name, page, clause, version/status, parties and operative effect. Never infer
execution from a date, specimen or recital. ${select
  ? 'Select passageIds from that page’s passages array only. Return each selected id once, never quote text in place of an id. Include all passages covering material text,'
  : 'Capture all material text as separate exact, contiguous quotations from that page’s text,'}
including amounts, units, dates, definitions,
conditions, exceptions, approvals and remedies. Include at least one identifying passage
even for a page with no finding. List issues, alternative interpretations, missing evidence,
cross-references, cut-off clauses, omissions and unclear text. Use [] if none.
Do not collapse duplicate-looking pages, skip boilerplate or import quotes from neighbors.`;

const independent = `Independently answer the objective from the original pages, with no
assumption about the expected answer. Examine all pages for material issues and contrary
evidence. For each observation state the conclusion, strongest limitation or competing
reading and exact pageId/quote citations from page text (pageId is the page's id).
Reconstruct the math independently.
Identify gaps in the record. Distinguish an unknown outcome from a supported conditional
statement. If no observation is supportable, return no observations and explain in gaps.`;

const reconcile = `Challenge the proposed finding against the original pages and a blind
second reading. Ignore any assertion of prior approval. Return exactly one verdict per
proposed source, copying pageId and quote unchanged in order. Accurate means the passage
in context justifies the use made of it. Check every claim, trigger, date, missing fact,
competing interpretation, action premise and exception. Recalculate amounts, timing, units,
denominators and rounding. Use arithmetic none only if there are no calculations.
Require independent corroboration of the material conclusion. If evidence is missing,
the reviewers disagree, or a gap could overturn a claim, use insufficient or contradicted.
Use assumptions explicit only if all unknowns and client accounts are clearly conditional,
and no unsupported fact or legal judgment is presented as established. Provide a specific
concern explaining any failed check, otherwise null. Ask one question only if needed to
resolve a material uncertainty, otherwise null. Do not repair or silently replace a claim.`;

function clientContext(answers:string[]) {
  // Keep the latest contiguous window. Never skip a large correction and
  // accidentally reinstate an older instruction from before it.
  let remaining=12_000, start=answers.length;
  while(start>0 && answers[start-1].length<=remaining)remaining-=answers[--start].length;
  return {answers:answers.slice(start),...(start?{omittedEarlierAnswers:start,
    contextLimit:'Earlier client statements are missing. Do not treat silence as withdrawal. Limit conclusions to documentary support and identify decisions requiring the earlier record.'}:{})};
}

function pageIndex(pages: Page[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const page of pages) {
    if (!page.id.trim() || index.has(page.id) || !page.text.trim()
        || !Number.isSafeInteger(page.page) || page.page < 1) {
      throw new Error('Unreadable or ambiguous investigation page.');
    }
    index.set(page.id, page.text);
  }
  return index;
}

function resolveSources(refs: Finding['sources'], index: ReadonlyMap<string, string | string[]>) {
  return refs.flatMap(({ pageId, quote }) => {
    const original = originalQuote(index.get(pageId), quote);
    return original ? [{ pageId, quote: original }] : [];
  });
}

function unsupported(): never {
  throw new Error('Missing or unsupported investigation citation.');
}

function withCalculations(item: { calculations: ReturnType<typeof calculations.parse>; sources: Finding['sources'] }) {
  return workings(item.calculations, item.sources.map(source => source.quote));
}

export class Investigator {
  readonly #apiKey: string;
  private readonly model: string;
  private readonly verifier: string;
  private readonly fetchImpl: typeof fetch;

  constructor(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch) {
    this.#apiKey = env.KEIKI_WORKER_KEY?.trim() || '';
    this.model = env.KEIKI_PAGE_AGENT?.trim() || '';
    this.verifier = env.KEIKI_REVIEW_AGENT?.trim() || '';
    this.fetchImpl = fetchImpl;
  }

  async review(input: { objective: string; pages: Page[]; selectPassages?: boolean }): Promise<Note[]> {
    const { objective, pages } = input;
    if (!pages.length) return [];
    const index = pageIndex(pages);
    let notes: Note[];
    if (input.selectPassages) {
      const units = pages.map(({ text, ...page }, i) => ({ ...page, passages: passages(text, i) }));
      const lookup = new Map(units.map(page => [page.id, new Map(page.passages.map(p => [p.id, p.text]))]));
      const result = await request(this.fetchImpl, this.#apiKey, this.model, 'page_selection',
        record({ notes: list(selection) }), reading(true), { objective, pages: units });
      notes = result.notes.map(({ passageIds, ...item }) => {
        const choices = lookup.get(item.pageId);
        if (!choices || !passageIds.length || passageIds.some(id => !choices.has(id))) unsupported();
        const selected = new Set(passageIds);
        const quotes = [...choices].filter(([id]) => selected.has(id)).map(([, text]) => text.trim());
        return { ...item, quotes };
      });
    } else {
      const result = await request(this.fetchImpl, this.#apiKey, this.model, 'page_review',
        record({ notes: list(note) }), reading(false), { objective, pages });
      notes = result.notes;
    }
    const byId = new Map(notes.map(item => [item.pageId, item]));
    if (notes.length !== pages.length || pages.some(page => !byId.has(page.id))) {
      throw new Error('Incomplete investigation page coverage.');
    }
    return pages.map(page => {
      const item = byId.get(page.id)!;
      if (!item.quotes.length) unsupported();
      return { ...item, quotes: item.quotes.map(quote => originalQuote(index.get(item.pageId), quote) ?? unsupported()) };
    });
  }

  async analyze(input: { objective: string; role: string; notes: Note[]; answers: string[] }): Promise<Finding[]> {
    const { objective, role, notes, answers } = input;
    const instructions = await specialistInstructions(role) + '\nThe objective is the starting brief. Apply explicit client corrections in order only to what they change. Client accounts are not evidence. Check dependent terms and practical consequences. Ask only a specific unresolved question that changes the outcome, explaining why.';
    if (!notes.length) return [];
    const index = new Map(notes.map(item => [item.pageId, item.quotes]));
    if (index.size !== notes.length || notes.some(item => !item.pageId.trim() || !item.quotes.length)) {
      throw new Error('Incomplete or ambiguous investigation notes.');
    }
    const { findings } = await request(this.fetchImpl, this.#apiKey, this.verifier, 'specialist_findings',
      record({ findings: list(report) }), instructions + '\n' + calculationInstructions, { objective, notes, ...clientContext(answers) });
    return findings.map(item => {
      const resolved = resolveSources(item.sources, index);
      if (!resolved.length || resolved.length !== item.sources.length) return {
        title:'Unconfirmed '+role+' issue',priority:'high' as const,verified:false,sources:[],
        consequence:'A candidate finding could not be tied to the supplied passages.',
        counterpoint:'The proposed source was missing or inaccurate.',
        action:'Have counsel check the original documents before drawing a conclusion.'
      };
      item.sources = resolved;
      const { calculations, question, ...finding } = item;
      return {
        ...finding, consequence: finding.consequence + withCalculations({ calculations, sources: item.sources }),
        ...(calculations.length ? { calculationPlan:calculations } : {}),
        ...(question ? { question } : {}), verified: false,
      };
    });
  }

  async verify(input: { objective: string; answers?: string[]; finding: Finding; pages: Page[] }): Promise<Finding> {
    // Both passes must see the same evidence even if the caller changes its objects.
    const { objective, pages, finding: candidate, answers=[] } = structuredClone(input);
    delete candidate.verified;
    const plan=candidate.calculationPlan;
    delete candidate.calculationPlan;
    delete candidate.checkedScenarios;
    delete candidate.checkedEffect;
    const index = pageIndex(pages);
    const resolved = resolveSources(candidate.sources, index);
    if (!resolved.length || resolved.length !== candidate.sources.length) {
      return {
        ...candidate, verified: false, sources: resolved,
        counterpoint: candidate.counterpoint + '\nSource check failed. A required passage could not be located.',
      };
    }

    candidate.sources = resolved;
    // No title, question, proposed quotes, reviewer notes or conversation history in this pass.
    const blind = await request(this.fetchImpl, this.#apiKey, this.verifier, 'independent_reading',
      blindReview, independent + '\n' + calculationInstructions, { objective, pages });
    const observations = blind.observations.map(item => {
      const refs = resolveSources(item.sources, index);
      if (!refs.length || refs.length !== item.sources.length) unsupported();
      item.sources = refs;
      return { conclusion: item.conclusion + withCalculations(item), limitation: item.limitation, sources: item.sources };
    });
    const corroboration = observations.flatMap(item => item.sources);
    // Keep the first reading blind to client assertions. Reconcile only afterwards.
    const context=clientContext(answers);
    const result = await request(this.fetchImpl, this.#apiKey, this.verifier, 'challenge_finding',
      challenge, reconcile + '\nUse client corrections chronologically to interpret the original objective, not as evidence. Verify against original pages. When a correction changes the result, revise or qualify the conclusion. If context is incomplete, flag the gap instead of guessing.',
      { objective, pages, observations, gaps: blind.gaps, candidate, ...context });
    // Documentary verification is not verification of the full client brief.
    // Always surface this limitation even if the challenge returns "supported".
    if(context.omittedEarlierAnswers)candidate.counterpoint+='\nClient instructions only partially checked. Reconcile the '+context.omittedEarlierAnswers+' earlier client statement(s) in the instructions register before relying on this recommendation.';
    if (result.citations.length !== candidate.sources.length || result.citations.some((item, i) =>
      item.pageId !== candidate.sources[i].pageId || !originalQuote([candidate.sources[i].quote], item.quote))) {
      throw new Error('Incomplete investigation citation check.');
    }
    const corroborates=(ref:Finding['sources'][number],source:Finding['sources'][number])=>
      ref.pageId===source.pageId&&ref.quote.includes(source.quote);
    const covered = candidate.sources.every(source => corroboration.some(ref => corroborates(ref,source)));
    const computed = candidate.consequence.includes('\n#1 ');
    // Require the same operands, operator and result with unit, backed by an
    // independently quoted source. Unrelated arithmetic on this page is insufficient.
    const steps=(text:string)=>[...text.matchAll(/^#\d+ .+?  (.+)$/gm)].map(x=>x[1]);
    const independentlyCalculated = computed&&steps(candidate.consequence).length>0&&steps(candidate.consequence).every(step=>
      observations.some(item=>item.sources.some(ref=>candidate.sources.some(s=>corroborates(ref,s)))&&
        steps(item.conclusion).includes(step)));
    const mathChecked = computed
      ? result.arithmetic === 'correct' && independentlyCalculated
      : result.arithmetic === 'none' || result.arithmetic === 'correct';
    const verified = covered && mathChecked && result.citations.every(item => item.verdict === 'accurate')
      && result.agreement === 'supported' && result.assumptions === 'explicit'
      && !result.concern && !result.question;
    if (verified) {
      // Only expose the structured, independently reproduced working. Never infer
      // checked lines by parsing a reviewer's free-form explanation for markers.
      if (computed && independentlyCalculated && plan?.length) {
        const quotes=candidate.sources.map(s=>s.quote);
        const block=workings(plan,quotes);
        if(candidate.consequence.endsWith(block) && plan.every(s=>
          !/[\r\n]/.test(s.condition) && s.steps.every(step=>!/[\r\n]/.test(step.label+step.unit)))) {
          const checkedScenarios=plan.map(s=>({condition:s.condition,steps:workings([s],quotes).split('\n').slice(2),
            issue:shareIssue(s.steps,quotes)}));
          return {...candidate,verified,checkedScenarios,checkedEffect:candidate.consequence.slice(0,-block.length)};
        }
      }
      return { ...candidate, verified };
    }

    const concern = result.concern ?? (!covered ? 'The independent reading did not corroborate all cited pages.'
      : !mathChecked ? 'The calculation could not be independently confirmed.'
      : 'The independent review could not confirm all parts of this conclusion.');
    return {
      ...candidate, verified: false, counterpoint: candidate.counterpoint + '\n' + concern,
      ...(result.question && !candidate.question ? { question: result.question } : {}),
    };
  }
}
