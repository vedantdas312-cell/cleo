import type { Finding } from '../investigation/index.ts';
import { list, optionalText, record, request, sentence } from '../investigation/structured.ts';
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

const response=record({items:list(record({
  refs:list(sentence), heading:sentence, question:sentence, proposedClause:optionalText,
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

export async function synthesize(m:Matter,issues:Issue[],env:NodeJS.ProcessEnv,fetchImpl:typeof fetch){
  if(new Set(issues.map(f=>f.id)).size!==issues.length)throw Error('Ambiguous finding reference.');
  const selected=new Map<string,Issue>();
  let space=84_000;
  for(const issue of issues){
    const size=JSON.stringify(issue).length;
    if(issue.citations.length && size<=space){selected.set(issue.id,issue);space-=size;}
  }
  const answers:string[]=[];
  let capacity=12_000;
  for(const answer of [...m.answers].reverse()){
    if(answer.length>capacity) break;
    answers.unshift(answer);capacity-=answer.length;
  }
  const limited=answers.length<m.answers.length;
  const scope=`The drafting pass considered ${selected.size} of ${issues.length} findings and ${answers.length} of ${m.answers.length} client responses. See the full register for other points.`+
    (limited?' Client instructions only partially checked. Reconcile earlier statements before using proposed language.':'');
  if(!selected.size) return {scope,items:[]};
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
  const {items}=await request(fetchImpl,env.KEIKI_WORKER_KEY?.trim()||'',env.KEIKI_REVIEW_AGENT?.trim()||'',
    'counsel_reconciliation',response,instructions,{objective:m.objective,answers,findings:[...selected.values()]});
  if(!items.length||items.length>12) throw new Error('Invalid reconciliation length.');
  return {scope,items:items.map(item=>{
    const refs=[...new Set(item.refs)].map(id=>selected.get(id));
    if(!refs.length||!refs.every((issue):issue is Issue=>!!issue)) throw new Error('Unsubstantiated reconciliation reference.');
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
