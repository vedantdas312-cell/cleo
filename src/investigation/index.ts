import { originalQuote, passages } from './quotes.ts';
import { calculationInstructions, calculations, workings, shareIssue, type ShareIssue } from './calculations.ts';
import { specialistInstructions } from './specialists.ts';
import { investigationWorkflowGuidance, routeInvestigationWorkflow } from './workflow-routing.ts';
import { LegalSkillLibrary } from '../legal-skills.ts';
import { choice, fitsComposedRequest, fitsRequest, IncompleteInvestigation, list, optionalText, record, request, sentence, type LengthCheck } from './structured.ts';
import { coversExactly } from '../review/sections.ts';
import { verificationBatches } from './verification-batches.ts';

export type Page = { id: string; name: string; page: number; kind?: string; text: string };
export type Note = { pageId: string; summary: string; quotes: string[]; issues: string[] };
export type IdentifyingNote = Pick<Note, 'quotes'>;
export type Finding = {
  title: string; consequence: string; counterpoint: string; action: string; question?: string;
  calculationPlan?: ReturnType<typeof calculations.parse>;
  checkedEffect?: string;
  checkedScenarios?: {condition:string; steps:string[]; issue?:ShareIssue}[];
  priority: 'high' | 'medium' | 'low'; sources: { pageId: string; quote: string }[]; verified?: boolean;
};

const analysisTail = `The objective is the starting brief. Apply explicit client corrections in order only to what they change. Client accounts are not evidence. Check dependent terms and practical consequences. Ask only a specific unresolved question that changes the outcome, explaining why. Multiple notes with the same pageId are lossless fragments of one note; consider every fragment and never infer that omitted text is absent.`;
const analysisCoverage = `Check every requiredPageIds entry including those with no issue. Check linked and conflicting terms against supplemental notes, flag unresolved dependencies, then list each reviewed required ID exactly once in covered. Do not list supplemental IDs in covered.`;
export async function specialistAnalysisInstructions(role:string,guidance:string) {
  return (await specialistInstructions(role))+'\n'+guidance+'\n'+analysisTail+'\n'+calculationInstructions+'\n'+analysisCoverage;
}

const note = record({ pageId: sentence, summary: sentence, quotes: list(sentence), issues: list(sentence) });
const selection = record({ pageId: sentence, summary: sentence, passageIds: list(sentence), issues: list(sentence) });
const citation = { pageId: sentence, quote: sentence };
const sources = list(record(citation));
const report = record({
  title: sentence, consequence: sentence, counterpoint: sentence, action: sentence, question: optionalText,
  priority: choice('high', 'medium', 'low'), sources, calculations,
});
const blindObservations=list(record({ conclusion: sentence, limitation: sentence, sources, calculations }));
const blindReview = record({
  observations: blindObservations,
  gaps: list(sentence),
  covered: list(sentence),
});
export type VerificationCheckpoint={load:()=>unknown; save:(value:unknown)=>Promise<void>};
export class VerificationProgress extends Error {}
type AcceptedLength=()=>Promise<void>;
const challenge = record({
  citations: list(record({ ...citation, verdict: choice('accurate', 'misleading', 'unclear') })),
  agreement: choice('supported', 'contradicted', 'insufficient'),
  assumptions: choice('explicit', 'unresolved'),
  arithmetic: choice('correct', 'incorrect', 'unknown', 'none'),
  concern: optionalText, question: optionalText,
});
const batchChallenge=record({
  covered:list(sentence),citations:list(record({...citation,verdict:choice('accurate','misleading','unclear')})),
  concern:optionalText,question:optionalText,
});
function checkCitations(expected:Finding['sources'],actual:Finding['sources']){
  if(actual.length!==expected.length||actual.some((item,i)=>item.pageId!==expected[i].pageId||
    !originalQuote([expected[i].quote],item.quote)))throw new Error('Incomplete investigation citation check.');
}

