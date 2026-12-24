import {createHmac,timingSafeEqual} from 'node:crypto';

// Keiki's history can include the worker's verbatim tool reply as an inbound
// message. A familiar-looking prefix alone is never evidence of its origin.
// Keiki can also batch several finished worker tasks into one history row
// holding multiple verbatim sections (issue #79). Such a row is internal
// only when every section carries a receipt this backend signed and no
// other text is present; one bad section poisons the whole row.
const header=/^\[Background task (?:[0-9]{1,20}|[a-fA-F0-9-]{8,64}) \(worker\) finished\. This is an internal notification — relay the outcome to the user in your own words\. If the result includes sandbox file paths or items to deliver, send them with your delivery tools \(e\.g\. `send_file`\) rather than only replying in text\. It answers their message ([A-Fa-f0-9-]{36}), so reply in that message's thread\.\]\n/u;
const verbatim=/^\[Verbatim output of manage_legal_work, attached by the platform exactly as the tool returned it\]\n/u;

// Detection only. This also catches a client quoting a marker or a joined
// message. Call matches with the verified owner and anchor before treating
// anything as an authenticated internal notification.
export function isWorkerNotice(text:unknown):boolean{
  return typeof text==='string'&&(/\[Background task\b/iu.test(text)||
    /\[Verbatim output of manage_legal_work\b/iu.test(text));
}

type Section={provider?:string;json:string};

// Split a history row into verbatim sections. Accepts one signed result,
// several full wrappers joined together, or one wrapper header followed by
// several verbatim sections. Anything else — extra client text, unsigned
// summaries, copied markers — fails to parse and stays a client turn.
function sections(text:string):Section[]|undefined{
  const found:Section[]=[];
  let rest=text;
  while(rest){
    if(found.length>=20)return;
    const head=header.exec(rest);
    if(head)rest=rest.slice(head[0].length);
    else if(!found.length)return;
    if(!verbatim.test(rest))return;
    rest=rest.replace(verbatim,'');
    const end=rest.indexOf('\n');
    const json=end<0?rest:rest.slice(0,end);
    if(!json)return;
    found.push({provider:head?.[1],json});
    rest=end<0?'':rest.slice(end+1);
    // Sections may be separated by one blank line, never by other text.
    if(rest.startsWith('\n'))rest=rest.slice(1);
  }
  return found.length?found:undefined;
}

export function workerNotices(secret:string){
  const sign=(owner:string,anchor:string,provider:string,result:object)=>
    createHmac('sha256',secret).update(JSON.stringify(['teya-worker-notice-v1',owner,anchor,provider,result])).digest('hex');
  // New receipts name their own anchor and provider inside the signed
  // payload, so a batched notice can verify each section even when Keiki
  // keeps only one wrapper header for the whole row.
  const signV2=(owner:string,anchor:string,provider:string,result:object)=>
    createHmac('sha256',secret).update(JSON.stringify(['teya-worker-notice-v2',owner,anchor,provider,result])).digest('hex');
  const equal=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
  return {
    stamp<T extends object>(owner:string,anchor:string,provider:string,result:T){
      return {...result,worker_receipt:{v:2,anchor,provider,mac:signV2(owner,anchor,provider,result)}};
    },
    // `anchor` is the genuine client turn the notice answers, or every
    // genuine turn before it when a batched row may answer several turns.
    matches(owner:string,anchor:string|string[],text:string|null){
      if(!text||text.length>64000)return false;
      const parsed=sections(text);
      if(!parsed)return false;
      const anchors=new Set(Array.isArray(anchor)?anchor:[anchor]);
      let provider=parsed[0].provider;
      return parsed.every(section=>{
        provider=section.provider??provider;
        try{
          const {worker_receipt,...result}=JSON.parse(section.json);
          if(JSON.stringify({...result,worker_receipt})!==section.json)return false;
          if(typeof worker_receipt==='string'){
            // Legacy receipt: bound to the wrapper's provider ID and to
            // one of the genuine turns before this row.
            return /^[a-f0-9]{64}$/u.test(worker_receipt)&&!!provider&&
              [...anchors].some(id=>equal(worker_receipt,sign(owner,id,provider!,result)));
          }
          const receipt=worker_receipt as {v?:unknown;anchor?:unknown;provider?:unknown;mac?:unknown}|null;
          return !!receipt&&receipt.v===2&&typeof receipt.anchor==='string'&&anchors.has(receipt.anchor)&&
            typeof receipt.provider==='string'&&typeof receipt.mac==='string'&&/^[a-f0-9]{64}$/u.test(receipt.mac)&&
            // A section with its own wrapper header must answer the
            // message that header names.
            (!section.provider||section.provider===receipt.provider)&&
            equal(receipt.mac,signV2(owner,receipt.anchor,receipt.provider,result));
        }catch{return false;}
      });
    },
  };
}
