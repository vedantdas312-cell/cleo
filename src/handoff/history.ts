import {createHash} from 'node:crypto';
import {DocumentError} from '../docx.ts';

type Message={id:string;direction:'inbound'|'outbound';text:string;createdAt:string};
const encode=(value:string)=>Buffer.from(value).toString('base64url');
function requireHistory(value:unknown):asserts value{
  if(!value)throw new DocumentError('Cannot verify a complete, single-matter iMessage history. Nothing shared.');
}
export const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
export class History {
  key:string;
  line:string;
  resolve:(owner:string)=>Promise<string|undefined>;
  http:typeof fetch;
  constructor(key:string,line:string,resolve:History['resolve'],http=fetch){
    this.key=key;this.line=line;this.resolve=resolve;this.http=http;
  }
  private async list(path:string,field:string){
    const rows=[],seen=new Set<string>();
    let cursor='';
    const signal=AbortSignal.timeout(12000);
    do{
      requireHistory(this.key&&!seen.has(cursor)&&seen.size<100);
      seen.add(cursor);
      const response=await this.http('https://onkeiki.com/api/v1/developer/messaging/'+path+'?limit=100'+
        (cursor?'&cursor='+encodeURIComponent(cursor):''),{
        redirect:'error',headers:{Authorization:'Bearer '+this.key},signal});
      requireHistory(response.ok);
      const data=await response.json();
      requireHistory(Array.isArray(data[field])&&(data.nextCursor===null||typeof data.nextCursor==='string'&&data.nextCursor));
      rows.push(...data[field]);cursor=data.nextCursor;
    }while(cursor);
    return rows;
  }
  async connection(){
    const id='line_'+encode(this.line);
    requireHistory((await this.list('connections','connections')).filter(c=>c.id===id&&c.channel==='imessage').length===1);
    return id;
  }
  // Verify a known direct conversation without reading any messages.
  async destination(owner:string){
    const sender=await this.resolve(owner);
    requireHistory(sender&&/^\+[1-9]\d{7,14}$/.test(sender));
    const connection=await this.connection();
    const id='dest_'+encode(connection+'\n'+sender);
    const destinations=await this.list('connections/'+connection+'/destinations','destinations');
    requireHistory(destinations.filter(d=>d.id===id&&d.conversationId===id&&d.placement==='conversation').length===1);
    return id;
  }
  async messages(owner:string):Promise<Message[]>{
    const id=await this.destination(owner);
    const messages:Message[]=await this.list('conversations/'+id+'/messages','messages');
    requireHistory(messages.length&&messages.every(m=>typeof m.id==='string'&&m.id&&Number.isFinite(Date.parse(m.createdAt))&&
      ['inbound','outbound'].includes(m.direction))&&new Set(messages.map(m=>m.id)).size===messages.length);
    return messages.sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt));
  }
  async latest(owner:string){
    return this.latestInbound(await this.messages(owner));
  }
  // Keiki's ChannelEnvelope.messageId names a provider message. Its messaging
  // API exposes a separate history row ID. Keep the row ID for every subsequent
  // freshness check, deduplication key and delivery. Never use model input here.
  async latestForTool(owner:string,providerId:string,stamped?:string){
    const messages=await this.messages(owner);
    const last=this.latestInbound(messages);
    if(last.id===providerId)return last;
    requireHistory(typeof stamped==='string'&&stamped.trim()&&last.text===stamped&&
      /^\d+$/u.test(last.id)&&/[^0-9]/u.test(providerId)&&providerId.trim()&&
      !messages.some(m=>m.id===providerId)&&
      messages.filter(m=>m.direction==='inbound'&&m.text===stamped).length===1);
    return last;
  }
  private latestInbound(messages:Message[]){
    const last=messages.findLast(m=>m.direction==='inbound');
    requireHistory(last);
    const age=Date.now()-Date.parse(last.createdAt);
    requireHistory(last.direction==='inbound'&&age>=-5000&&age<300000&&messages.filter(m=>Date.parse(m.createdAt)===Date.parse(last.createdAt)).length===1);
    return last;
  }
  async snapshot(owner:string,anchor:string){
    const rows=await this.messages(owner);
    const first=rows.findIndex(m=>digest(m.id)===anchor);
    requireHistory(first>=0&&rows[first].direction==='inbound');
    for(let n=Math.max(first,1);n<rows.length;n++)
      requireHistory(Date.parse(rows[n-1].createdAt)<Date.parse(rows[n].createdAt));
    const text=rows.slice(first).map(m=>{
      requireHistory(typeof m.text==='string'&&m.text.trim());
      const safe=m.text.replace(/https?:\/\/[^\s]+/gi,'[link removed]')
        .replace(/\b(?:\d[ -]?){6,8}\b/g,'[number removed]')
        .replace(/\b[\w-]{32,}\b/g,'[token removed]');
      requireHistory(!/password|passphrase|api[ _-]?key|bearer |private key|secret key|<tool|tool_call|[\u202a-\u202e\u2066-\u2069]|[\u0000-\u0008\u000b-\u001f]/iu.test(safe));
      return m.createdAt+' '+(m.direction==='inbound'?'Client':'Teya')+'\n'+safe;
    }).join('\n\n');
    requireHistory(Buffer.byteLength(text)<=100000);
    return text;
  }
}
