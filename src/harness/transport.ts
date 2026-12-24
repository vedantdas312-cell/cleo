import type {workerNotices} from './worker-notice.ts';
import type { History } from '../handoff/history.ts';
import { sha256 } from '../docx.ts';
import {needsQuestion} from './question-relay.ts';
import type {Turn} from './plan.ts';

export type Outgoing = {text:string; bytes?:Buffer; filename?:string; fallback?:{anchor:Turn;question:string}};
export class SupersededBeforeSend extends Error {}
export const isHarmlessAcknowledgment=(text:string|null)=>!!text&&/^(?:thanks|thank you)[.!]?$/iu.test(text.trim());
export const supersededReplayWindowMs=600_000;
export type Send = ((owner:string, messageId:string, key:string, output:Outgoing, signal:AbortSignal,
  receipt?:Record<string,unknown>, reconcile?:boolean)=>Promise<void>) & {credentialScope?:string; stampNotice?:ReturnType<typeof workerNotices>['stamp']; matchesNotice?:ReturnType<typeof workerNotices>['matches']};

export function privateMessenger(history:Pick<History,'destination'|'messages'>,token:string,http=fetch,notices?:ReturnType<typeof workerNotices>):Send {
  const send:Send=async (owner,messageId,key,output,signal,receipt={},reconcile=false)=>{
    const target={conversationId:await history.destination(owner)};
    if(receipt.destination&&receipt.destination!==sha256(target.conversationId))throw Error('Destination changed.');
    receipt.destination=sha256(target.conversationId);
    if(!reconcile){
      const messages=await history.messages(owner);
      const anchor=messages.find(m=>m.direction==='inbound'&&m.id===messageId);
      if(!anchor)throw Error('New or ambiguous client instruction.');
      if(output.fallback&&!needsQuestion(messages,output.fallback.anchor,output.fallback.question,owner,notices?.matches))
        throw new SupersededBeforeSend('Question no longer needed.');
      const time=Date.parse(anchor.createdAt);
      const later=messages.filter(m=>m.direction==='inbound'&&m.id!==messageId&&Date.parse(m.createdAt)>=time&&
        !(Date.parse(m.createdAt)>time&&isHarmlessAcknowledgment(m.text)));
      if(later.length&&!(later.length===1&&Date.parse(later[0].createdAt)>time&&
        notices?.matches(owner,messageId,later[0].text)))throw new SupersededBeforeSend('New or ambiguous client instruction.');
    }
    signal.throwIfAborted();
    if(receipt.retryAfter&&Number(receipt.retryAfter)>Date.now())throw Error('Operation in progress.');
    const captionOnly=receipt.fileAccepted===true;
    const component=captionOnly?key+'-caption':key;
    const id=sha256(JSON.stringify([owner,messageId,component]));
    if(reconcile&&(!receipt.operationId||receipt.key!==id||captionOnly||!receipt.requestedAt||
      Date.now()-Number(receipt.requestedAt)>supersededReplayWindowMs))throw Error('Cannot safely replay a superseded request.');
    receipt.requestedAt??=Date.now();
    receipt[captionOnly?'captionKey':'key']=id;
    const headers=new Headers({Authorization:'Bearer '+token,'Idempotency-Key':id});
    let body:FormData|string;
    const file=output.bytes&&!captionOnly?output.bytes:undefined;
    if(file){
      body=new FormData();
      body.set('file',new Blob([new Uint8Array(file)],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),output.filename);
      body.set('target',JSON.stringify(target));
      body.set('caption',output.text);
    }else{
      headers.set('Content-Type','application/json');
      body=JSON.stringify({target,text:output.text,format:'plain'});
    }
    const response=await http('https://onkeiki.com/api/v1/developer/messaging/'+(file?'files':'messages'),
      {headers,body,signal,redirect:'error',method:'POST'});
    const result=await response.json();
    if(response.status===409&&result?.code==='recipient_reply_required'){
      // The recipient must reply before another send. Preserve any earlier
      // uncertain receipt and prevent automatic replays on this revision.
      receipt.terminal=true;
      throw Error('Recipient reply required.');
    }
    if(response.status===409&&result?.code==='operation_in_progress'){
      const retry=response.headers.get('retry-after')??'';
      receipt.retryAfter=/^\d+$/.test(retry)?Date.now()+Number(retry)*1000:Date.parse(retry)||Date.now()+5000;
      throw Error('Operation in progress.');
    }
    const field=captionOnly?'captionOperationId':'operationId';
    if(result?.status==='rejected'||result?.code==='idempotency_conflict'){
      if(result.status==='rejected'&&
        (response.status!==502||result.conversationId!==target.conversationId||typeof result.operationId!=='string'||
          !result.operationId.trim()||receipt[field]&&result.operationId!==receipt[field]))
        throw Error('Delivery unconfirmed.');
      if(result.status==='rejected')receipt[field]=result.operationId;
      receipt.terminal=true;
      receipt.rejected=result?.status==='rejected';
      throw Error('Delivery rejected.');
    }
    if(result?.conversationId!==target.conversationId||typeof result.operationId!=='string'||!result.operationId.trim())
      throw Error('Delivery unconfirmed.');
    if(receipt[field]&&receipt[field]!==result.operationId)throw Error('Operation changed.');
    receipt[field]=result.operationId;
    if(response.status!==201||result.status!=='accepted')throw Error('Delivery unconfirmed.');
    if(file&&result.captionDelivered===false){
      receipt.fileAccepted=true;
      if(reconcile)return;
      return send(owner,messageId,key,output,signal,receipt);
    }
    receipt.accepted=true;
  };
  // Keiki binds each idempotency key to the issuing credential.
  send.credentialScope=sha256(token);
  if(notices){
    send.stampNotice=notices.stamp;
    send.matchesNotice=notices.matches;
  }
  return send;
}
