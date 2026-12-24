// Adapted from Mike-Aur-Donnaoss (AGPL-3.0), src/llm/builtin_tools.rs
// https://github.com/vdfrz/Mike-Aur-Donnaoss/blob/8a1d152815045d51e1cf1249e71869d5b1f9c090/src/llm/builtin_tools.rs#L329
import {z} from 'zod';
import {formatClarifyingAnswers,offersSpecificDetails} from './clarification-guidance.ts';

const line=z.string().trim().min(1).regex(/^(?:(?!\{\{|\}\})[^\r\n])+$/u);
const option=z.strictObject({label:line.max(60),description:line.max(120).optional()});
export const questions=z.array(z.strictObject({
  header:line.max(12),question:line.max(240),multiSelect:z.boolean().optional(),
  options:z.array(option).min(2).max(5),
})).min(1).max(4);
export type Questions=z.infer<typeof questions>;
type Question={task:string;text:string;choices:string[];questions?:Questions};

export function ask_clarifying_questions(task:string,input:{questions:Questions}):Question{
  const batch=questions.parse(input.questions);
  const first=batch[0];
  const native=batch.length===1&&!first.multiSelect;
  const lines=batch.map((q,i)=>{
    const labels=q.options.map(o=>o.label.toLowerCase());
    if(new Set(labels).size!==labels.length)throw Error('Ambiguous clarification choices.');
    const lead=(batch.length>1?(i+1)+'. ':'')+q.header+' — '+q.question;
    if(native)return lead+' (Or type an answer or “skip”.)';
    return [lead+(q.multiSelect?' (Choose any that apply.)':''),
      ...q.options.map((o,j)=>String.fromCharCode(65+j)+'. '+o.label+(o.description?' — '+o.description:''))].join('\n');
  });
  const example=batch.length>1?' (e.g. 1A 2B)':' (e.g. A,B)';
  const text=lines.join('\n\n')+(native?'':'\nReply with letters'+example+' or in your own words. You can also say “skip and draft now” for a working copy.');
  if(text.length>3700)throw Error('Shorten clarification batch.');
  const choices=native?first.options.map(o=>o.label+(o.description?' — '+o.description:'')):[];
  if(new Set(choices).size!==choices.length)throw Error('Ambiguous clarification choices.');
  return {task,text,choices,questions:batch};
}

export const explicitSkip=(text:string)=>/^(?:skip(?: and draft now)?|proceed|just draft|draft now)[.!]?$/iu.test(text.trim());

// The verified history, not the model, supplies the reply. Never reinterpret
// withdrawing a vote as an answer. Keep unstructured replies in the original turn.
export function clarificationContext(turn:{text:string;inReplyTo?:Question|null;selected?:string;pollId?:string}){
  const q=turn.inReplyTo;
  if(!q?.questions||turn.pollId&&!turn.selected)return;
  if(!turn.pollId&&explicitSkip(turn.text))return {formatted:formatClarifyingAnswers({answers:[],proceed:true}),details:[]};
  const reply=turn.text.trim();
  const answers=[];
  if(q.choices.length){
    const number=/^(\d+)[.!]?$/u.exec(reply);
    const value=turn.selected??(number?q.choices[Number(number[1])-1]:reply);
    const item=q.questions[0];
    const index=q.choices.includes(value)?q.choices.indexOf(value):
      item.options.findIndex(o=>o.label.toLowerCase()===value?.toLowerCase());
    if(index<0&&(turn.pollId||number||!reply))return;
    // Keep typed corrections in latestClientText, including requests to stop.
    const other=/^other:\s*(.+)$/iu.exec(reply)?.[1];
    if(index<0&&!other)return;
    answers.push({question:item.question,selected:[item.options[index]?.label??other!]});
  }else{
    // One multi-select uses A,C. A batch uses 1B 2A or 1B,C 2A.
    const groups=q.questions.length===1?['1'+reply]:reply.split(/\s+(?=[1-4])/u);
    if(groups.length!==q.questions.length)return;
    for(const [i,item] of q.questions.entries()){
      const match=/^([1-4])\s*[:.)]?\s*([A-E](?:\s*,\s*[A-E])*)$/iu.exec(groups[i]);
      if(!match||Number(match[1])!==i+1)return;
      const letters=match[2].toUpperCase().split(/\s*,\s*/u);
      if(!item.multiSelect&&letters.length!==1)return;
      const selected=letters.map(l=>item.options[l.charCodeAt(0)-65]?.label);
      if(!selected.every(Boolean)||new Set(selected).size!==selected.length)return;
      answers.push({question:item.question,selected});
    }
  }
  return {formatted:formatClarifyingAnswers({answers,proceed:false}),
    details:answers.filter(a=>a.selected.some(offersSpecificDetails)).map(a=>a.question)};
}
