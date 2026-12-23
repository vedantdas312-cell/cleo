import type { History } from '../handoff/history.ts';
import { sha256 } from '../docx.ts';

export type Outgoing = {text:string; bytes?:Buffer; filename?:string};
export type Send = (owner:string, messageId:string, key:string, output:Outgoing, signal:AbortSignal)=>Promise<void>;

export function privateMessenger(history:Pick<History,'destination'|'messages'>,token:string,http=fetch):Send {
  return async (owner,messageId,key,output,signal)=>{
    const target={conversationId:await history.destination(owner)};
    const messages=await history.messages(owner);
    const anchor=messages.findLast(m=>m.direction==='inbound');
    if(!anchor||anchor.id!==messageId||messages.some(m=>m.id!==messageId&&m.direction==='inbound'&&
      Date.parse(m.createdAt)>=Date.parse(anchor.createdAt)))throw Error('New or ambiguous client instruction.');
    signal.throwIfAborted();
    const headers=new Headers({Authorization:'Bearer '+token,'Idempotency-Key':sha256(JSON.stringify([owner,messageId,key]))});
    let body:FormData|string;
    if(output.bytes){
      body=new FormData();
      body.set('file',new Blob([new Uint8Array(output.bytes)],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),output.filename);
      body.set('target',JSON.stringify(target));
      body.set('caption',output.text);
    }else{
      headers.set('Content-Type','application/json');
      body=JSON.stringify({target,text:output.text,format:'plain'});
    }
    const response=await http('https://onkeiki.com/api/v1/developer/messaging/'+(output.bytes?'files':'messages'),
      {headers,body,signal,redirect:'error',method:'POST'});
    if(response.status!==201)throw Error('Delivery unconfirmed.');
    const receipt=await response.json();
    if(receipt.conversationId!==target.conversationId||receipt.status!=='accepted'||
      typeof receipt.operationId!=='string'||!receipt.operationId.trim()||receipt.captionDelivered===false)
      throw Error('Delivery unconfirmed.');
  };
}
