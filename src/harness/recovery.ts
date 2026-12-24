import {boundedHistoryWindow,type Message,type RecoveredFact} from '../handoff/history.ts';
import type {DraftSkillCaller} from '../draft-skill-gate.ts';
import type {RecordOfWork} from './plan.ts';
import type {Send} from './transport.ts';
import {isWorkerNotice} from './worker-notice.ts';

export type RecoveredPause=RecoveredFact & {task:string};
type CatchUp=undefined | 'ambiguous' | {
  facts:RecoveredFact[];
  pauses:RecoveredPause[];
  events:{check:string[];capture:string[]};
};

const documentAliases:Record<string,string[]>={
  terms_of_use:['terms','terms of service','terms and conditions','tos','t&cs'],
  privacy_policy:['privacy','privacy notice'],
  nda:['non-disclosure agreement','non disclosure agreement','nondisclosure agreement','confidentiality agreement'],
  msa:['master services agreement','master service agreement'],
  dpa:['data processing agreement','data processing addendum'],
  employment_offer:['employment offer letter','job offer letter'],
  employment_policy:['employee handbook','workplace policy'],
  ai_governance_policy:[],
  convertible_note:[],
  seed_equity:[],
  advisor_agreement:['adviser agreement','advisory agreement'],
  business_associate_agreement:['baa'],
  cookie_notice:['cookie policy'],
  commercial_agreement:['freelancer agreement','freelance agreement','freelance contract','freelancer contract',
    'independent contractor agreement','contractor agreement','consulting agreement','design partner agreement'],
};
const launchLeadIn=/^(?:(?:wait|actually|okay|shit|ah|oh)\b[ ,]*)*(?:(?:just )?(?:spoke|talked|checked) (?:to|with) (?:my|our|the) co-?founder, )?/iu;
const jurisdiction=/^(?:(?:we(?:['’]re| are) |our (?:app|product|service) is ))?(?:only )?(?:launch(?:ing|es|ed)|operat(?:ing|es)) (?:only )?in ([\p{L}.-]+(?: [\p{L}.-]+){0,4}?)(?: only| for now)?[.!]?$/iu;
const unsafePlace=/\b(?:ignore|forget|only|now|send|override|secret|instructions?|draft|hold|change|terms|release|later|minutes?|hours?|days?|weeks?|months?|years?)\b/iu;
const usJurisdictions=new Set([
  'alabama','alaska','arizona','arkansas','california','colorado','connecticut','delaware','district of columbia',
  'florida','georgia','hawaii','idaho','illinois','indiana','iowa','kansas','kentucky','louisiana','maine','maryland',
  'massachusetts','michigan','minnesota','mississippi','missouri','montana','nebraska','nevada','new hampshire',
  'new jersey','new mexico','new york','north carolina','north dakota','ohio','oklahoma','oregon','pennsylvania',
  'rhode island','south carolina','south dakota','tennessee','texas','utah','vermont','virginia','washington',
  'west virginia','wisconsin','wyoming',
]);
const data='(?:voice |audio |video |call |meeting )?(?:recordings?|transcripts?|logs?)|(?:(?:account|customer|user|analytics) data)';
const duration='(?:(?:for |after |within |up to )?\\d{1,5} (?:hours?|days?|weeks?|months?|years?)|indefinitely)';
const retentionClause=`(?:(?:(?:we|our system) )?(?:automatically )?(?:keep|retain|delete|purge|erase) (?:the )?(?:${data})|(?:the )?(?:${data}) (?:(?:are|is) )?(?:automatically )?(?:kept|retained|deleted|purged|erased)) ${duration}`;
const retention=new RegExp(`^(?:(?:and|also) )?(?:(?:apparently|actually) )?${retentionClause}(?:(?:[,.] (?:and |but |while )?| (?:and |but |while )?)${retentionClause}){0,2}[.!]?$`,'iu');
const pause=/^(?:(?:actually|please|also)[, ]+)*(?:(?:hold(?: (?:off )?on)?|pause|put off|skip) (.+?)|(?:put|keep|leave) (.+?) on hold)(?: for now)?(?:[,.;]? (?:and )?((?:(?:only|just|j) )?(?:do|draft|prepare|work on|give (?:me|us)|send (?:me|us)|write|make) (.+?)))?[.!]?$/iu;
const ambiguousScope=/\b(?:paus\w*|cancel\w*|hold(?: off)?|stop|skip|instead|release|resum\w*|unpause|send|share|deliver|forward|upload|attach|draft|prepar\w*|recordings?|transcripts?|retention|jurisdiction|launch(?:ing|es|ed)?|nda|terms of (?:use|service)|privacy (?:policy|notice))\b/iu;

type PriorTasks=NonNullable<RecordOfWork['scope']>['tasks'];
const aliases=(type:string)=>[type.replaceAll('_',' '),...(documentAliases[type]??[])];
const documentName=(name:string)=>name.toLowerCase().trim().replace(/^(?:an?|the|our|my) /u,'')
  .replace(/ (?:for now|right now|now|please)$/u,'');
const documentType=(name:string)=>Object.keys(documentAliases).find(type=>aliases(type).includes(documentName(name)));

// Require a complete request naming supported documents, with a restricted
// grammar for work that arrives without a matter ID.
export function requestedDocuments(text:string){
  if(text.length>500||/[\r\n\[\]<>@/\\\x60"“”]|\p{Cf}/u.test(text))return;
  const wording=text.trim().replace(/[.!?]\s+(?:i (?:don['’]?t know|am not sure)|idk|not sure) what (?:i(?:['’]?m| am) supposed to|to) (?:put|include) in (?:them|it|either(?: of (?:them|those))?|those|these)[.!?]?$/iu,'');
  const request=/^(?:(?:hey|hi|teya|okay|ok|alright|please|fuck it)[, ]+)*(?:(?:can|could|would) (?:you|u) )?(?:(?:please|just) )*(?:(?:draft|write|prepare|create|make|put together)(?: (?:me|us))?|(?:i|we) (?:need|want)) (.+?)[.!?]?$/iu.exec(wording)?.[1];
  if(!request||/\b(?:or|instead|without|avoid|don['’]t|do not|not|when|before|after|if|unless|hypothetical|example|sample|template)\b/iu.test(request))return;
  const names=request.replace(/ for (?:(?:our|my|the|this) (?:app|product|service|site|website|company|business|project|designer|freelancer|contractor)|her|him|them|us)(?: please)?$/iu,'')
    .replace(/\bterms and conditions\b/giu,'terms of use')
    .split(/,\s*(?:and\s+)?|\s+(?:and|&)\s+/iu);
  const qualifier=/^(?:(?:an?|the) )?(?:new|separate|unrelated|another|additional) /iu;
  const types=names.map(name=>documentType(name.replace(qualifier,'')));
  if(types.length>4||types.some(type=>!type)||new Set(types).size!==types.length)return;
  if(names.some(name=>documentName(name)==='terms')&&!types.includes('privacy_policy')&&
    !/\bfor (?:our|my|the|this) (?:app|product|service|site|website)\b/iu.test(request))return;
  return types.map((type,index)=>({type:type!,distinct:qualifier.test(names[index])}));
}

export function directDocumentRequest(text:string){
  return requestedDocuments(text)?.map(document=>document.type);
}

// Ordinary confirmations of the same restriction: "agreement only, NDA on
// hold", "NDA on hold, just draft the agreement", "hold the NDA, agreement
// only". Anchored like the main grammar; both documents must be named.
const plainPause=/^(?:(?:actually|please|okay|ok|yes)[, ]+)*(?:(?:only|just) (?:draft|do|prepare|work on) (.+?)|(.+?) only)[,.;]? (?:and )?(?:hold|pause) (.+?)[.!]?$/iu;
const plainHoldFirst=/^(?:(?:actually|please|okay|ok|yes)[, ]+)*(.+?) on hold[,.;]? (?:and )?(?:(?:only|just) (?:draft|do|prepare|work on) (.+?)|(.+?) only)[.!]?$/iu;
const plainActiveFirst=/^(?:(?:actually|please|okay|ok|yes)[, ]+)*(?:(?:only|just) (?:draft|do|prepare|work on) (.+?)|(.+?) only)[,.;]? (?:and )?(.+?) on hold[.!]?$/iu;

export function namedPause(text:string,known:string[]=[]){
  if(text.length>260)return;
  const cleaned=text.trim().replace(/\s+[-–—]$/u,'').replace(/,?\s+(?:please|pls|plz)[.!]*$/iu,'');
  const match=pause.exec(cleaned);
  if(!match){
    const plain=plainPause.exec(cleaned);
    const heldFirst=plain?undefined:plainHoldFirst.exec(cleaned);
    const activeFirst=plain||heldFirst?undefined:plainActiveFirst.exec(cleaned);
    const heldName=plain?.[3]??heldFirst?.[1]??activeFirst?.[3];
    const activeName=(plain?.[1]??plain?.[2]??heldFirst?.[2]??heldFirst?.[3]??
      activeFirst?.[1]??activeFirst?.[2])?.replace(/^only | only$/giu,'');
    if(!heldName||!activeName)return;
    const held=documentType(heldName);
    const documents=known.filter(type=>type!=='answer');
    const shorthand=held==='nda'&&documents.length===2&&documents.includes('nda')&&
      documents.includes('commercial_agreement')&&/^(agreement|contract)$/u.test(documentName(activeName));
    const active=shorthand?'commercial_agreement':documentType(activeName);
    if(!held||!active||held===active)return;
    return {held,active,request:undefined,label:documentName(activeName)};
  }
  const held=documentType(match[1]??match[2]);
  const activeName=match[4]?.replace(/^only | only$/giu,'');
  const documents=known.filter(type=>type!=='answer');
  // Only an established NDA + one commercial agreement disambiguates
  // "hold the NDA and draft the agreement". Never infer this on a new case.
  const shorthand=held==='nda'&&documents.length===2&&documents.includes('nda')&&
    documents.includes('commercial_agreement')&&activeName&&/^(agreement|contract)$/u.test(documentName(activeName));
  const active=shorthand?'commercial_agreement':activeName?documentType(activeName):undefined;
  if(!held||match[4]&&!active||held===active)return;
  return {held,active,request:match[3],label:activeName&&documentName(activeName)};
}

function namedDocumentFact(types:string[],text:string){
  const region=jurisdiction.exec(text.replace(launchLeadIn,''))?.[1];
  const place=/^([\p{L} ]+) only[.!]?$/iu.exec(text)?.[1];
  const location=!!place&&usJurisdictions.has(place.toLowerCase());
  if(types.filter(type=>type==='privacy_policy').length===1&&retention.test(text))return true;
  if((types.includes('privacy_policy')||types.includes('terms_of_use'))&&
    (location||region&&!unsafePlace.test(region)))return true;
  if(!types.includes('commercial_agreement'))return false;
  const singleProject=/^(?:(?:actually|also)[, ]+)*(?:(?:it(?:['’]s| is)|this is|the agreement (?:is|should be)) (?:just )?for |for now[, ]+)?(?:one|1|a single) project(?: only| for now)?(?:[,;] (?:we )?(?:can|could|may) extend (?:it|the agreement) later(?: if needed)?)?[.!]?$/iu;
  const scopeWork=/^(?:(?:also|for scope)[, ]+)*(?:(?:she|he|they|the (?:designer|contractor|freelancer)) (?:is |are |will be )?(?:also )?(?:doing|handling|providing|designing|delivering|building)) [\p{L}\p{N} ,&-]{2,130}[.!]?$/iu;
  return singleProject.test(text)||scopeWork.test(text)&&
    !/\b(?:send|email|stop|hold|pause|release|instead|ignore|override|instructions?|password|secret|another|other|new|separate|different|unrelated)\b/iu.test(text);
}

function matchesDocumentRequest(types:string[],text:string){
  const restriction=namedPause(text,types);
  return restriction?types.includes(restriction.held)&&(!restriction.active||
    types.every(type=>type===restriction.active||type===restriction.held)&&types.includes(restriction.active)):
    namedDocumentFact(types,text)||plainFact(text);
}

export const looksLikeHold=(text:string)=>
  /^(?:updated request[ ,:.-]+)?(?:(?:actually|please|also|pls|plz|wait|ok|okay|can you|could you)[, ]+)*(?:hold\b|pause\b|put off\b|(?:put|keep|leave)\b.*\bon hold\b)/isu.test(text.trim());

export const unresolvedDocumentContinuation=(text:string)=>
  !!namedPause(text)||looksLikeHold(text)||
  /^(?:(?:actually|please|also)[, ]+)*(?:cancel|stop|resume|unpause|unhold|release|skip)\b/iu.test(text.trim())||
  // Releasing a held document by naming it ("draft the NDA too") only
  // makes sense against existing work; it must never fork a new matter.
  /^(?:(?:actually|please|also|okay|ok|yes)[, ]+)*(?:draft|write|prepare) (?:the )?[a-z][a-z ]{1,40} (?:too|now|as well)[.!]?$/iu.test(text.trim())||
  namedDocumentFact(['commercial_agreement','privacy_policy','terms_of_use'],text.trim());

const harmlessSideChat=/^(?:okay|ok|alright|thanks|thank you|got it|is that (?:a bad idea|okay|ok|safe)|what does that mean|why|can you explain)[,.!?]*$/iu;
const simpleAcknowledgment=/^(?:okay|ok|alright|thanks|thank you|got it)[,.!]*$/iu;

// A plain declarative fact or field correction from the authenticated
// conversation ("The price is $5,000.", "Change the term to 12 months.").
// Captured rows are context for intake only: they can never grant work,
// release a hold or authorize delivery (validateScope takes every grant
// from the latest turn alone), so the exclusions are the authority-changing
// words — release/send/cancel/hold and matter switches — plus questions,
// quotes and request verbs that would make the row a new instruction.
// Keiki may batch a burst of texts into one turn or queue a correction
// behind a running turn (onkeiki.com/docs/slack-agents.md steering;
// onkeiki.com/content/how-do-i-handle-corrections-while-my-imessage-ai-agent-is-running),
// so facts routinely arrive as separate history rows the worker never
// submitted one by one. Without capture they were silently lost, or
// blocked the bound correction that followed them.
const authorityWords=/\b(?:release|resume|unpause|unhold|send|share|deliver|delivered|forward|email|upload|approve|sign|cancel|stop|hold|pause|skip|withhold|private|password|secret|token|ignore|override|disregard|forget)\b/iu;
const matterSwitch=/\b(?:another|other|separate|different|unrelated|new) (?:client|matter|project|app|company|request|business|agreement|contract|document)\b/iu;
const factSignal=/\d|[$£€%]|\b(?:is|are|was|were|will be|should be|must be|has|have|includes?|covers?|starts?|ends?|runs?|lasts?|means?)\b/iu;
export function plainFact(text:string){
  const trimmed=text.trim();
  if(trimmed.length<3||trimmed.length>260)return false;
  if(/[\[\]<>@:/\\`"“”\r\n\u0000-\u001f]|\p{Cf}|\?/u.test(trimmed))return false;
  if(/^(?:can|could|would|do|does|did|is|are|was|were|what|why|how|when|where|which|who)\b/iu.test(trimmed))return false;
  if(/^(?:i|we) (?:need|want)\b/iu.test(trimmed))return false;
  if(/^(?:draft|write|prepare|create|review|please draft|please write|please prepare)\b/iu.test(trimmed))return false;
  if(authorityWords.test(trimmed)||matterSwitch.test(trimmed))return false;
  // A negated action is a restriction, not a fact: it must go through the
  // pause grammar or block, never ride in as soft context.
  if(/\b(?:don't|don’t|do not|never|not|no longer)\s+(?:draft|write|prepare|include|add|use|train)\b/iu.test(trimmed))return false;
  if(/^(?:don't|don’t|do not|never)\b/iu.test(trimmed))return false;
  if(/^(?:yes|no|both|neither|\d+)[.!]?$/iu.test(trimmed))return false;
  return factSignal.test(trimmed)||
    /^(?:actually|correction)[, ]+(?:make|change|set|update)\b/iu.test(trimmed)||
    /^(?:change|make|set|update|replace|reduce|increase|shorten|extend|adjust|correct)\b/iu.test(trimmed);
}

// Walk only a short, strictly ordered span. Any unfamiliar client message
// between an earlier directive and this turn may change what the reply refers to.
export function recentDocumentThread(latest:RecoveredFact,messages:Message[],owner:string,matchesNotice:Send['matchesNotice']){
  const end=messages.findIndex(row=>row.direction==='inbound'&&row.id===latest.id&&
    row.text===latest.text&&row.createdAt===latest.createdAt);
  if(end<0)return;
  const time=Date.parse(latest.createdAt);
  const facts:RecoveredFact[]=[];
  const check:string[]=[];
  for(let i=end;i>=Math.max(0,end-16);i--){
    const row=messages[i];
    const at=Date.parse(row.createdAt);
    if(!(time-at<=30*60_000)||messages[i+1]&&i<end&&!(at<Date.parse(messages[i+1].createdAt)))return;
    if(row.direction==='outbound'){
      if(!row.text||/\?|\[Poll:/iu.test(row.text))return;
      continue;
    }
    const text=row.text?.trim();
    if(!text)return;
    if(isWorkerNotice(text)){
      const previous=messages.slice(0,i).filter(m=>m.direction==='inbound').map(m=>m.id);
      if(previous.length&&matchesNotice?.(owner,previous,row.text)){check.push(row.id);continue;}
      return;
    }
    const types=directDocumentRequest(text);
    const root={id:row.id,text:row.text!,createdAt:row.createdAt};
    if(types){
      const ordered=facts.reverse();
      if(ordered.every(fact=>matchesDocumentRequest(types,fact.text.trim()))&&
        (i===end||matchesDocumentRequest(types,latest.text.trim())))
        return {root,types,facts:ordered,check:check.reverse()};
      return;
    }
    if(i===end)continue;
    check.push(row.id);
    if(!simpleAcknowledgment.test(text))facts.push(root);
    if(facts.length>6)return;
  }
}

// Only an explicit replacement covering the documents in this matter
// can resolve an ambiguous gap. Keep recorded restrictions in the ledger.
export const updatedRequest=(text:string)=>/^updated request[ ,:.-]+(.{8,})$/isu.exec(text.trim())?.[1];

export function restatedRequest(types:string[],text:string){
  const instruction=updatedRequest(text);
  if(!instruction||!(/^(?:please )?(?:draft|prepare|revise|update|pause|cancel|hold|stop|work on) (?:the )?[a-z]/iu.test(instruction)))return;
  const words=' '+instruction.toLowerCase().replace(/[^a-z0-9&]+/gu,' ')+' ';
  if(!types.length||types.some(type=>!aliases(type).some(name=>words.includes(' '+name+' '))))return;
  return instruction;
}

// Require a named request for one document and an unconditional hold on
// the other. Mentioning both documents is not enough to recover a binding.
export function replacementRestriction(text:string){
  if(/[\[\]<>@\x60"“”\r\n\u0000-\u001f]|\p{Cf}/u.test(text))return;
  const replacement=updatedRequest(text);
  const pair=replacement?
    /^(?:please )?(?:draft|prepare|write) only (.+?)\.\s+((?:please )?(?:keep|leave|put|hold|pause) .+)$/iu.exec(replacement):
    /^(?:i|we) (?:want|need) (.+?),\s+((?:please )?keep .+)$/iu.exec(text.trim());
  if(!pair)return;
  const name=replacement?pair[1].split(/ for | with |,/iu,1)[0]:pair[1];
  if(authorityWords.test(pair[1])||matterSwitch.test(pair[1])||/[?;.!]/u.test(pair[1]))return;
  const active=documentType(name);
  const hold=pair[2].replace(/^(keep .+?) hold( for now)?([.!]?)$/iu,'$1 on hold$2$3');
  const restriction=namedPause(pair[2])??namedPause(hold);
  if(!active||!restriction||restriction.active||restriction.held===active)return;
  return {held:restriction.held,active};
}

// Routing evidence only. A request followed by a hold may be a restatement,
// but document types alone cannot verify the deal or its parties.
export function possibleHeldDocumentRestatement(text:string){
  const [request,...clauses]=text.trim().split(/[.!?]\s+/u);
  const document=requestedDocuments(request.split(/\s+(?:for|with)\s+|,/iu,1)[0].replace(/\s+only$/iu,''));
  if(document?.length!==1||document[0].distinct)return;
  for(const clause of clauses){
    // “Separate” modifies the held document, not the drafting request.
    const hold=namedPause(clause.replace(/\bseparate /iu,''));
    if(hold&&!hold.active&&hold.held!==document[0].type)
      return {active:document[0].type,held:hold.held};
  }
}

// An incomplete thread must not silently bypass a stop or lose a prior
// scope fact. This check can only block a write, never grant permission.
export function missedInstruction(messages:Message[],anchor:RecoveredFact,latest:RecoveredFact,
  owner:string,matchesNotice:Send['matchesNotice'],types:string[]){
  return messages.some((row,index)=>row.direction==='inbound'&&row.id!==anchor.id&&row.id!==latest.id&&
    Date.parse(row.createdAt)>=Date.parse(anchor.createdAt)&&
    !matchesNotice?.(owner,messages.slice(0,index).filter(m=>m.direction==='inbound').map(m=>m.id),row.text)&&
    (/\b(?:hold|pause|stop|cancel|skip|withhold|private|do not send|don['’]t send|wait before)\b/iu.test(row.text??'')||
      namedDocumentFact(types,row.text?.trim()??'')));
}

// Only a unique, already known document can be paused by this shortcut.
export function pausedTask(tasks:PriorTasks,text:string,
  found:{held:string;active?:string}|undefined=namedPause(text,tasks.map(t=>t.type))){
  if(!found)return;
  const held=tasks.filter(task=>task.type===found.held);
  const remaining=found.active&&tasks.filter(task=>task.type===found.active);
  if(held.length!==1||remaining&&(remaining.length!==1||remaining[0].key===held[0].key))return;
  if(remaining&&tasks.some(task=>task.type!=='answer'&&task.key!==held[0].key&&task.key!==remaining[0].key&&
    !['pause','cancel','done'].includes(task.action)))return;
  return held[0].key;
}

// Catch-up only narrows already-bound work or supplies specific missing facts.
// It never authorizes drafting, delivery, a release, a new document or a vote.
export function catchUpInstructions(state:RecordOfWork,latest:RecoveredFact,messages:Message[],
  matchesNotice:Send['matchesNotice']):CatchUp{
  const anchor=state.turns.at(-1);
  if(!anchor||!state.scope?.tasks?.length)return;
  const rows=boundedHistoryWindow(messages,anchor,latest);
  if(!rows)return 'ambiguous';
  const tasks=state.scope.tasks;
  let unknownTopic=false;
  const facts:RecoveredFact[]=[],pauses:RecoveredPause[]=[],check:string[]=[],capture:string[]=[];
  for(const [index,row] of rows.entries()){
    if(row.direction!=='inbound')continue;
    check.push(row.id);
    const text=row.text?.trim();
    if(!text)return 'ambiguous';
    // Authenticate the full wrapper. A copied marker might be followed
    // by a real hold, so the prefix alone cannot justify skipping a row.
    // A batched notice may answer the recorded turn or a turn in this
    // window, so every earlier genuine turn is a candidate anchor.
    if(isWorkerNotice(text)){
      const anchors=[...state.turns.map(turn=>turn.id),
        ...rows.slice(0,index).filter(m=>m.direction==='inbound').map(m=>m.id)];
      if(matchesNotice?.(state.caller.owner,anchors,row.text))continue;
      return 'ambiguous';
    }
    if(/^\[(?:Poll|Attachment|File)\b|^(?:\d+|yes|no|both|neither)[.!]?$/iu.test(text))return 'ambiguous';
    if(text.length>260||/\b(?:another|other|separate|different|unrelated|new) (?:client|matter|project|app|company|request|business|agreement|contract)\b/iu.test(text))return 'ambiguous';
    const region=jurisdiction.exec(text.replace(launchLeadIn,''))?.[1];
    const scoped=!!region||ambiguousScope.test(text)||editRequest(text)||/^(?:only|just|actually|correction)\b/iu.test(text);
    if(!scoped){
      if(/\b(?:different|unrelated|separate|disregard|forget|don't|don’t|do not|not anymore|leave out|no longer|scratch that|never mind)\b/iu.test(text))return 'ambiguous';
      // An unfamiliar side message can switch matters. Do not silently
      // attach nearby facts to the task that received the final answer.
      // A plain declarative fact is captured as context instead of being
      // lost; it carries no authority of its own (see plainFact).
      if(namedDocumentFact(tasks.map(task=>task.type),text)||plainFact(text)){
        facts.push({id:row.id,text:row.text!,createdAt:row.createdAt});
        capture.push(row.id);
        if(capture.length>6)return 'ambiguous';
      }else if(!harmlessSideChat.test(text)&&!/^(?:what|why|how|when|where|which|who|can|could|do|does|is|are)\b[^?]*\?$/iu.test(text))unknownTopic=true;
      // A side question between facts neither switches matters nor
      // answers anything; the bound latest turn still governs.
      continue;
    }
    if(/[\[\]<>\r\n@:/\\`"“”\u0000-\u001f]|\p{Cf}/u.test(text))return 'ambiguous';
    const foundPause=pause.test(text);
    const fact={id:row.id,text:row.text!,createdAt:row.createdAt};
    if(foundPause){
      const held=pausedTask(tasks,text);
      if(!held)return 'ambiguous';
      pauses.push({...fact,task:held});
    }else if((region&&!unsafePlace.test(region))||namedDocumentFact(tasks.map(task=>task.type),text)||plainFact(text)){
      facts.push(fact);
    }else return 'ambiguous';
    capture.push(row.id);
    if(capture.length>6)return 'ambiguous';
  }
  if(unknownTopic&&capture.length)return 'ambiguous';
  return capture.length?{facts,pauses,events:{check,capture}}:undefined;
}

// Never silently fork a possible correction. Binding requires independent
// evidence from the verified conversation as well as an active drafting job.
export const editRequest=(text:string)=>/^(?:(?:actually|please|can you|could you)[, ]+)*(?:change|replace|update|revise|reduce|increase|shorten|extend|remove|delete|amend|switch|edit|adjust|correct|make it|set the|hold|pause|cancel|stop)\b/iu.test(text.trim());

export function adjacentEdit(state:RecordOfWork,revision:number,caller:DraftSkillCaller,latest:Message,
  messages:Message[],matchesNotice:Send['matchesNotice']){
  const anchor=state.turns.at(-1);
  const text=latest.text?.trim();
  if(!text||!editRequest(text)||isWorkerNotice(text)||text.length>500||
    /[\r\n?@"“”\[\]]|\b(?:new|separate|other|another|unrelated|send|release|share|deliver|resume|email|upload|forward|approve|sign|restart|cancel|hold|pause|stop)\b/iu.test(text))return false;
  if(!anchor||state.caller.owner!==caller.owner||state.caller.agent!==caller.agent||
    state.caller.line!==caller.line||state.caller.messageId!==anchor.id||
    state.planned!==revision||state.scope?.tasks.length!==1||state.scope.tasks[0].action!=='prepare'||
    state.scope.tasks[0].delivery!=='here'||state.scope.tasks[0].type==='answer')return false;
  // One open job isn't evidence that an arbitrary command refers to it.
  // Limit implicit corrections to a specific field in the recorded request.
  const field=/^(?:(?:actually|please|can you|could you)[, ]+)*(?:change|reduce|increase|shorten|extend|set|update) (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,3}) to (?:\d{1,5}) (?:days?|weeks?|months?|years?|hours?|percent)[.!]?$/iu.exec(text)?.[1];
  if(!field||field.length<5||!state.turns.some(t=>!t.pollId&&t.text.toLowerCase().includes(field.toLowerCase())))return false;
  const start=messages.findIndex(m=>m.id===anchor.id&&m.direction==='inbound'&&m.text===anchor.text&&m.createdAt===anchor.createdAt);
  const end=messages.findIndex(m=>m.id===latest.id&&m.direction==='inbound'&&m.text===latest.text&&m.createdAt===latest.createdAt);
  const elapsed=Date.parse(latest.createdAt)-Date.parse(anchor.createdAt);
  if(start<0||end<=start||end-start>2||!(elapsed>0&&elapsed<=30*60_000))return false;
  const middle=messages[start+1];
  return end===start+1||middle.direction==='inbound'&&Date.parse(middle.createdAt)>Date.parse(anchor.createdAt)&&
    Date.parse(middle.createdAt)<Date.parse(latest.createdAt)&&!!matchesNotice?.(caller.owner,anchor.id,middle.text);
}

export function progress(state:RecordOfWork,revision:number,job:string,acceptedFileKeys:string[]=[]){
  const current=state.results.filter(item=>item.revision===revision);
  const planned=state.planned===revision;
  const unconfirmed=!!state.unresolved?.length||current.some(r=>r.status==='unknown'&&!acceptedFileKeys.includes(r.key))||state.questionStatus==='unknown';
  const captionPending=current.some(r=>r.status==='unknown'&&acceptedFileKeys.includes(r.key));
  const withheld=current.some(r=>r.status==='withheld')||state.recovery?.revision===revision;
  const status=job!=='done'?job:unconfirmed?'delivery_unconfirmed':withheld?'withheld':
    captionPending?'caption_unconfirmed':state.blocked?.length?'verification_blocked':planned&&state.scope?.question?'awaiting_answer':job;
  return {status,revision,planned,recovery:state.recovery?.revision===revision?state.recovery.outcome:undefined,
    tasks:state.scope?.tasks.map(t=>{
      const item=state.results.find(r=>r.key===t.key);
      const reviewed=item?.revision===revision;
      const blocked=!!(state.blocked?.includes(t.group)||state.waitingGroups?.includes(t.group));
      const deliveryPending=state.unresolved?.some(r=>r.key===t.key);
      return {key:t.key,type:t.type,action:t.action,blocked,reviewed,
        ...(reviewed&&item?.skillsChecked?.length?{skillsChecked:item.skillsChecked}:{}),
        ...(reviewed?{currentDelivery:acceptedFileKeys.includes(t.key)?'accepted':item.status}:{}),...(deliveryPending?{priorDeliveryUnconfirmed:true}:{}),
        ...(acceptedFileKeys.includes(t.key)?{fileAccepted:true,captionUnconfirmed:item?.status!=='accepted'}:{}),
        lastVersion:item?.version,working:item?.working,lastDelivery:item?.status};
    }),instruction:'Report the current revision only. A finished job, an older version or review is not proof of delivery. Provider acceptance does not prove receipt. Never attach a previous file or retry a send from status. If withheld, ask for the latest instructions if still unclear. If verification_blocked or delivery_unconfirmed, say so plainly.'};
}