const reading = (select: boolean) => `Read every supplied source unit or slice in full. A slice may start or end inside a clause. Flag cut-off and dependent terms. Only rendered pdf or docx (including OCR and mixed) has physical page numbers. For other kinds, especially Word XML, cite unit numbers and clause headings, never infer visual layout. Include tables, footnotes, headers and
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

export function clientContext(answers:string[]) {
  // Keep the latest contiguous window. Never skip a large correction and
  // accidentally reinstate an older instruction from before it.
  let remaining=12_000, start=answers.length;
  while(start>0 && answers[start-1].length<=remaining)remaining-=answers[--start].length;
  return {answers:answers.slice(start),...(start?{omittedEarlierAnswers:start,
    contextLimit:'Earlier client statements are missing. Do not treat silence as withdrawal. Limit conclusions to documentary support and identify decisions requiring the earlier record.'}:{})};
}

function analysisContext(objective:string, answers:string[], identifyingNotes:readonly IdentifyingNote[]) {
  const context = clientContext(answers);
  if (context.omittedEarlierAnswers) {
    // Never use the original brief in place of a latest answer that could not fit.
    if (!context.answers.length) throw new IncompleteInvestigation('input_limit');
    // Ordinary history may be omitted, but not a change that still controls
    // workflow selection, including whether a required heading can be used.
    const full = routeInvestigationWorkflow(objective, answers, identifyingNotes);
    const bounded = routeInvestigationWorkflow(objective, context.answers, identifyingNotes);
    if (full.clarify !== bounded.clarify || full.ids.length !== bounded.ids.length ||
        full.ids.some((id, i) => id !== bounded.ids[i])) throw new IncompleteInvestigation('input_limit');
  }
  return context;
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

export async function prepareAnalysisGuidance(input: {
  objective:string; role:string; notes:Note[]; answers:string[]; requiredPageIds:string[];
  identifyingNotes?:readonly IdentifyingNote[];
}) {
  const required = new Set(input.requiredPageIds);
  const identifyingNotes = input.identifyingNotes ?? input.notes.filter(note => required.has(note.pageId));
  const route = routeInvestigationWorkflow(input.objective,
    analysisContext(input.objective, input.answers, identifyingNotes).answers, identifyingNotes);
  const library = new LegalSkillLibrary();
  return investigationWorkflowGuidance(route, input.role, id => library.investigationText(id));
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

  async review(input: { objective: string; pages: Page[]; selectPassages?: boolean;acceptedLength?:AcceptedLength }): Promise<Note[]> {
    const { objective, pages } = input;
    if (!pages.length) return [];
    const index = pageIndex(pages);
    const validate=(items:Note[])=>{
      if(!coversExactly(pages.map(page=>page.id),items.map(item=>item.pageId)))throw new IncompleteInvestigation('invalid');
      for(const item of items)if(!item.quotes.length||item.quotes.some(quote=>!originalQuote(index.get(item.pageId),quote)))unsupported();
    };
    const literalCoverage=(items:Note[])=>{
      validate(items);
      for(const item of items){
        const text=index.get(item.pageId)!;
        const spans=item.quotes.map(quote=>{
          const literal=originalQuote(text,quote)!;
          const start=text.indexOf(literal);
          return {start,end:start+literal.length};
        }).sort((a,b)=>a.start-b.start);
        let end=0;
        for(const span of spans){
          if(span.start>end&&text.slice(end,span.start).trim())unsupported();
          end=Math.max(end,span.end);
        }
        if(text.slice(end).trim())unsupported();
      }
    };
    let notes: Note[];
    if (input.selectPassages) {
      const units = pages.map(({ text, ...page }, i) => ({ ...page, passages: passages(text, i) }));
      const lookup = new Map(units.map(page => [page.id, new Map(page.passages.map(p => [p.id, p.text]))]));
      const selected=(items: ReturnType<typeof selection.parse>[])=>items.map(({ passageIds, ...item }) => {
        const choices = lookup.get(item.pageId);
        if (!choices || !passageIds.length || new Set(passageIds).size!==passageIds.length || passageIds.some(id => !choices.has(id))) unsupported();
        const selected = new Set(passageIds);
        const quotes = [...choices].filter(([id]) => selected.has(id)).map(([, text]) => text.trim());
        return { ...item, quotes };
      });
      const result = await request(this.fetchImpl, this.#apiKey, this.model, 'page_selection',
        record({ notes: list(selection) }), reading(true), { objective, pages: units },
        {validate:result=>{
          validate(selected(result.notes));
          for(const item of result.notes)
            if(!coversExactly([...lookup.get(item.pageId)!.keys()],item.passageIds))unsupported();
        },accepted:input.acceptedLength});
      notes=selected(result.notes);
    } else {
      const result = await request(this.fetchImpl, this.#apiKey, this.model, 'page_review',
        record({ notes: list(note) }), reading(false), { objective, pages },
        {validate:result=>literalCoverage(result.notes),accepted:input.acceptedLength});
      notes = result.notes;
    }
    const byId = new Map(notes.map(item => [item.pageId, item]));
    if (notes.length !== pages.length || pages.some(page => !byId.has(page.id))) {
      throw new IncompleteInvestigation('invalid');
    }
    return pages.map(page => {
      const item = byId.get(page.id)!;
      if (!item.quotes.length) unsupported();
      return { ...item, quotes: item.quotes.map(quote => originalQuote(index.get(item.pageId), quote) ?? unsupported()) };
    });
  }

  async analyze(input: { objective: string; role: string; notes: Note[]; answers: string[]; requiredPageIds?:string[]; acceptedLength?:AcceptedLength; preparedGuidance?:string; identifyingNotes?:readonly IdentifyingNote[] }): Promise<Finding[]> {
    const { objective, role, notes, answers, requiredPageIds=notes.map(note=>note.pageId) } = input;
    if (!notes.length) return [];
    const index = new Map<string,string[]>();
    for(const item of notes){
      if(!item.pageId.trim()||!item.quotes.length)throw new Error('Incomplete or ambiguous investigation notes.');
      index.set(item.pageId,[...(index.get(item.pageId)??[]),...item.quotes]);
    }
    if (new Set(requiredPageIds).size!==requiredPageIds.length || requiredPageIds.some(id=>!index.has(id))) {
      throw new Error('Incomplete or ambiguous investigation notes.');
    }
    if(!requiredPageIds.length||!coversExactly(requiredPageIds,requiredPageIds)||requiredPageIds.some(id=>!index.has(id)))
      throw new IncompleteInvestigation('invalid');
    const required = new Set(requiredPageIds);
    const context = analysisContext(objective, answers, input.identifyingNotes ?? notes.filter(note => required.has(note.pageId)));
    const guidance = input.preparedGuidance ?? await prepareAnalysisGuidance({...input,requiredPageIds});
    const payload = {objective,notes,...context,requiredPageIds};
    if(!fitsRequest(payload,guidance))throw new IncompleteInvestigation('input_limit');
    const instructions = await specialistAnalysisInstructions(role,guidance);
    if(!fitsComposedRequest(payload,instructions))throw new IncompleteInvestigation('input_limit');
    const {findings,covered}=await request(this.fetchImpl,this.#apiKey,this.verifier,'specialist_findings',
      record({findings:list(report),covered:list(sentence)}),instructions,

      payload,{accepted:input.acceptedLength,validate:result=>{
        if(!coversExactly(requiredPageIds,result.covered)||result.findings.some(f=>!f.sources.length||
          resolveSources(f.sources,index).length!==f.sources.length))throw new IncompleteInvestigation('invalid');
      }});
    if(!coversExactly(requiredPageIds,covered))throw new IncompleteInvestigation('invalid');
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

  async verify(input: { objective: string; answers?: string[]; finding: Finding; pages: Page[]; checkpoint?:VerificationCheckpoint;acceptedLength?:AcceptedLength }): Promise<Finding> {
    // Both passes must see the same evidence even if the caller changes its objects.
    const {checkpoint,acceptedLength,...snapshot}=input;
    const { objective, pages, finding: candidate, answers=[] } = structuredClone(snapshot);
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
    const prior=checkpoint?.load();
    const context=clientContext(answers);
    const assemble=(blind:ReturnType<typeof blindReview.parse>,lookup:ReadonlyMap<string,string|string[]>)=>
      blind.observations.map(item=>{
        const refs=item.sources.flatMap(({pageId,quote})=>{
          const unit=lookup.get(pageId);
          const matches=new Set((Array.isArray(unit)?unit:[unit]).map(text=>originalQuote(text,quote)).filter(Boolean));
          const original=matches.size===1?[...matches][0]:undefined;
          return original?[{pageId,quote:original}]:[];
        });
        if(!refs.length||refs.length!==item.sources.length)unsupported();
        return {conclusion:item.conclusion+withCalculations({...item,sources:refs}),limitation:item.limitation,sources:refs};
      });
    type Observations=ReturnType<typeof assemble>;
    const checkReading=(blind:ReturnType<typeof blindReview.parse>,expected:string[],lookup:ReadonlyMap<string,string|string[]>)=>{
      if(!coversExactly(expected,blind.covered)||(!blind.observations.length&&!blind.gaps.length))
        throw new Error('Incomplete independent reading coverage.');
      return assemble(blind,lookup);
    };
    const correcting='\nUse client corrections chronologically to interpret the original objective, not as evidence. When a correction changes the result, revise or qualify the conclusion. If context is incomplete, flag the gap instead of guessing.';
    let calls=0;
    const invoke=async <T>(name:string,schema:{json:object;parse:(value:unknown)=>T},prompt:string,scope:unknown,
      validate:LengthCheck<T>['validate'])=>{
      if(!fitsComposedRequest(scope,prompt))throw new IncompleteInvestigation('input_limit');
      // The dispatcher reserves at most two model calls per verify lease.
      if(checkpoint&&calls>=2)throw new VerificationProgress();
      calls++;
      const value=await request(this.fetchImpl,this.#apiKey,this.verifier,name,schema,prompt,scope,
        {validate,accepted:acceptedLength});
      validate(value);
      return value;
    };
    const saved=prior&&typeof prior==='object'&&'mode' in prior&&prior.mode==='partitioned'&&'steps' in prior
      ?prior.steps as Record<string,unknown>:undefined;
    const small=async()=>{
      // No proposed finding, reviewer notes or client claims in the blind pass.
      const expected=pages.map(page=>page.id);
      const validate=(out:ReturnType<typeof blindReview.parse>)=>{checkReading(out,expected,index);};
      const reusable=prior&&typeof prior==='object'&&'covered' in prior;
      const blind=reusable?blindReview.parse(prior):await invoke('independent_reading',blindReview,
        independent+'\n'+calculationInstructions+'\nReturn each reviewed page ID exactly once in covered, including pages that do not support any observation.',
        {objective,pages},validate);
      const observations=checkReading(blind,expected,index);
      if(!reusable)await checkpoint?.save(blind);
      const result=await invoke('challenge_finding',challenge,reconcile+correcting,
        {objective,pages,observations,gaps:blind.gaps,candidate,...context},
        out=>checkCitations(candidate.sources,out.citations));
      return {observations,result};
    };
    const partitioned=async()=>{
      const steps=saved??{};
      const run=async <T>(key:string,name:string,schema:{json:object;parse:(value:unknown)=>T},prompt:string,
        scope:unknown,validate:(value:T)=>void)=>{
        if(Object.hasOwn(steps,key)){
          const value=schema.parse(steps[key]);validate(value);return value;
        }
        const value=await invoke(name,schema,prompt,scope,validate);
        steps[key]=value;
        await checkpoint?.save({mode:'partitioned',steps});
        return value;
      };
      const local=(batch:Page[])=>candidate.sources.filter(s=>batch.some(p=>p.id===s.pageId&&p.text.includes(s.quote)));
      const blindScope=(batch:Page[])=>({objective,pages:batch});
      const localScope=(batch:Page[])=>({objective,pages:batch,candidate:{...candidate,sources:local(batch)},...context});
      const batchReadingPrompt=independent+'\n'+calculationInstructions+'\nReturn each reviewed sliceId exactly once in covered. Cite original page IDs. Include material contrary evidence and gaps; be concise.';
      const batchChallengePrompt='Check this finding against every original slice in this batch. List all reviewed sliceIds once in covered, and give one verdict per supplied candidate source, in order. Cite only supplied page IDs and quotes. Identify any actual contradiction, missing qualifying context or unresolved uncertainty this batch reveals as concern and a specific question if needed. If none use null. Do not treat absence of a proposed source in this batch as contradictory; other batches are reviewed separately.'+correcting;
      const batches=verificationBatches(pages,candidate.sources,batch=>fitsComposedRequest(blindScope(batch),batchReadingPrompt)&&fitsComposedRequest(localScope(batch),batchChallengePrompt));
      if(!candidate.sources.every(s=>batches.some(batch=>local(batch).includes(s))))unsupported();
      const observations:Observations=[];
      const gaps:string[]=[];
      const reviews:ReturnType<typeof batchChallenge.parse>[]=[];
      for(const [i,batch] of batches.entries()){
        const expected=batch.map(p=>p.sliceId);
        const check=(out:{covered:string[]})=>{
          if(!coversExactly(expected,out.covered))throw new IncompleteInvestigation('invalid');
        };
        const lookup=new Map<string,string[]>();
        for(const p of batch)lookup.set(p.id,[...(lookup.get(p.id)??[]),p.text]);
        const blind=await run('read/'+i,'independent_verification_batch',blindReview,
          independent+'\n'+calculationInstructions+'\nReturn each reviewed sliceId exactly once in covered. Cite original page IDs. Include material contrary evidence and gaps; be concise.',
          blindScope(batch),out=>{checkReading(out,expected,lookup);});
        observations.push(...assemble(blind,lookup));
        gaps.push(...blind.gaps);
        const review=await run('challenge/'+i,'challenge_verification_batch',batchChallenge,
          'Check this finding against every original slice in this batch. List all reviewed sliceIds once in covered, and give one verdict per supplied candidate source, in order. Cite only supplied page IDs and quotes. Identify any actual contradiction, missing qualifying context or unresolved uncertainty this batch reveals as concern and a specific question if needed. If none use null. Do not treat absence of a proposed source in this batch as contradictory; other batches are reviewed separately.'+correcting,
          localScope(batch),out=>{check(out);checkCitations(local(batch),out.citations);});
        reviews.push(review);
      }
      const scope={objective,candidate,observations,gaps,reviews:reviews.map(({citations,concern,question})=>({
        verdicts:citations.map(c=>({source:candidate.sources.findIndex(s=>s.pageId===c.pageId&&!!originalQuote([s.quote],c.quote))+1,
          verdict:c.verdict})),concern,question,
      })),...context};
      const result=await invoke('reconcile_verification_batches',challenge,reconcile+correcting+
        '\nThe original slices were checked in separate blind readings and challenges. Reconcile all batch results together, including conflicts across batches. Do not treat a summary as original evidence. Use the exact grounded citations carried from the batches and flag any unresolved gaps.',
        scope,out=>checkCitations(candidate.sources,out.citations));
      const concern=reviews.find(r=>r.concern)?.concern;
      const question=reviews.find(r=>r.question)?.question;
      if(concern||question||reviews.some(r=>r.citations.some(c=>c.verdict!=='accurate'))){
        result.concern=concern??result.concern??'A source batch did not corroborate all citations.';
        result.question=question??result.question;
      }
      return {observations,result};
    };
    let verifiedResult;
    if(saved)verifiedResult=await partitioned();
    else {
      try {verifiedResult=await small();}
      catch(error){
        if(!(error instanceof IncompleteInvestigation)||error.reason!=='input_limit')throw error;
        verifiedResult=await partitioned();
      }
    }
    const {observations,result}=verifiedResult;
    const corroboration=observations.flatMap(item=>item.sources);
    // Documentary verification is not verification of the full client brief.
    // Always surface this limitation even if the challenge returns "supported".
    if(context.omittedEarlierAnswers)candidate.counterpoint+='\nClient instructions only partially checked. Reconcile the '+context.omittedEarlierAnswers+' earlier client statement(s) in the instructions register before relying on this recommendation.';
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
