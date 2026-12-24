import {ask_clarifying_questions,explicitSkip,questions} from './clarifications.ts';
import type {Research} from './research.ts';
import { z } from 'zod';
import { inspectDocx, sha256 } from '../docx.ts';
import { createDraftDocx, type DraftInput } from '../draft-docx.ts';
import type { Store, Draft } from '../store.ts';
import type { LegalSkillLibrary } from '../legal-skills.ts';
import type { DraftSkillGate } from '../draft-skill-gate.ts';
import { compileHarnessDraft, verifyHarnessDraftDocx, teyaDisclaimer } from './drafts.ts';
import { checkCandidate } from './verify.ts';
import { extractSkillChecklist, isSkillFinding, skillReportFindings } from './skill-check.ts';
import { clientPromptTurns, requiredSkills, structured, type RecordOfWork, type Run, type Task, type Evidence } from './plan.ts';

export type Dependencies = {store:Store; library:LegalSkillLibrary; gate:DraftSkillGate; write:Run; review:Run; research?:Research};
const text=z.string().trim().min(1);
// A model may group signature lines or short clauses in one paragraph.
// Split only at line boundaries before the normal per-block validation,
// placeholder checks, DOCX round trip and independent review.
export function wordBlocks(input:DraftInput):DraftInput{
  return {...input,blocks:input.blocks.flatMap(block=>{
    if(block.kind==='heading')return [block];
    return block.text.split(/\r\n?|\n/u).map(line=>line.trim()).filter(Boolean)
      .map(text=>({kind:'paragraph' as const,text}));
  })};
}
// Structured self-report contract: the drafting agent must name every
// required skill it applied and where in the draft that guidance landed.
// Backend code cross-checks this against the required set and the draft
// text (skill-check.ts); it is not an invocation record. Bounded so the
// report stays small next to the draft itself.
const skillsApplied=z.array(z.strictObject({
  id:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/), where:text.max(300),
})).max(16);
const result=z.strictObject({
  key:text, answer:text.max(3800).nullable(), summary:text.max(500).nullable(),
  skills_applied:skillsApplied,
  draft:z.strictObject({title:text,blocks:z.array(z.strictObject({kind:z.enum(['heading','paragraph']),text})).min(1).max(496)}).nullable(),
  openSections:z.array(text.max(200)).max(12),
  citations:z.array(z.strictObject({id:text,quote:text})),
});
type Product = {key:string; answer?:string; draft?:DraftInput; summary?:string; citations:{id:string;quote:string}[]};

// Anchor each edit in the reviewed original. Never let a replacement become
// the target for a later edit or silently select among repeated phrases.
export function reviseParagraphs(draft:DraftInput,edits:{before:string;after:string}[]):DraftInput{
  const changes=new Map<number,string>();
  for(const edit of edits){
    let {before,after}=edit;
    const [heading,body,...extra]=before.split('\n');
    if(body&&!extra.length&&after.startsWith(heading+'\n')&&draft.blocks.some((b,i)=>
      b.kind==='heading'&&b.text===heading&&draft.blocks[i+1]?.text===body)){
      before=body;
      after=after.slice(heading.length+1);
    }
    const matches=draft.blocks.flatMap((b,i)=>b.kind==='paragraph'&&b.text.includes(before)?[i]:[]);
    if(!before||!after.trim()||matches.length!==1||changes.has(matches[0])||before===after||/[\r\n]/u.test(after))
      throw Error('Expected one distinct edit per paragraph.');
    const index=matches[0],source=draft.blocks[index].text;
    if(source.indexOf(before)!==source.lastIndexOf(before))throw Error('Ambiguous edit.');
    changes.set(index,source.replace(before,()=>after));
  }
  return {...draft,blocks:draft.blocks.map((block,i)=>changes.has(i)?{...block,text:changes.get(i)!}:block)};
}

