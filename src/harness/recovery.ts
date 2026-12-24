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
  nda:['non-disclosure agreement','nondisclosure agreement','confidentiality agreement'],
  msa:['master services agreement','master service agreement'],
  dpa:['data processing agreement','data processing addendum'],
  business_associate_agreement:['baa'],
  cookie_notice:['cookie policy'],
};
const launchLeadIn=/^(?:(?:wait|actually|okay|shit|ah|oh)\b[ ,]*)*(?:(?:just )?(?:spoke|talked|checked) (?:to|with) (?:my|our|the) co-?founder, )?/iu;
const jurisdiction=/^(?:(?:we(?:['’]re| are) |our (?:app|product|service) is ))?(?:only )?(?:launch(?:ing|es|ed)|operat(?:ing|es)) (?:only )?in ([\p{L}.-]+(?: [\p{L}.-]+){0,4}?)(?: only| for now)?[.!]?$/iu;
const unsafePlace=/\b(?:ignore|forget|only|now|send|override|secret|instructions?|draft|hold|change|terms|release|later|minutes?|hours?|days?|weeks?|months?|years?)\b/iu;
const data='(?:voice |audio |video |call |meeting )?(?:recordings?|transcripts?|logs?)|(?:(?:account|customer|user|analytics) data)';
const duration='(?:(?:for |after |within |up to )?\\d{1,5} (?:hours?|days?|weeks?|months?|years?)|indefinitely)';
const retentionClause=`(?:(?:(?:we|our system) )?(?:automatically )?(?:keep|retain|delete|purge|erase) (?:the )?(?:${data})|(?:the )?(?:${data}) (?:(?:are|is) )?(?:automatically )?(?:kept|retained|deleted|purged|erased)) ${duration}`;
const retention=new RegExp(`^(?:(?:and|also) )?(?:(?:apparently|actually) )?${retentionClause}(?:(?:[,.] (?:and |but |while )?| (?:and |but |while )?)${retentionClause}){0,2}[.!]?$`,'iu');
const pause=/^(?:(?:actually|please|also)[, ]+)*(?:(?:hold(?: off on)?|pause|put off|skip) (.+?)|(?:put|keep|leave) (.+?) on hold)(?: for now)?(?:[,.;]? (?:and )?(?:only|just) (?:do|draft|prepare|work on) (.+?))?[.!]?$/iu;
const ambiguousScope=/\b(?:paus\w*|cancel\w*|hold(?: off)?|stop|skip|instead|release|resum\w*|unpause|send|share|deliver|forward|upload|attach|draft|prepar\w*|recordings?|transcripts?|retention|jurisdiction|launch(?:ing|es|ed)?|nda|terms of (?:use|service)|privacy (?:policy|notice))\b/iu;

type PriorTasks=NonNullable<RecordOfWork['scope']>['tasks'];
const aliases=(type:string)=>[type.replaceAll('_',' '),...(documentAliases[type]??[])];

// Only an explicit replacement covering the documents in this matter
// can resolve an ambiguous gap. Keep recorded restrictions in the ledger.
export function restatedRequest(tasks:PriorTasks,text:string){
  const instruction=/^updated request[ ,:.-]+(.{8,})$/isu.exec(text.trim())?.[1];
  if(!instruction||!(/^(?:please )?(?:draft|prepare|revise|update|pause|cancel|hold|stop|work on) (?:the )?[a-z]/iu.test(instruction)))return;
  const documents=tasks.filter(t=>t.type!=='answer'&&!['cancel','done'].includes(t.action));
  const words=' '+instruction.toLowerCase().replace(/[^a-z0-9&]+/gu,' ')+' ';
  if(!documents.length||documents.some(t=>!aliases(t.type).some(name=>words.includes(' '+name+' '))))return;
  return instruction;
}

// Only a unique, already known document can be paused by this shortcut.
export function pausedTask(tasks:PriorTasks,text:string){
  if(text.length>260)return;
  const foundPause=pause.exec(text.trim());
  if(!foundPause)return;
  const matching=(name:string)=>{
    const normalized=name.toLowerCase().replace(/^the /u,'');
    return tasks.filter(task=>task.type!=='answer'&&
      aliases(task.type).includes(normalized));
  };
  const held=matching(foundPause[1]??foundPause[2]);
  const remaining=foundPause[3]&&matching(foundPause[3]);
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
  for(const row of rows){
    if(row.direction!=='inbound')continue;
    check.push(row.id);
    const text=row.text?.trim();
    if(!text)return 'ambiguous';
    // Authenticate the full wrapper. A copied marker might be followed
    // by a real hold, so the prefix alone cannot justify skipping a row.
    if(isWorkerNotice(text)){
      if(matchesNotice?.(state.caller.owner,anchor.id,row.text))continue;
      return 'ambiguous';
    }
    if(/^\[(?:Poll|Attachment|File)\b|^(?:\d+|yes|no|both|neither)[.!]?$/iu.test(text))return 'ambiguous';
    if(text.length>260||/\b(?:another|other|separate|different|unrelated|new) (?:client|matter|project|app|company|request|business|agreement|contract)\b/iu.test(text))return 'ambiguous';
    const region=jurisdiction.exec(text.replace(launchLeadIn,''))?.[1];
    const scoped=!!region||ambiguousScope.test(text)||editRequest(text)||/^(?:only|just|actually|correction)\b/iu.test(text);
    if(!scoped){
      if(/\b(?:different|unrelated|separate|instead|disregard|forget|don't|don’t|do not|not anymore|leave out|no longer|scratch that|never mind)\b/iu.test(text))return 'ambiguous';
      // An unfamiliar side message can switch matters. Do not silently
      // attach nearby facts to the task that received the final answer.
      if(!/^(?:okay|ok|thanks|thank you|got it|is that (?:a bad idea|okay|ok|safe)|what does that mean|why|can you explain)[.!?]*$/iu.test(text))
        unknownTopic=true;
      continue;
    }
    if(/[\[\]<>\r\n@:/\\`"“”\u0000-\u001f]|\p{Cf}/u.test(text))return 'ambiguous';
    const foundPause=pause.test(text);
    const fact={id:row.id,text:row.text!,createdAt:row.createdAt};
    if(foundPause){
      const held=pausedTask(tasks,text);
      if(!held)return 'ambiguous';
      pauses.push({...fact,task:held});
    }else if((region&&!unsafePlace.test(region))||
      (retention.test(text)&&tasks.filter(task=>task.type==='privacy_policy').length===1)){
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
        ...(reviewed?{currentDelivery:acceptedFileKeys.includes(t.key)?'accepted':item.status}:{}),...(deliveryPending?{priorDeliveryUnconfirmed:true}:{}),
        ...(acceptedFileKeys.includes(t.key)?{fileAccepted:true,captionUnconfirmed:item?.status!=='accepted'}:{}),
        lastVersion:item?.version,working:item?.working,lastDelivery:item?.status};
    }),instruction:'Report the current revision only. A finished job, an older version or review is not proof of delivery. Provider acceptance does not prove receipt. Never attach a previous file or retry a send from status. If withheld, ask for the latest instructions if still unclear. If verification_blocked or delivery_unconfirmed, say so plainly.'};
}
