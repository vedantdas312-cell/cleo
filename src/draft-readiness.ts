import type { DraftInput } from './draft-docx.ts';

// Inspect only generated wording, never the existing contract or quoted evidence.
// These are repair hints for the agent, not a declaration of legal completeness.
const instruction = /^(?:insert|add|draft|supply|complete|fill in|include|provide|specify)\b/i;
const material = /\b(?:governing law|jurisdiction|venue|liabilit(?:y|ies)|warrant(?:y|ies)|disclaimers?|indemn\w*|termination|refunds?|payment terms|cure period|notice period|data protection|confidentiality|dispute resolution|assignment|intellectual property|number of days)\b/i;
const unknown = /^(?:tbd|to (?:be )?(?:confirm(?:ed)?|decided|determined)|placeholder|insert here|\.{3}|_{2,})[.:\s]*$/i;
const normalize = (s:string) => s.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/g,' ').trim();

export function draftGaps(input:DraftInput) {
  const gaps: number[]=[];
  for(const [index,block] of input.blocks.entries()){
    const text=normalize(block.text);
    const field=/\b(?:within|after|before|for)\s+\[(?:number|x+|_+|tbd)\]\s+(?:(?:business|calendar)\s+)?(?:days?|months?|years?)\b/i.test(text);
    const empty=unknown.test(text.replace(/^[\d.]+\s+/,''))&&!/^_+$/.test(text);
    const placeholder=Array.from(text.matchAll(/\[([^\[\]]+)\]/g),m=>m[1].trim())
      .some(label=>instruction.test(label)||material.test(label)||unknown.test(label));
    if(field||empty||placeholder)gaps.push(index+1);
  }
  return gaps;
}

export function repairDraft(blocks:number[]) {
  return {status:'revise_draft',delivery_status:'not_sent',blocks,
    instruction:'Continue working. These one-based blocks appear to contain unfinished terms. Check the client files and applicable approved form first. Repair supported wording, keep unaffected work and resubmit. If a material decision remains, explain the trade-off and ask one question. Do not invent agreement, bypass the check or report a file failure.'};
}

export const revisit = (reason:string) => ({status:'refresh_draft',delivery_status:'not_sent',
  instruction:reason+' Keep unaffected work. Reconcile the current client request and sources before retrying. Never send or publish a cancelled draft.'});