// Only a single, unambiguous numbered clause can be repaired in isolation.
// The whole rebuilt file must still pass the independent review.
export function repairSection(draft:DraftInput,issues:string[]){
  if(issues.length!==1||/\b(?:summary|caption|headings?|titles?|numbering|throughout|sections|citations?)\b/iu.test(issues[0]))return;
  const index=/^section (\d{1,3})\s+[a-z]/iu.exec(issues[0])?.[1];
  if(!index||issues[0].match(/\bsection\s+\d+/giu)?.length!==1)return;
  const matches=draft.blocks.flatMap((b,i)=>b.kind==='heading'&&
    /^(?:section\s+)?(\d{1,3})[.):]?\s+/iu.exec(b.text)?.[1]===index?[i]:[]);
  if(matches.length!==1)return;
  const start=matches[0]+1;
  const next=draft.blocks.findIndex((b,i)=>i>=start&&b.kind==='heading');
  if(next<=start)return;
  const heading=draft.blocks[start-1].text;
  return {
    heading,
    replace:(paragraphs:string[]):DraftInput=>{
      const body=paragraphs.flatMap(p=>p.split(/\r\n?|\n/u)).map(p=>p.trim()).filter(Boolean);
      if(body[0]===heading)body.shift();
      if(!body.length||body.includes(heading))throw Error('Missing or duplicated clause.');
      return {...draft,blocks:[
        ...draft.blocks.slice(0,start),...body.map(text=>({kind:'paragraph' as const,text})),...draft.blocks.slice(next),
      ]};
    },
  };
}

async function loadDraft(store:Store,owner:string,id:string){
  const prior=await store.getDraft(id,owner);
  if(!prior||prior.driveKey||prior.outputSha256!==sha256(prior.bytes))throw Error('Missing private standalone draft.');
  await verifyHarnessDraftDocx(prior.bytes,prior.input);
  return prior.input;
}

export async function originals(store:Store,owner:string,state:RecordOfWork){
  const sources:Evidence[]=[];
  if(state.sourceId){
    const original=await store.getSource(state.sourceId,owner);
    if(!original||original.id!==state.sourceId||(!original.metadata?.converted&&sha256(original.bytes)!==state.sourceId))
      throw Error('Missing original document.');
    const {paragraphs,coverage}=await inspectDocx(original.bytes);
    sources.push({id:'original',text:[JSON.stringify(original.metadata?.warnings??coverage),...paragraphs.map(p=>p.text)].join('\n')});
  }
  if(state.draftId){
    const draft=await loadDraft(store,owner,state.draftId);
    sources.push({id:'prior',text:[draft.title,...draft.blocks.map(b=>b.text)].join('\n')});
  }
  return sources;
}

// A changed date, title, version or removed watermark cannot prove a substantive edit.
export function draftVersion(input?:DraftInput){
  if(!input)return 0;
  const line=input.blocks[0]?.text??'';
  const match=/^Version (\d+) · \d{4}-\d{2}-\d{2} · Counsel review required$/u.exec(line);
  const number=match?Number(match[1]):1;
  if(!Number.isSafeInteger(number)||number<1)throw Error('Invalid previous version.');
  return number;
}

// Compare the actual body, excluding the version, warnings and generated gap
// summary. A model-authored change description is not evidence of an edit.
export function changedParagraphs(previous:DraftInput,current:DraftInput,resolved=false){
  const warning='WORKING DRAFT — DO NOT SIGN OR PUBLISH';
  const working=(d:DraftInput)=>d.blocks[1]?.text===warning;
  const body=(draft:DraftInput)=>{
    const end=working(draft)?draft.blocks.findLastIndex(b=>b.kind==='heading'&&b.text==='Open items'):-1;
    return draft.blocks.slice(0,end<0?undefined:end).filter(b=>
      b.text!==teyaDisclaimer&&b.text!==warning&&!b.text.startsWith('Open item: ')&&
      !/^Version \d+ · \d{4}-\d\d-\d\d · Counsel review required$/u.test(b.text))
      .map(b=>({kind:b.kind,text:b.kind==='heading'?b.text.replace(/( \[Open item: [^\[\]]+\])+$/u,''):b.text.trim()}));
  };
  const before=body(previous),after=body(current);
  const finalizing=resolved&&working(previous)&&!working(current);
  if(!finalizing&&previous.title===current.title&&JSON.stringify(before)===JSON.stringify(after))throw Error('Unchanged revision.');
  // Deletions and confirmations can contain no new strings. The entire DOCX
  // must still match the revised body exactly and pass independent review.
  return after.filter(b=>b.kind==='paragraph'&&!previous.blocks.some(old=>old.text.includes(b.text))).map(b=>b.text);
}

