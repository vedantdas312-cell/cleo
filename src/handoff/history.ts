import {createHash} from 'node:crypto';
import {DocumentError} from '../docx.ts';
import {isWorkerNotice} from '../harness/worker-notice.ts';

export type Message={id:string;direction:'inbound'|'outbound';text:string|null;createdAt:string;deliveryStatus?:unknown};
export type RecoveredFact={id:string;text:string;createdAt:string};

export function boundedHistoryWindow(messages:Message[],anchor:RecoveredFact,latest:RecoveredFact):Message[]|undefined{
  const index=(turn:RecoveredFact)=>messages.findIndex(row=>row.direction==='inbound'&&
    row.id===turn.id&&row.text===turn.text&&row.createdAt===turn.createdAt);
  const start=index(anchor),end=index(latest);
  const elapsed=Date.parse(latest.createdAt)-Date.parse(anchor.createdAt);
  if(start<0||end<=start||!(elapsed>0))return;
  const rows=messages.slice(start,end+1);
  const intervening=rows.slice(1,-1);
  if(!intervening.some(row=>row.direction==='inbound'))return [];
  if(end-start>16||elapsed>30*60_000)return;
  if(rows.some((row,i)=>i>0&&!(Date.parse(row.createdAt)>Date.parse(rows[i-1].createdAt))))return;
  return intervening;
}

