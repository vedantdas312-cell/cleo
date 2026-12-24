import type {Message} from '../handoff/history.ts';
import type {Send} from './transport.ts';
import type {Scope,Turn} from './plan.ts';

type Question=NonNullable<Scope['question']>;

// A standalone acknowledgment can leave already authorized work alone.
// Never use it to answer a question, release a hold or start a job.
export const isHarmlessAcknowledgment=(text:string|null)=>!!text&&
  /^(?:ok|okay|thanks|thank you|alright|all right|got it)[,.!]*$/iu.test(text.trim());

// Chat questions frequently omit punctuation. An "OK" to a proposed
// change cannot count as incidental chatter, even without a question mark.
const possiblePrompt=(m:Message)=>!m.text?.trim()||
  /[?？]|\[(?:poll|voice|audio|attachment)\b|\b(?:confirm|choose|reply|select|let me know|tell me)\b/iu.test(m.text)||
  /\b(?:(?:should|shall|could|can|may|would|do|did|will)\s+(?:i|we|you)|want me to|which (?:one|option)|is (?:that|this) (?:ok|okay|right))\b/iu.test(m.text);

// History is chronological. Keiki can append a worker receipt for the
// original request or for a later no-op. Verify each once against its own
// anchor. A correction before an acknowledgment always stops delivery.
export function unchangedAfter(messages:Message[],anchor:Pick<Message,'id'|'createdAt'>,
  owner:string,matchesNotice:Send['matchesNotice'],question?:string){
  const at=Date.parse(anchor.createdAt);
  const receipts=new Map([[anchor.id,at]]);
  let prompted=false;
  for(const row of messages){
    const time=Date.parse(row.createdAt);
    if(row.id===anchor.id||time<at)continue;
    if(row.direction==='outbound'){
      prompted ||= possiblePrompt(row);
      if(question!==undefined&&(prompted||row.text?.includes(question)))return false;
      continue;
    }
    if(!(time>at))return false;
    if(isHarmlessAcknowledgment(row.text)&&!prompted){
      receipts.set(row.id,time);
      continue;
    }
    const anchors=[...receipts].filter(([,start])=>time>start).map(([id])=>id);
    if(!anchors.length)return false;
    // A single result consumes only its own anchor; one batched notice
    // can carry receipts for several earlier turns and consumes them all.
    const single=anchors.find(id=>matchesNotice?.(owner,id,row.text));
    if(single)receipts.delete(single);
    else if(matchesNotice?.(owner,anchors,row.text))
      for(const id of anchors)receipts.delete(id);
    else return false;
  }
  return true;
}

export function clarification(work_id:string,question_id:string,q:Question){
  const relay_mode=q.choices.length?'exact_options':'text';
  const relay=relay_mode==='exact_options'
    ? 'Use native ask_question with the exact question and options in order, or number the same options in order if unavailable and append "Reply with a number or in your own words."'
    : 'With no choices send the entire text once. Do not use polls, invent options or call ask_question.';
  return {status:'clarify',work_id,question_id,question:q.text,choices:q.choices,relay_mode,
    instruction:'Stop here. Return this exact result to Maru. No more calls for this message. Do not promise progress or delivery. Do not send progress. Ask once here, verbatim, only if not already shown. '+relay+
      ' Accept typed answers and explicit skip. Pass the next reply privately with the original work_id and reply_to set to this question_id. Never substitute transport UUIDs.'};
}

export function questionText(q:Question){
  return [q.text,...q.choices.map((choice,i)=>(i+1)+'. '+choice),
    ...(q.choices.length?['Reply with a number or in your own words.']:[])].join('\n');
}

// Missing or ambiguous evidence can suppress a reminder, never authorize one.
// A voice reply or an alternate rendering of a poll may have no usable text.
export function needsQuestion(messages:Message[],anchor:Turn,question:string,
  owner:string,matchesNotice:Send['matchesNotice']){
  const at=Date.parse(anchor.createdAt);
  const age=Date.now()-at;
  if(!(age>=0&&age<=300000))return false;
  const start=messages.findIndex(m=>m.id===anchor.id&&m.direction==='inbound'&&
    m.text===anchor.text&&m.createdAt===anchor.createdAt);
  if(start<0||messages.some(m=>m.id!==anchor.id&&Date.parse(m.createdAt)===at))return false;
  return unchangedAfter(messages.slice(start),anchor,owner,matchesNotice,question);
}