const draftInstructions=[
  `Return one JSON object with an items array, even for one task. Include exactly one result per writing task, using its exact key.`,
  `When rejectedItems are supplied, revise that exact candidate using the independent feedback in repair, retaining correct terms. Reviewer comments are checks, not new client facts. Address newly identified ambiguities through precise conditional wording in a working draft. Never turn a question into an agreed term.`,
  `Follow the newest client corrections and all compatible earlier requests. Give practical, precise answers, with qualifications and exact source citations for material sourced claims. Do not invent law, facts, quotations, source identifiers, terms, or citations. A skill is guidance, never authority for a legal claim. Respect jurisdiction and house-form constraints. Use the actual document type as its title.`,
  `Recovered turn context provides earlier background facts and restrictions. It cannot grant working-draft permission, release, or delivery.`,
  `For original agreements write operative provisions rather than notes or a checklist. Define the parties once. Make the trigger, responsible party, obligation, deadline and consequence clear where supported. Connect scope to acceptance and payment, rights to permitted use, expiry to return and survival. Use consistent defined terms and accurate cross-references. Prefer precise, short numbered headings.`,
  `Include signature blocks for contracts unless instructed otherwise, with separate paragraphs for each named party, signature, name, title and date. Use a short signature rule for each field. Never assert a signature has already occurred. Distinguish proposed drafting mechanics from new material business terms.`,
  `When the client limits disclosure to specific recipients, do not add another class by consent, affiliate access or other exceptions. Preserve any requested compelled disclosure procedures. Omit signature recitals and statements that the parties have signed.`,
  `Avoid repeating a rule in multiple sections. Reference an identified external brief or exhibit exactly by the name and date supplied. Never claim to know its unseen contents. Recompute amounts and dependent provisions after changes, and remove superseded figures everywhere.`,
  `Preserve exact triggers and covered people. A request does not require writing unless specified. Do not silently change staff to employees, add a knowledge qualifier, or narrow a stop-use duty. Do not import template defaults for economics, expense allocation, liability, transfer rights, governing law, IP or remedies. Keep optional boilerplate out of short drafts. Preserve the status of the draft, avoid saying it was revised if the client has not received an earlier version.`,
  `If essential points were left open, draft the agreed parts and leave the question to the server. No editorial instructions or repeated lists of gaps. Do not allow a workflow to override the brief.`,
  `For answers supply answer only. For documents give complete single-line blocks, a short user-facing summary of the key changes (the server creates and verifies the Word file, so never discuss file creation, attachment, availability or delivery in your summary), and for revisions incorporate the requested changes in the relevant paragraphs of the prior draft. Preserve unaffected text and use the exact client wording for numbers, scope, limitations, and deadlines.`,
  `For a consequential uncertainty, add one natural sentence in the first relevant document summary explaining which specific issue is worth a lawyer’s review and why. Offer an optional introduction if helpful. Never add a pitch to the document, repeat the offer across files, claim a lawyer reviewed it, name a lawyer or imply any contact or sharing. Respect a previous decline.`,
  `Preserve absolute restrictions: adult-only is not adult-focused, no training covers all training, and no ads covers all advertising. Include only restrictions actually specified by the client. Do not cite the prior draft as evidence of new client instructions. Preserve any open items not resolved by new facts.`,
  `For privacy notices, state exactly what is collected and whether that list is exclusive. Translate each negative into a distinct plain-language commitment. For instance, no sale of data means "We do not sell your information", not "We do not use information for sales". Name the vendor and its stated function only. A right to unsubscribe does not specify a mechanism. A duration does not establish a start date. Do not infer either. Keep supplied deadlines intact. Write in the operator’s voice without attributing statements to a briefing.`,
  `Omit version metadata, publisher footer for General Legal and old working-copy markers. The server adds these review labels. In openSections return only the exact heading texts, one per task gap in original order. Repeat a heading when multiple gaps belong there. Only list gaps from the task.gaps array. For each unresolved point, include a real heading without asserting any unknown fact. The server inserts open questions.`,
  `In skills_applied report every required skill for the task (the required ids per task are listed after these instructions) exactly once, with where set to the exact heading text, or an exact short quote, from your draft where that skill's guidance is reflected. Apply each required skill before reporting it; never report a skill you did not apply, and do not report skills that were not supplied for the task. Selected specialist skills may be reported the same way when applied. For an answer with no required skills return an empty skills_applied array.`,
  `Do not repeat an unresolved question in the body, append an editorial checklist or add sections solely about unspecified optional terms. Omit the model’s own cover note and metadata. Do not invent a company, contact, promise, legal basis or effective date. Never use blanks or placeholders. Use null and empty arrays for unused fields. Never claim delivery.`,
].join(' ');

