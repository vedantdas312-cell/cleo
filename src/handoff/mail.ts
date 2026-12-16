import {createHmac,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage} from 'node:http';

export type Mail = {
  inbox_id:string;thread_id:string;message_id:string;from:string;to:string[];cc?:string[];bcc?:string[];
  reply_to?:string[];in_reply_to?:string;labels:string[];extracted_text?:string;headers?:Record<string,string>;
  authentication_results?:{dmarc?:string;dkim?:string;dkim_domain?:string;dmarc_domain?:string};
};
export type Receipt={thread_id:string;message_id:string};
export type Letter={to:string;cc?:string;subject:string;text:string;parent?:string;label?:string};
export function address(value:unknown){
  if(typeof value!=='string'||value.length>254||!/^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value))return '';
  return value.toLowerCase();
}
function mailbox(value:string){
  return address(/^([^<>\r\n,]*)<([^<>]+)>$/.exec(value)?.[2]??value);
}
export function authentic(m:Mail,from:string,inbox:string){
  const domain=from.split('@')[1],a=m.authentication_results;
  return !!domain && m.inbox_id===inbox && mailbox(m.from)===from && m.to?.length===1 && mailbox(m.to[0])===inbox
    && !m.cc?.length && !m.bcc?.length && !m.reply_to?.some(v=>mailbox(v)!==from)
    && Array.isArray(m.labels) && !m.labels.some(t=>/spam|blocked|bounced|sent|draft|quarantin/i.test(t))
    && !Object.entries(m.headers??{}).some(([k,v])=>k.toLowerCase()==='auto-submitted' && v!=='no')
    && ((a?.dmarc==='pass' && (!a.dmarc_domain||a.dmarc_domain.toLowerCase()===domain))
       || (!a?.dmarc && a?.dkim==='pass' && a.dkim_domain?.toLowerCase()===domain));
}
// Only a deliberately addressed, single-line question is shareable. Raw email and
// quoted history never become instructions, client memory or an outgoing email.
export function forFounder(text:string){
  const line=text.trim().split(/\r?\n/)[0]?.trim();
  const question=/^(?:ask (?:the )?founder|for (?:the )?(?:founder|client)):\s+(.{2,500}\?)$/i.exec(line)?.[1];
  if(!question || /[\p{Cc}\p{Cf}<>]|https?:|@|verification code|password|one.time code/iu.test(question))return;
  return question;
}
export class ProviderError extends Error {
  readonly outcome:'unknown'|'refused'|'retry';
  constructor(outcome:'unknown'|'refused'|'retry'){super('Mail request unavailable.');this.outcome=outcome;}
}
export class AgentMail {
  readonly inbox:string;
  private token:string;
  private http:typeof fetch;
  constructor(env:NodeJS.ProcessEnv, http=fetch){
    this.inbox=address(env.AGENTMAIL_INBOX_ID);
    this.token=env.AGENTMAIL_API_KEY||'';
    this.http=http;
    if(!this.inbox||!this.token||/\s/.test(this.token))throw Error('Missing AgentMail settings.');
  }
  private async request(path:string,body?:object){
    try{
      const response=await this.http('https://api.agentmail.to/v0/inboxes/'+encodeURIComponent(this.inbox)+'/'+path,{
        method:body?'POST':'GET',headers:{Authorization:'Bearer '+this.token,'Content-Type':'application/json'},
        body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(12000)
      });
      if(!response.ok)throw new ProviderError(response.status===429?'retry':
        response.status>=400&&response.status<500&&response.status!==408?'refused':'unknown');
      const data=await response.json();
      if(!data||typeof data!=='object')throw new ProviderError('unknown');
      return data;
    }catch(e){if(e instanceof ProviderError)throw e;throw new ProviderError('unknown');}
  }
  async send(letter:Letter):Promise<Receipt>{
    const {parent,to,cc,subject,text}=letter;
    if(!address(to)||!text.trim()||(cc&&!address(cc))||parent&&cc||/[\r\n]/.test(subject))throw new ProviderError('refused');
    const data=await this.request(parent?'messages/'+encodeURIComponent(parent)+'/reply':'messages/send',
      {to:[to],text,track_opens:false,...(letter.label?{labels:[letter.label]}:{}),...(parent?{reply_all:false}:{subject,...(cc?{cc:[cc]}:{})})});
    if(typeof data.message_id!=='string'||typeof data.thread_id!=='string'||!data.thread_id||!data.message_id)
      throw new ProviderError('unknown');
    return {message_id:data.message_id,thread_id:data.thread_id};
  }
  // A unique label lets a later worker recover a lost successful receipt without resending.
  async reconcile(label:string,to:string,cc?:string,parent?:string):Promise<Receipt|undefined>{
    const list=await this.request('messages?limit=2&labels='+encodeURIComponent(label));
    if(list.next_page_token||list.messages?.length!==1)return;
    const m=await this.message(list.messages[0].message_id);
    if(!m.labels?.includes(label)||!m.labels.includes('sent')||mailbox(m.from)!==this.inbox||
      m.to?.length!==1||mailbox(m.to[0])!==to||m.bcc?.length||!m.thread_id||
      (cc?(m.cc?.length!==1||mailbox(m.cc[0])!==cc):m.cc?.length)||
      (parent?m.in_reply_to!==parent:!!m.in_reply_to))return;
    return {message_id:m.message_id,thread_id:m.thread_id};
  }
  async thread(id:string):Promise<Mail[]>{
    const data=await this.request('threads/'+encodeURIComponent(id));
    if(data.thread_id!==id||data.inbox_id!==this.inbox||!Array.isArray(data.messages))throw new ProviderError('refused');
    return data.messages;
  }
  async message(id:string):Promise<Mail>{
    const m=await this.request('messages/'+encodeURIComponent(id));
    if(m.message_id!==id||m.inbox_id!==this.inbox)throw new ProviderError('refused');
    return m;
  }
}

// A notification only accelerates a private thread re-read. Never trust its body as evidence.
export async function wake(req:IncomingMessage,secret:string,inbox:string):Promise<string|undefined>{
  const id=req.headers['svix-id'],time=req.headers['svix-timestamp'],sigs=req.headers['svix-signature'];
  if(!/^whsec_[A-Za-z0-9+/]{22,}={0,2}$/.test(secret)||typeof id!=='string'||typeof time!=='string'||typeof sigs!=='string'||
    !/^\d+$/.test(time)||Math.abs(Date.now()/1000-Number(time))>300)throw new Error('Rejected notification');
  const bytes:Buffer[]=[];let n=0;
  for await(const b of req){n+=b.length;if(n>1024*1024)throw Error('Oversize notification');bytes.push(b);}
  const raw=Buffer.concat(bytes);
  const mac=createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+time+'.').update(raw).digest();
  if(!sigs.split(' ').some(s=>{const b=Buffer.from(s.slice(3),'base64');return s.startsWith('v1,')&&b.length===mac.length&&timingSafeEqual(mac,b);}))
    throw Error('Rejected notification');
  const event=JSON.parse(raw.toString());
  if(event.event_type==='message.received'&&event.message?.inbox_id===inbox&&typeof event.message.thread_id==='string')return event.message.thread_id;
}
