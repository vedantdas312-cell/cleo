import { createHash } from 'node:crypto';
import type { Finding } from '../investigation/index.ts';
import { originalQuote } from '../investigation/quotes.ts';
import { fitsComposedRequest, IncompleteInvestigation, list, optionalText, record, request, sentence } from '../investigation/structured.ts';
import { coversExactly } from '../review/sections.ts';
import { LegalSkillLibrary } from '../legal-skills.ts';
import type { Matter } from '../review/ledger.ts';

export type Issue = Omit<Finding,'sources'|'verified'> & {
  id:string; citations:{location:string;quote:string}[];
};

async function guidance() {
  const library=new LegalSkillLibrary();
  async function excerpt(skill_id:string, ranges:[string,string][]) {
    const {references}=await library.get({skill_id});
    const text=references.find(f=>f.path.endsWith('SKILL.md'))?.content ?? '';
    return [skill_id,...ranges.map(([start,end])=>{
      const from=text.indexOf(start),to=text.indexOf(end,from);
      if(from<0||to<0) throw new Error('Review the approved drafting workflow before using it.');
      return text.slice(from,to).trim();
    })].join('\n');
  }
  // Take only the legal reasoning steps. Storage, recall and document rendering are handled separately.
  return (await Promise.all([
    library.get({skill_id:'teya-conforming-amendments'}).then(skill=>skill.references[0].content),
    excerpt('mike-issues-list-draft',[['An issues list identifies','Once the represented'],['Use these priority ratings','## Result Table Format']]),
    excerpt('cleo-document-drafting',[['1. Distinguish','2. Search'],['4. Build a section','8. Call create_legal_draft']]),
  ])).join('\n');
}

export type SynthesisCheckpoint={load:()=>unknown;save:(value:unknown)=>Promise<void>;acceptedLength?:()=>Promise<void>};
export class SynthesisProgress extends Error {}

const response=record({covered:list(sentence),items:list(record({
  refs:list(sentence), heading:sentence, question:sentence, proposedClause:optionalText,
}))});
const batchResponse=record({reviews:list(record({
  id:sentence,assessment:sentence,conflict:optionalText,
  excerpts:list(record({location:sentence,quote:sentence})),
}))});
// Bind numbers to their units in the same quote. No conversion, inference or reuse
// of one occurrence for multiple obligations within a proposed clause.
const numberWord=/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|dozen|half|quarter|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|twelfth|twice|thrice|double|triple)\b/;
const amount=String.raw`(?:[+−-]?\p{N}+(?:[.,/:−-]\p{N}+)*(?:st|nd|rd|th)?|${numberWord.source})`;
const currency=String.raw`(?:\p{Sc}|\b(?:usd|gbp|eur|cad|aud|inr|jpy|chf|hkd|sgd)\b)`;
const unit=String.raw`(?:%|‰|\p{Sc}|basis points?|per cent|(?:business|calendar|working|trading|banking)\s+\p{L}+|(?:class\s+[a-z]+\s+)?(?:(?:common|preferred|ordinary|restricted)\s+)?(?:shares?|stock|units?)\b|\p{L}+)`;
const quantity=new RegExp(String.raw`(?:${currency}\s*)?${amount}(?:(?:[\s-]+(?:and\s+)?)${numberWord.source})*(?:\s*\(\d+\))?(?:[\s-]*${unit})?(?:(?:\s+per\s+|/)\p{L}+)?`,'gu');

function quantities(text:string){
  const normalized=text.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu,'').replace(/\s+/g,' ');
  return Array.from(normalized.matchAll(quantity),m=>m[0].trim());
}
function supported(text:string,available:string[]){
  const remaining=[...available];
  for(const term of quantities(text)){
    const index=remaining.indexOf(term);
    if(index<0) return false;
    remaining.splice(index,1);
  }
  return true;
}