// Only recover a short factual answer between a delivered, exact free-text
// question and the authenticated current turn. This is data for planning, never
// an authorization or a substitute for a fresh instruction.
export function recoverPlainAnswers(messages:Message[],anchor:RecoveredFact,latest:RecoveredFact,
  question:string,owner:string,matchesNotice?:(owner:string,anchor:string|string[],text:string|null)=>boolean):RecoveredFact[]{
  const start=messages.findIndex(m=>m.id===anchor.id&&m.direction==='inbound'&&m.text===anchor.text&&m.createdAt===anchor.createdAt);
  const end=messages.findIndex(m=>m.id===latest.id&&m.direction==='inbound'&&m.text===latest.text&&m.createdAt===latest.createdAt);
  if(start<0||end<=start||end-start>8||Date.parse(latest.createdAt)-Date.parse(anchor.createdAt)>30*60_000)return [];
  const rows=messages.slice(start,end+1);
  if(rows.some((m,i)=>i>0&&Date.parse(m.createdAt)<=Date.parse(rows[i-1].createdAt)))return [];
  let delivered=false;
  const facts:RecoveredFact[]=[];
  const location=/\b(?:jurisdiction|country|state|territory|location|located|based|governing law)\b/iu.test(question);
  const terms=question.toLowerCase().match(/\b[a-z]{5,}\b/gu)?.filter(w=>
    !['which','where','would','should','please','their','there','about','provide','could','would','other','these','those'].includes(w))??[];
  for(const m of rows.slice(1,-1)){
    if(m.direction==='outbound'){
      if(delivered||m.deliveryStatus!=='delivered'||m.text!==question)return [];
      delivered=true;continue;
    }
    if(matchesNotice?.(owner,[anchor.id,...rows.slice(0,rows.indexOf(m)).filter(r=>r.direction==='inbound').map(r=>r.id)],m.text))continue;
    const text=m.text?.trim();
    if(!delivered||!text||text.length>180||isWorkerNotice(text)||
      /[\[\]<>\n\r@:/\\`"“”?\u0000-\u001f]|\b(?:password|secret|token|key|send|share|draft|write|prepare|approve|release|cancel|stop|hold|delete|ignore|instead|forget|please|must|should|not|never)\b/iu.test(text))return [];
    // Bare place names are accepted only for an explicitly geographic question.
    const place=location&&/^[\p{Lu}][\p{L}.-]*(?: [\p{Lu}][\p{L}.-]*){0,3}\.?$/u.test(text);
    const factual=/^(?:we|our|the|it|they|this)\b/iu.test(text)&&
      terms.some(w=>new RegExp('\\b'+w+'\\b','iu').test(text))&&!/[!?;]/u.test(text);
    if(!place&&!factual)return [];
    facts.push({id:m.id,text:m.text!,createdAt:m.createdAt});
    if(facts.length>4)return [];
  }
  return delivered?facts:[];
}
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
    return (await this.verifiedForTool(owner,providerId,stamped,recorded)).latest;
  }
  // Return the same authenticated history used to bind the turn, avoiding a
  // second fetch when recovering missed answers.
  async verifiedForTool(owner:string,providerId:string,stamped?:string,recorded?:Pick<Message,'id'|'createdAt'|'text'>,
    matchesNotice?:(owner:string,anchor:string|string[],text:string|null)=>boolean){
    if(typeof stamped!=='string'||!stamped.trim())throw new HistoryTurnError('missing_stamped_text');
    if(stamped.length>12000)throw new HistoryTurnError('invalid_turn_text');
    const messages=await this.messages(owner);
    const turns=this.genuineInbound(messages,owner,matchesNotice);
    const rawLast=messages.findLast(m=>m.direction==='inbound');
    const signedLatest=rawLast&&(rawLast.id===providerId||rawLast.text===stamped)&&turns.at(-1)?.id!==rawLast.id;
    const ids=new Set(turns.map(t=>t.id));
    const trusted=messages.filter(m=>m.direction==='outbound'||ids.has(m.id));
    const last=signedLatest?this.latestInbound([rawLast]):this.latestInbound(trusted);
    if(last.id!==providerId){
      const byId=messages.find(m=>m.id===providerId);
      if(byId?.direction==='inbound')throw new HistoryTurnError('superseded_turn');
      if(byId||!/^\d+$/u.test(last.id)||!providerId.trim()||/^\d+$/u.test(providerId))
        throw new HistoryTurnError('turn_id_mismatch');
      const prior=turns.some(m=>m!==last&&m.text===stamped);
      if(prior)throw new HistoryTurnError(last.text===stamped?'ambiguous_turn':'superseded_turn');
    }
    // Keiki can join inbound texts. Only strip a prefix already recorded
    // verbatim as the immediately preceding turn of this same matter.
    if(last.text!==stamped){
      const previous=turns.at(-2);
      if(!recorded?.text||!last.text||previous?.id!==recorded.id||previous.text!==recorded.text||
        previous.createdAt!==recorded.createdAt||Date.parse(previous.createdAt)>=Date.parse(last.createdAt)||
        messages.some(m=>m!==previous&&Date.parse(m.createdAt)===Date.parse(previous.createdAt))||
        messages.some(m=>m!==last&&m.direction==='inbound'&&m.text===last.text)||
        stamped!==previous.text+'\n'+last.text)throw new HistoryTurnError('stamped_text_mismatch');
    }
    return {latest:last,messages};
  }
  async verifiedPoll(owner:string,turn:Message,choice:string|undefined,
    matchesNotice?:(owner:string,anchor:string|string[],text:string|null)=>boolean){
    const messages=await this.messages(owner);
    const latest=this.latestInbound(messages);
    if(latest.id!==turn.id||latest.text!==turn.text||latest.createdAt!==turn.createdAt)return;
    const turns=this.genuineInbound(messages,owner,matchesNotice);
    if(turns.at(-1)?.id!==latest.id)return;
    const anchor=turns.at(-2);
    if(!anchor||!anchor.text||messages.some(m=>m!==anchor&&Date.parse(m.createdAt)===Date.parse(anchor.createdAt)))return;
    if(choice===undefined){
      // A number is meaningful only after one unmistakable, delivered prompt.
      if(turns.some(m=>m!==latest&&m.text?.trim()===latest.text?.trim()))return;
      const between=messages.slice(messages.indexOf(anchor)+1,messages.indexOf(latest))
        .filter(m=>m.direction==='outbound');
      const [prompt]=between;
      if(between.length!==1||!prompt.text||prompt.deliveryStatus!=='delivered'||
        messages.some(m=>m!==prompt&&(m.text===prompt.text||Date.parse(m.createdAt)===Date.parse(prompt.createdAt))))return;
      return {anchor,rendered:prompt.text};
    }
    // Any earlier answer with this value could be a changed or replayed vote.
    if(turns.some(m=>m!==latest&&
      (m.text?.trim()==='[Poll option selected: '+choice+']'||m.text?.trim()==='[Poll option deselected: '+choice+']')))return;
    // Without a stable poll ID, an older poll containing this exact option could
    // still be the one the sender meant. Substrings are not option matches.
    const polls=messages.filter(m=>m.direction==='outbound'&&m.text?.trimStart().startsWith('[Poll:')&&
      (this.pollOptions(m.text)?.includes(choice)??m.text.includes(choice)));
    if(polls.length!==1)return;
    const [poll]=polls;
    const at=Date.parse(poll.createdAt);
    if(poll.deliveryStatus!=='delivered'||at<=Date.parse(anchor.createdAt)||at>=Date.parse(latest.createdAt)||
      messages.some(m=>m!==poll&&Date.parse(m.createdAt)===at))return;
    return {anchor,rendered:poll.text};
  }
  private pollOptions(text:string):string[]|undefined{
    const match=/^\[Poll: .+ — (.+)\]$/u.exec(text.trim());
    if(!match)return undefined;
    const options=match[1].split(/, (?=\d+\. )/u).map((part,index)=>{
      const option=new RegExp('^'+(index+1)+'\\. (.+)$','u').exec(part);
      return option?.[1];
    });
    return options.length>=2&&options.every((option):option is string=>typeof option==='string')?options:undefined;
  }
  private genuineInbound(messages:Message[],owner:string,
    matchesNotice?:(owner:string,anchor:string|string[],text:string|null)=>boolean):Message[]{
    const turns:Message[]=[];
    for(const message of messages){
      if(message.direction!=='inbound')continue;
      if(turns.length&&matchesNotice?.(owner,turns.map(turn=>turn.id),message.text))continue;
      turns.push(message);
    }
    return turns;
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