export async function compose(deps:Dependencies,state:RecordOfWork,tasks:Task[],sources:Evidence[],signal:AbortSignal){
  const {store,library,gate}=deps;
  // Small patches and heading selection do not need a new sandbox or delegates.
  const draft:Run=input=>deps.write({...input,drafting:true});
  const {owner}=state.caller;
  const required=new Set(tasks.flatMap(t=>requiredSkills(t.type)));
  const ids=new Set([...required,...tasks.flatMap(t=>t.specialists.map(s=>s.id))]);
  const receipts=new Map<string,string>();
  const referenceText=new Map<string,string>();
  const skills=await Promise.all([...ids].map(async id=>{
    const ref=await gate.retrieve(id,state.caller,()=>library.get({skill_id:id}));
    if(!('references' in ref))throw Error('Unavailable workflow.');
    if('draft_skill_receipt' in ref&&typeof ref.draft_skill_receipt==='string')receipts.set(id,ref.draft_skill_receipt);
    referenceText.set(id,ref.references.map(r=>r.content).join('\n'));
    return {id,content:JSON.stringify({name:ref.name,jurisdiction:ref.jurisdiction,eligibility:ref.eligibility,
      notes:ref.integration_notes,requiresUserTemplate:ref.requires_user_template,references:ref.references})};
  }));
  const hasDocument=tasks.some(t=>t.type!=='answer');
  const proofread=hasDocument?await library.investigationText('mike-proofread'):undefined;
  if(hasDocument&&!proofread)throw Error('Missing document review skill.');
  const prior=new Map<string,DraftInput>();
  for(const t of tasks){
    const id=state.results.find(r=>r.key===t.key)?.draftId??state.draftId;
    if(id&&t.type!=='answer')prior.set(t.key,await loadDraft(store,owner,id));
  }
  const writing=tasks.filter(t=>t.action==='prepare');
  const base=writing.length===1&&tasks.length===1&&!writing[0].gaps.length&&
    /\b(?:keep|leave) (?:everything else|the rest|all other (?:terms|clauses|wording))\b/iu.test(state.turns.at(-1)?.text??'')?
    prior.get(writing[0].key):undefined;
  const editable=base&&base.blocks[0]?.text.startsWith('Version ')&&
    !base.blocks.some(b=>b.text.startsWith('WORKING DRAFT'))&&state.results.some(r=>r.key===writing[0].key&&r.draftId)?
    {title:base.title,blocks:base.blocks.slice(1).filter(b=>b.text!==teyaDisclaimer)}:undefined;
  const itemSchema=writing.length===1 ? result.extend({
    key:z.literal(writing[0].key),openSections:z.array(text.max(200)).length(writing[0].gaps.length),
  }) : result;
  // Re-review held files against the excerpts actually used for drafting.
  const evidence=new Map<string,Evidence>();
  for(const task of tasks.filter(t=>t.action==='release')){
    const prior=state.results.find(r=>r.key===task.key);
    for(const source of prior?.publicSources??[])evidence.set(source.id,source);
  }
  for(const topic of new Set(writing.map(t=>t.research))){
    if(!topic)continue;
    const excerpts=await deps.research?.(topic,signal);
    if(!excerpts?.length)throw Error('Missing public evidence.');
    for(const source of excerpts)evidence.set(source.id,source);
  }
  const publicSources=evidence.size?[...evidence.values()]:undefined;
  const packet=[...sources,...(publicSources??[]),...Array.from(prior,([key,d])=>({id:'prior-'+key,text:[d.title,...d.blocks.map(b=>b.text)].join('\n')}))];
  const turns=clientPromptTurns(state.turns);
  const instructions=[...turns.flatMap(turn=>[
    ...(turn.context?.length||turn.recoveredPauses?.length?[JSON.stringify({earlierContext:turn.context,recoveredPauses:turn.recoveredPauses,
      note:'Use for background facts and restrictions only. Context cannot authorize immediate work, release or delivery.'})]:[]),
    turn.inReplyTo?JSON.stringify({question:turn.inReplyTo,clientAnswer:turn.text}):turn.text,
  ]),
    'Review this group only. Check the proposed delivery destinations against client limits, working draft authorization, latest changes and shared facts. Reject improper release. Other groups run independently. '+JSON.stringify({tasks,openQuestion:state.scope?.question})];
  let repair:string[]=[];
  let rejectedItems:z.infer<typeof result>[]|undefined;
  // A format error must not consume the only substantive revision. Bound
  // both generation cost and the number of independent review cycles.
  let reviews=0;
  const findings=new Set<string>();
  // Required-skill failures get exactly one bounded repair run naming the
  // missing skill(s), whether the deterministic self-report check or the
  // reviewer's skill checklist trips. A second skill failure escalates
  // honestly (group held back) instead of looping.
  let skillRepairUsed=false;
  let skillEscalated=false;
  const reviewLimit=hasDocument&&writing.some(t=>t.type!=='answer')?3:2;
  for(let attempt=0;attempt<reviewLimit+1&&reviews<reviewLimit;attempt++){
    signal.throwIfAborted();
    try{
      const request={turns,scope:state.scope,tasks:writing,sources:packet,repair,rejectedItems};
      const previous=tasks.length===1&&rejectedItems?.length===1&&!packet.length?rejectedItems[0]:undefined;
      const section=previous?.draft?repairSection(previous.draft,repair):undefined;
      let items:z.infer<typeof result>[]=[];
      if(editable&&attempt<2){
        const patch=await structured(deps.write,z.strictObject({
          edits:z.array(z.strictObject({before:text.max(8000),after:text.max(8000)})).min(1).max(24),
          summary:text.max(500),citations:result.shape.citations,skills_applied:skillsApplied,
        }),'Make only the requested edits to the prior draft in sources. Return a unique exact contiguous substring before and its replacement after, one edit per affected paragraph. Include enough context to disambiguate. Use the original text verbatim for unaffected wording. Check related clauses and amounts. Leave headings, title and workflow metadata alone. Address any feedback in repair but always apply the full set of changes to the original prior draft. Summarize the new terms without claiming delivery. Cite the prior passage exactly if describing a comparison. Client instructions need no citation. In skills_applied report every required skill for this task ('+requiredSkills(writing[0].type).join(', ')+') exactly once, with where set to the exact heading text, or an exact short quote, from the revised draft where that skill guidance is reflected.',
          {...request,editableParagraphs:editable.blocks.filter(b=>b.kind==='paragraph').map(b=>b.text)},signal,skills);
        items=[{key:writing[0].key,answer:null,summary:patch.summary,citations:patch.citations,
          skills_applied:patch.skills_applied,
          draft:reviseParagraphs(editable,patch.edits),openSections:[]}];
      }else if(previous&&section){
        const {paragraphs}=await structured(deps.write,z.strictObject({paragraphs:z.array(text.max(8000)).min(1).max(40)}),
          'Correct only the indicated clause of the rejected draft. Use the complete client instructions. The reviewer identifies a defect and cannot supply new client terms. Preserve unaffected language and defined terms. Return the complete replacement paragraphs for this clause only, without a heading, summary or document metadata.',
          {...request,heading:section.heading},signal,skills);
        items=[{...previous,draft:section.replace(paragraphs)}];
      }else if(writing.length){
        const completed=z.strictObject({items:z.array(itemSchema).length(writing.length)});
        const askable=writing.filter(t=>!t.immediate&&!t.gaps.length);
        const allowQuestion=askable.length>0&&!state.scope?.question&&!explicitSkip(turns.at(-1)!.text);
        const output=allowQuestion?z.union([completed,z.strictObject({
          ask_client:z.strictObject({task:z.enum(askable.map(t=>t.key)),questions:questions.max(1)}),
        })]):completed;
        const guidance=' Required skills by task: '+writing.map(t=>t.key+'=['+requiredSkills(t.type).join(', ')+']').join('; ')+'.'+
          (allowQuestion?' If a newly discovered conflict or missing material client choice prevents safe completion, return only ask_client with one short, specific question and distinct options instead of items. Never repeat an answered question, ask for credentials or expose internal material.':'');
        const response=await structured(draft,output,draftInstructions+guidance,request,signal,skills);
        if('ask_client' in response){
          const question=ask_clarifying_questions(response.ask_client.task,response.ask_client);
          if(turns.some(t=>t.inReplyTo?.text===question.text))throw Error('Repeated clarification.');
          return {question};
        }
        items=response.items;
      }
      const products:Product[]=[];
      const skillFindings:string[]=[];
      // Required ids verified for each task; only returned (and only then
      // claimable in status) after self-report and reviewer checklist pass.
      const skillCheck:Record<string,string[]>={};
      const verifiedWordFiles:{key:string;sha256:string;paragraphs:string[]}[]=[];
      const files=new Map<string,Draft>();
      for(const task of tasks){
        if(task.action==='release'){
          const held=state.results.find(r=>r.key===task.key);
          if(!held||held.status!=='private')throw Error('No held result.');
          if(held.draftId){
            const file=await store.getDraft(held.draftId,owner);
            const ids=requiredSkills(task.type);
            if(!file||file.outputSha256!==held.outputHash||sha256(file.bytes)!==held.outputHash||
              gate.check(task.type,file.input.title,ids.map(id=>receipts.get(id)),state.caller,true))throw Error('Stale held file.');
            verifiedWordFiles.push({key:task.key,...await verifyHarnessDraftDocx(file.bytes,file.input)});
            // Held files were self-report checked when drafted; this pass
            // re-checks them against each required skill's checklist.
            skillCheck[task.key]=ids;
            files.set(task.key,file);
            products.push({key:task.key,draft:file.input,summary:held.summary,citations:held.citations??[]});
          }else if(held.answer)products.push({key:task.key,answer:held.answer,citations:held.citations??[]});
          else throw Error('Missing held result.');
          continue;
        }
        const item=items.find(r=>r.key===task.key);
        if(!item)throw Error('Incomplete group.');
        const {key,answer,summary,citations,openSections}=item;
        const draft=item.draft&&wordBlocks(item.draft);
        if(task.type==='answer'){
          if(!answer||draft||openSections.length||summary)throw Error('Invalid answer.');
          skillFindings.push(...skillReportFindings({key,required:[],
            allowed:task.specialists.map(s=>s.id),applied:item.skills_applied,corpus:answer}));
          products.push({key,answer,citations});
          continue;
        }
        if(!draft||answer||!summary||openSections.length!==task.gaps.length)throw Error('Missing draft sections.');
        // A writer may name a topic instead of copying a heading. Restrict a
        // repair to the real headings, without regenerating the document.
        const headings=[...new Set(draft.blocks.filter(b=>b.kind==='heading').map(b=>b.text))];
        let sections=openSections;
        if(openSections.some(section=>!headings.includes(section))){
          if(!headings.length)throw Error('Missing headings.');
          sections=(await structured(deps.write,z.strictObject({
            sections:z.array(z.enum(headings)).length(task.gaps.length),
          }),'For each open question in order, choose the most relevant existing heading from this document. Repeat a heading when appropriate.',
          {draft,questions:task.gaps},signal,skills)).sections;
        }
        const openItems=task.gaps.map((question,index)=>({section:sections[index],question}));
        const required=requiredSkills(task.type);
        if(gate.check(task.type,draft.title,required.map(id=>receipts.get(id)),state.caller,true))throw Error('Missing verified skills.');
        // Retrieval receipts prove the backend supplied the skills; this
        // proves the candidate at least reports applying each required one
        // at a location that exists in the draft. The reviewer checklist
        // below checks the effect in the text.
        const taskFindings=skillReportFindings({key,required,
          allowed:[...required,...task.specialists.map(s=>s.id)],applied:item.skills_applied,
          corpus:[draft.title,...draft.blocks.map(b=>b.text)].join('\n')});
        skillFindings.push(...taskFindings);
        if(!taskFindings.length)skillCheck[key]=required;
        const previous=prior.get(key);
        const version=Math.max(state.results.find(r=>r.key===key)?.version??0,draftVersion(previous))+1;
        const compiled=compileHarnessDraft({draft,version,date:new Date().toISOString().slice(0,10),previous,
          generalLegal:previous?.blocks.at(-1)?.text===teyaDisclaimer||
            [...required,...task.specialists.map(s=>s.id)].some(id=>id.startsWith('general-legal-')),
          openItems,workingRequested:!!task.immediate});
        const changes=previous?changedParagraphs(previous,compiled,!task.gaps.length&&state.turns.length>1):[];
        const {bytes,outputSha256}=await createDraftDocx(compiled);
        verifiedWordFiles.push({key,...await verifyHarnessDraftDocx(bytes,compiled,previous,changes)});
        const id=sha256(JSON.stringify(['teya-reviewed-v1',compiled]));
        files.set(key,{owner,id,bytes,input:compiled,filename:'Teya-draft.docx',outputSha256});
        products.push({key,draft:compiled,summary,citations});
      }
      if(skillFindings.length){
        // Do not spend an independent review on a candidate whose required
        // skills are unreported or misreported. One repair run naming the
        // missing skill(s); a repeat failure escalates instead of looping.
        if(skillRepairUsed){skillEscalated=true;break;}
        skillRepairUsed=true;
        for(const finding of skillFindings)findings.add(finding);
        rejectedItems=items;
        repair=[...findings];
        continue;
      }
      const reviewInstructions=[...instructions];
      for(const {draft,key} of products){
        if(!draft)continue;
        reviewInstructions.push(JSON.stringify({key,serverVersionLabel:draft.blocks[0].text,
          wordFile:'The server has generated and verified the Word file against this exact text. Delivery is pending review. Check content and summary, reject any inaccurate attachment claims.',
          meaning:'Server-generated revision and preparation date, not an effective date or client fact.',
          reviewState:tasks.find(t=>t.key===key)!.gaps.length?
            'Check that every material gap is marked. An incomplete draft must keep the working-copy warning.':
            'Check that every earlier gap is actually resolved by the instructions. Reject if any remains. If resolved, the server removes its earlier working-copy warning and open items automatically. They are workflow metadata, not client terms. Keep DRAFT FOR REVIEW and counsel review. This never grants signing, publication or external delivery permission. Honor every separate client restriction.',
          ...(draft.blocks.at(-1)?.text===teyaDisclaimer?{requiredTeyaReviewNotice:teyaDisclaimer}:{}),
        }));
      }
      reviews++;
      const skillChecklists=tasks.filter(t=>t.type!=='answer').flatMap(task=>
        requiredSkills(task.type).map(skillId=>({key:task.key,skillId,
          checklist:extractSkillChecklist(referenceText.get(skillId)??'')})));
      const verdict=await checkCandidate(deps.review,{proofread,skillChecklists,instructions:reviewInstructions,sources:packet,candidate:products,verifiedWordFiles},signal);
      signal.throwIfAborted();
      if(!verdict.approved){
        // A repair can introduce a distinct defect. Keep all earlier constraints
        // and recheck the complete file. Never loop on an unchanged rejection.
        if(verdict.issues.every(issue=>findings.has(issue)))break;
        if(verdict.issues.some(isSkillFinding)){
          // Reviewer checklist failures share the one skill-repair budget.
          if(skillRepairUsed){skillEscalated=true;break;}
          skillRepairUsed=true;
        }
        for(const issue of verdict.issues)findings.add(issue);
        rejectedItems=items;
        repair=[...findings];
        continue;
      }
      for(const file of files.values()){
        if(!writing.some(t=>files.get(t.key)===file))continue;
        await store.saveDraft(file);
        const stored=await store.getDraft(file.id,owner);
        if(!stored||stored.outputSha256!==sha256(stored.bytes))throw Error('Stored document unavailable.');
        await verifyHarnessDraftDocx(stored.bytes,file.input);
        file.bytes=stored.bytes;
      }
      return {products,files,publicSources,skillCheck,skills:[...new Set([...ids,...(proofread?['mike-proofread']:[])])]};
    }catch{
      signal.throwIfAborted();
      repair=[...repair.slice(0,8),'Return an items array. Match task keys, required changes and citations. Match openSections one-for-one to gaps in order using exact heading text. Rebuild the entire group.'];
    }
  }
  // Honest escalation: the caller holds the group back and tells the client
  // verification could not be completed, rather than shipping unchecked work
  // or retrying the skill repair indefinitely.
  throw Error(skillEscalated
    ? 'Required skill check failed after one bounded repair run.'
    : 'Group did not pass review.');
}