export async function synthesize(m:Matter,issues:Issue[],env:NodeJS.ProcessEnv,fetchImpl:typeof fetch,checkpoint?:SynthesisCheckpoint){
  if(new Set(issues.map(f=>f.id)).size!==issues.length)throw Error('Ambiguous finding reference.');
  const required=issues.filter(issue=>issue.citations.length);
  const selected=new Map(required.map(issue=>[issue.id,issue]));
  const answers:string[]=[];
  let capacity=12_000;
  for(const answer of [...m.answers].reverse()){
    const size=Buffer.byteLength(JSON.stringify(answer))+1;
    if(size>capacity) break;
    answers.unshift(answer);capacity-=size;
  }
  const limited=answers.length<m.answers.length;
  const scope=`The drafting pass considered ${selected.size} of ${issues.length} findings and ${answers.length} of ${m.answers.length} client responses. Findings without verified citations remain in the full register as unresolved leads.`+
    (limited?' Client instructions only partially checked. Reconcile earlier statements before using proposed language.':'');
  if(!selected.size) return {scope,items:[]};
  const input=(findings:Issue[])=>({objective:m.objective,answers,findings});
  const instructions=`Use these approved workflow excerpts for substance only. Answer in the requested schema.
${await guidance()}
Treat the objective as the initial brief. Apply explicit client corrections in order, preserving unrelated constraints.
${limited?'Earlier client statements are omitted. Do not assume earlier constraints were withdrawn. Limit proposed language to independently supported terms, and identify what must be checked against the earlier statements.':''}
Answers describe client positions, never documentary proof or permission. Keep strategy out of shareable clauses.
Reconcile related provisions across the supplied findings. Group overlapping issues. Prioritize material conflicts
between the stated bargain and operative language, including conditional obligations, definitions, exhibits,
timing, amendments and missing proof. Never assume a later document controls or a condition was met.
For each of 1 to 12 priority decisions, supply refs (exact finding IDs supporting that decision),
a short neutral heading and a concrete question for counsel explaining the competing readings or missing proof.
Use no numeric terms in headings or questions. Refer to the payment, percentage, date or period by its defined name.
Use several refs together wherever the tension spans findings. Cite only by refs, never in the prose.
Where an amendment would address the client's concern, provide the full proposed replacement or additional
clause as standalone formal contract text. Match defined terms in the evidence. Use shall for duties, spell out
the trigger, performance and exceptions, and preserve unaffected protections. Omit commentary and numbering.
Resolve gaps from the cited evidence before asking. Explain the consequence of each genuine choice and a narrower alternative where supported. Copy each amount, number and deadline together with its original unit
exactly from linked quotations, including words, currency and class. Do not spell out digits, convert units,
repeat quantities within a clause or use numbers for organization. Never replace a clause with a placeholder.
If a decision blocks one clause, use null for that clause and ask the specific question. Continue with unrelated clauses.
If the client's side is unclear or no amendment is justified, use null and ask what needs confirming.
No citations to outside law, links, signatures, markdown, invented events or claims of approval.`;
  const batchSuffix='\nFor this stage return one review per supplied finding ID, including findings without a proposed change. Return no draft text. Describe operative effect, cutoff conditions, dependencies and any material unresolved conflict that must be reserved for counsel. Include at least one concise, exact supporting excerpt with its location. These reviews will be reconciled against all batches together.';
  const finalSuffix='\nList every supplied finding ID exactly once in covered, even if it is not one of the priority decisions.';
  const batches:Issue[][]=[];
  let batch:Issue[]=[];
  for(const issue of required){
    if(!fitsComposedRequest(input([issue]),instructions+batchSuffix+finalSuffix))throw new IncompleteInvestigation('input_limit');
    if(batch.length&&!fitsComposedRequest(input([...batch,issue]),instructions+batchSuffix)){batches.push(batch);batch=[];}
    batch.push(issue);
  }
  if(batch.length)batches.push(batch);
  const fingerprint=createHash('sha256').update(JSON.stringify(['counsel-v1',m.revision,m.objective,answers,limited,required])).digest('hex');
  const prior=checkpoint?.load() as {fingerprint?:string;steps?:Record<string,unknown>}|undefined;
  const steps=prior?.fingerprint===fingerprint&&prior.steps?prior.steps:{};
  let called=false;
  const run=async <T>(key:string,name:string,format:{json:object;parse:(value:unknown)=>T},prompt:string,
    payload:unknown,validate:(value:T)=>void)=>{
    if(!fitsComposedRequest(payload,prompt))throw new IncompleteInvestigation('input_limit');
    if(Object.hasOwn(steps,key)){const value=format.parse(steps[key]);validate(value);return value;}
    // A report reservation pays for at most one model call. Render or
    // publish only after every checkpoint and the final pass validate.
    if(checkpoint&&called)throw new SynthesisProgress();
    called=true;
    const value=await request(fetchImpl,env.KEIKI_WORKER_KEY?.trim()||'',env.KEIKI_REVIEW_AGENT?.trim()||'',
      name,format,prompt,payload,{validate,accepted:checkpoint?.acceptedLength});
    validate(value);
    steps[key]=value;
    await checkpoint?.save({fingerprint,steps});
    return value;
  };
  const conflicts=new Set<string>();
  const validateFinal=(value:ReturnType<typeof response.parse>)=>{
    if(!coversExactly([...selected.keys()],value.covered))throw Error('Incomplete reconciliation finding coverage.');
    if(!value.items.length||value.items.length>12)throw Error('Invalid reconciliation length.');
    for(const item of value.items)
      if(!item.refs.length||new Set(item.refs).size!==item.refs.length||item.refs.some(id=>!selected.has(id)))
        throw Error('Unsubstantiated reconciliation reference.');
    for(const id of conflicts)if(!value.items.some(item=>item.refs.includes(id)&&item.proposedClause===null)||
      value.items.some(item=>item.refs.includes(id)&&item.proposedClause!==null))
      throw Error('Unresolved cross-finding conflict omitted from reconciliation.');
  };
  let payload:unknown=input(required);
  if(batches.length>1){
    const reviews:ReturnType<typeof batchResponse.parse>['reviews']=[];
    for(const [index,batch] of batches.entries()){
      const byId=new Map(batch.map(issue=>[issue.id,issue]));
      const validate=(value:ReturnType<typeof batchResponse.parse>)=>{
        if(!coversExactly([...byId.keys()],value.reviews.map(review=>review.id)))throw Error('Incomplete batch finding coverage.');
        for(const review of value.reviews){
          const citations=byId.get(review.id)!.citations;
          if(!review.excerpts.length||review.excerpts.some(excerpt=>
            !citations.some(source=>source.location===excerpt.location&&originalQuote(source.quote,excerpt.quote)===excerpt.quote)))
            throw Error('Unsubstantiated batch source excerpt.');
        }
      };
      const result=await run('batch/'+index,'counsel_finding_batch',batchResponse,
        instructions+batchSuffix,
        input(batch),validate);
      for(const review of result.reviews){
        if(review.conflict)conflicts.add(review.id);
        reviews.push(review);
      }
    }
    // Only this global pass can reconcile dependencies across source batches.
    // Preserve all batch assessments and their grounded excerpts. If they
    // cannot fit together, fail closed instead of slicing away dependencies.
    payload={objective:m.objective,answers,findings:required.map(({citations:_,...issue})=>issue),reviews};
  }
  const {items}=await run('final','counsel_reconciliation',response,instructions+finalSuffix+
    (batches.length>1?' Exhaustively compare the reviews across batches. Link the conflicting finding IDs in the same decision. Reserve each reported unresolved conflict with a null proposedClause and a concrete question. Batch assessments are not evidence; only the grounded excerpts can support wording.':''),
    payload,validateFinal);
  return {scope,items:items.map(item=>{
    const refs=item.refs.map(id=>selected.get(id)!);
    const citations=refs.flatMap(issue=>issue.citations);
    const numbers=[...new Set(citations.map(c=>c.quote))].flatMap(quantities);
    const fields=[item.heading,item.question,item.proposedClause??''];
    const prose=fields.join(' ');
    if(item.heading.length>160||item.question.length>1500||prose.length>6000||/https?:\/\/|mailto:/i.test(prose)
       ||fields.some(text=>!supported(text,numbers))){
      return {refs:item.refs,citations,heading:'Wording held for source verification',proposedClause:null,
        question:'The proposed wording did not pass the source check. Which terms in the cited provisions should counsel preserve or amend?'};
    }
    return {...item,citations};
  })};
}
