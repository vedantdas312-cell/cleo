import { task } from '@trigger.dev/sdk';
import { createHmac } from 'node:crypto';

// Trigger only receives opaque IDs. Evidence and model credentials stay on Maritime.
export const review = task({
  id:'cleo-review', queue:{concurrencyLimit:3},maxDuration:900,
  retry:{maxAttempts:3,minTimeoutInMs:10000,maxTimeoutInMs:60000,factor:2},
  run:async({id,lease}:{id:string;lease:string})=>{
    const url=new URL('/internal/review',process.env.CLEO_REVIEW_ORIGIN);
    const key=process.env.CLEO_TASK_SECRET;
    if(url.protocol!=='https:'||!key||key.length<32)throw Error('Missing callback configuration.');
    const body=JSON.stringify({id,lease});
    const result=await fetch(url,{method:'POST',redirect:'error',body,signal:AbortSignal.timeout(840000),
      headers:{'content-type':'application/json','x-cleo-task':createHmac('sha256',key).update(body).digest('hex')}});
    if(result.status!==204) throw Error('Review callback unavailable.');
  }
});
