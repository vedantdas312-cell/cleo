import {reviewSections} from '../review/sections.ts';
import type {Finding,Page} from './index.ts';
import {IncompleteInvestigation} from './structured.ts';

export type VerificationSlice=Page&{sliceId:string};

// Keep each cited passage intact in at least one piece. Other boundaries
// prefer the same natural seams as source extraction and preserve every byte.
export function verificationBatches(pages:Page[],refs:Finding['sources'],fits:(batch:VerificationSlice[])=>boolean){
  const batches:VerificationSlice[][]=[];
  let batch:VerificationSlice[]=[];
  for(const page of pages){
    const whole={...page,sliceId:page.id+'/0-'+page.text.length};
    if(fits([whole])){
      if(!fits([...batch,whole])){batches.push(batch);batch=[];}
      batch.push(whole);
      continue;
    }
    const spans=refs.filter(ref=>ref.pageId===page.id).map(ref=>{
      const start=page.text.indexOf(ref.quote);
      return {start,end:start+ref.quote.length};
    }).filter(span=>span.start>=0);
    const inside=(at:number)=>spans.some(span=>span.start<at&&at<span.end);
    const legal=(at:number)=>!inside(at)&&!/[\uD800-\uDBFF]/.test(page.text[at-1]??'');
    const add=(start:number,end:number)=>{
      const slice={...page,text:page.text.slice(start,end),sliceId:page.id+'/'+start+'-'+end};
      if(fits([...batch,slice])){batch.push(slice);return;}
      if(batch.length){batches.push(batch);batch=[];}
      if(fits([slice])){batch.push(slice);return;}
      const middle=start+Math.floor((end-start)/2);
      let cut=middle;
      while(cut>start&&!legal(cut))cut--;
      if(cut===start){cut=middle;while(cut<end&&!legal(cut))cut++;}
      if(cut<=start||cut>=end)throw new IncompleteInvestigation('input_limit');
      add(start,cut);
      add(cut,end);
    };
    let start=0;
    for(const {end} of reviewSections(page.text)){
      if(end<page.text.length&&inside(end))continue;
      add(start,end);
      start=end;
    }
  }
  if(batch.length)batches.push(batch);
  return batches;
}
