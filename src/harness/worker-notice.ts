import {createHmac,timingSafeEqual} from 'node:crypto';

// Keiki's history can include the worker's verbatim tool reply as an inbound
// message. A familiar-looking prefix alone is never evidence of its origin.
const wrapper=/^\[Background task (?:[0-9]{1,20}|[a-fA-F0-9-]{8,64}) \(worker\) finished\. This is an internal notification — relay the outcome to the user in your own words\. If the result includes sandbox file paths or items to deliver, send them with your delivery tools \(e\.g\. `send_file`\) rather than only replying in text\. It answers their message ([A-Fa-f0-9-]{36}), so reply in that message's thread\.\]\n\[Verbatim output of manage_legal_work, attached by the platform exactly as the tool returned it\]\n([^\r\n]+)$/u;

// Detection only. This also catches a client quoting a marker or a joined
// message. Call matches with the verified owner and anchor before treating
// anything as an authenticated internal notification.
export function isWorkerNotice(text:unknown):boolean{
  return typeof text==='string'&&(/\[Background task\b/iu.test(text)||
    /\[Verbatim output of manage_legal_work\b/iu.test(text));
}

export function workerNotices(secret:string){
  const sign=(owner:string,anchor:string,provider:string,result:object)=>
    createHmac('sha256',secret).update(JSON.stringify(['teya-worker-notice-v1',owner,anchor,provider,result])).digest('hex');
  return {
    stamp<T extends object>(owner:string,anchor:string,provider:string,result:T){
      return {...result,worker_receipt:sign(owner,anchor,provider,result)};
    },
    matches(owner:string,anchor:string,text:string|null){
      if(!text||text.length>32000)return false;
      const match=wrapper.exec(text);
      if(!match||match[0]!==text)return false;
      try{
        const {worker_receipt,...result}=JSON.parse(match[2]);
        if(typeof worker_receipt!=='string'||!/^[a-f0-9]{64}$/u.test(worker_receipt)||
          JSON.stringify({...result,worker_receipt})!==match[2])return false;
        return timingSafeEqual(Buffer.from(worker_receipt),Buffer.from(sign(owner,anchor,match[1],result)));
      }catch{return false;}
    },
  };
}
