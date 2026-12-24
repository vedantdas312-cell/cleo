import type {Message} from '../handoff/history.ts';
import type {Send} from './transport.ts';
import type {Scope,Turn} from './plan.ts';

type Question=NonNullable<Scope['question']>;

export function clarification(work_id:string,question_id:string,q:Question){
  return {status:'clarify',work_id,question_id,question:q.text,choices:q.choices,
    instruction:'Stop here. Return this exact result to Maru. No more calls for this message. Do not promise progress or delivery. Ask once here, verbatim, only if not already shown. With choices use native ask_question with the exact question and options in order, or number them if unavailable. With no choices send the entire text once. Accept typed answers and explicit skip. Pass the next reply with work_id and reply_to set to question_id.'};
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
  // Keiki records the worker's own tool result as inbound. Only one
  // intact receipt for this sender and this turn may be ignored.
  let seenNotice=false;
  return messages.slice(start+1).every(m=>{
    if(!(Date.parse(m.createdAt)>at))return false;
    if(m.direction==='inbound'){
      if(seenNotice||!matchesNotice?.(owner,anchor.id,m.text))return false;
      seenNotice=true;
      return true;
    }
    return m.direction==='outbound'&&!!m.text?.trim()&&!m.text.includes(question)&&
      !/[?？]|\[(?:poll|voice|audio|attachment)\b/iu.test(m.text);
  });
}
