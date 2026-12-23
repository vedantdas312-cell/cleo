import {createHash} from 'node:crypto';
import {DocumentError} from '../docx.ts';

type Message={id:string;direction:'inbound'|'outbound';text:string|null;createdAt:string;deliveryStatus?:unknown};
const encode=(value:string)=>Buffer.from(value).toString('base64url');
const unavailable='Cannot verify a complete, single-matter iMessage history. Nothing shared.';
function requireHistory(value:unknown):asserts value{
  if(!value)throw new DocumentError(unavailable);
}
export class HistoryTurnError extends DocumentError {
  readonly reason:'history_unavailable'|'missing_stamped_text'|'invalid_turn_text'|
    'turn_id_mismatch'|'stamped_text_mismatch'|'stale_turn'|'superseded_turn'|'ambiguous_turn';

  constructor(reason:HistoryTurnError['reason']){
    super(unavailable);
    this.reason=reason;
  }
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
    requireHistory(messages.length&&messages.every(m=>m&&typeof m.id==='string'&&m.id.trim()&&typeof m.createdAt==='string'&&
      Number.isFinite(Date.parse(m.createdAt))&&(m.text===null||typeof m.text==='string')&&
      ['inbound','outbound'].includes(m.direction))&&new Set(messages.map(m=>m.id)).size===messages.length);
    return messages.sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt));
  }
  async latest(owner:string){
    return this.latestInbound(await this.messages(owner));
  }
  // The tool envelope uses the provider message ID. The messaging API may use
  // a numeric history row ID, which is the anchor for freshness and delivery.
  async latestForTool(owner:string,providerId:string,stamped?:string,recorded?:Pick<Message,'id'|'createdAt'|'text'>){
    if(typeof stamped!=='string'||!stamped.trim())throw new HistoryTurnError('missing_stamped_text');
    if(stamped.length>12000)throw new HistoryTurnError('invalid_turn_text');
    const messages=await this.messages(owner);
    const last=this.latestInbound(messages);
    if(last.id!==providerId){
      const byId=messages.find(m=>m.id===providerId);
      if(byId?.direction==='inbound')throw new HistoryTurnError('superseded_turn');
      if(byId||!/^\d+$/u.test(last.id)||!providerId.trim()||/^\d+$/u.test(providerId))
        throw new HistoryTurnError('turn_id_mismatch');
      const prior=messages.some(m=>m!==last&&m.direction==='inbound'&&m.text===stamped);
      if(prior)throw new HistoryTurnError(last.text===stamped?'ambiguous_turn':'superseded_turn');
    }
    // Keiki can join inbound texts. Only strip a prefix already recorded
    // verbatim as the immediately preceding turn of this same matter.
    if(last.text!==stamped){
      const previous=messages.filter(m=>m.direction==='inbound').at(-2);
      if(!recorded?.text||!last.text||previous?.id!==recorded.id||previous.text!==recorded.text||
        previous.createdAt!==recorded.createdAt||Date.parse(previous.createdAt)>=Date.parse(last.createdAt)||
        messages.some(m=>m!==previous&&Date.parse(m.createdAt)===Date.parse(previous.createdAt))||
        messages.some(m=>m!==last&&m.direction==='inbound'&&m.text===last.text)||
        stamped!==previous.text+'\n'+last.text)throw new HistoryTurnError('stamped_text_mismatch');
    }
    return last;
  }
  async verifiedPoll(owner:string,turn:Message,choice:string,
    matchesNotice?:(owner:string,anchor:string,text:string|null)=>boolean){
    const messages=await this.messages(owner);
    const latest=this.latestInbound(messages);
    if(latest.id!==turn.id||latest.text!==turn.text||latest.createdAt!==turn.createdAt)return;
    const inbound=messages.filter(m=>m.direction==='inbound');
    const before=inbound.at(-3),previous=inbound.at(-2);
    // Delegated calls can insert a signed tool receipt before the poll. Ignore
    // at most one, authenticated for exactly this owner and original inbound.
    const receipt=before&&previous&&matchesNotice?.(owner,before.id,previous.text)?previous:undefined;
    const anchor=receipt?before:previous;
    if(!anchor||!anchor.text||messages.some(m=>m!==anchor&&Date.parse(m.createdAt)===Date.parse(anchor.createdAt)))return;
    if(messages.some(m=>m!==latest&&m.direction==='inbound'&&
      (m.text?.trim()==='[Poll option selected: '+choice+']'||m.text?.trim()==='[Poll option deselected: '+choice+']')))return;
    // Another native poll that could contain this choice makes an ID-less vote
    // ambiguous even if that poll is older or lacks a confirmed delivery.
    const polls=messages.filter(m=>m.direction==='outbound'&&m.text?.trimStart().startsWith('[Poll:')&&m.text.includes(choice));
    if(polls.length!==1)return;
    const [poll]=polls;
    const at=Date.parse(poll.createdAt);
    if(receipt&&(Date.parse(receipt.createdAt)<=Date.parse(anchor.createdAt)||Date.parse(receipt.createdAt)>=at||
      messages.some(m=>m!==receipt&&Date.parse(m.createdAt)===Date.parse(receipt.createdAt))))return;
    if(poll.deliveryStatus!=='delivered'||at<=Date.parse(anchor.createdAt)||at>=Date.parse(latest.createdAt)||
      messages.some(m=>m!==poll&&Date.parse(m.createdAt)===at))return;
    return {anchor,rendered:poll.text};
  }
  private latestInbound(messages:Message[]){
    const last=messages.findLast(m=>m.direction==='inbound');
    if(!last)throw new HistoryTurnError('history_unavailable');
    const time=Date.parse(last.createdAt);
    const age=Date.now()-time;
    if(!(age>=-5000&&age<300000))throw new HistoryTurnError('stale_turn');
    if(messages.some(m=>m!==last&&Date.parse(m.createdAt)===time))throw new HistoryTurnError('ambiguous_turn');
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
