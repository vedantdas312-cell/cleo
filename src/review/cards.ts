import { createHmac } from 'node:crypto';
import { renderGuide, renderProgress } from './card-layout.ts';

// Only public guidance and short-lived anonymous counts can leave the authenticated
// tool response. A forwarded card can never authorize anything or read a file.
const stages = new Map([
  ['awaiting upload confirmation','Waiting for your uploads'],['extracting','Reading files'],
  ['reviewing','Review in progress'],['cross-checking','Checking citations'],
  ['needs attention','Some files need attention'],['needs human review','Human review needed'],
  ['preliminary review ready','Preliminary review ready'],['delayed','Review delayed'],
  ['Drive refresh failed','Drive sync interrupted'],['work paused for budget review','Review paused']
]);
function count(n:unknown){return typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:0}
export class ReviewCards {
  private cache=new Map<string,{html:string;expires:number}>();
  private origin:string;
  private secret:string;
  constructor(origin:string,secret:string){this.origin=new URL(origin).origin;this.secret=secret}
  get(path:string,now=Date.now()){
    const item=this.cache.get(path);
    if(item&&item.expires>now)return item.html;
    if(item)this.cache.delete(path);
    return renderGuide(path);
  }
  attach(action:string,result:unknown,channel:unknown,owner:string,now=Date.now()){
    const ch=channel as {channel?:string;isDirect?:boolean}|undefined;
    if(!this.origin.startsWith('https://')||ch?.channel!=='imessage'||ch.isDirect!==true||!result||typeof result!=='object')return result;
    const r=result as Record<string,unknown>;
    if(r.error||r.approval_input||r.presentation)return result;
    const sign=(data:unknown)=>createHmac('sha256',this.secret).update('review-card-v1:'+JSON.stringify([owner,data])).digest('base64url');
    const card=(path:string,id:string,caption:string,subcaption:string)=>({...r,presentation:{
      type:'app',live:true,id,url:this.origin+'/cards/'+path,caption,subcaption}});
    if(action==='open_review'&&typeof r.matter_id==='string')return card('upload',sign(r.matter_id),'Your upload checklist','What goes into each Drive folder');
    if(action!=='review_status'&&action!=='review_uploads')return result;
    const s=(action==='review_status'?r:r.progress) as Record<string,unknown>|undefined;
    if(!s||typeof s.state!=='string'||!stages.has(s.state))return result;
    const title=stages.get(s.state)!,files=count(s.files),units=count(s.units),read=count(s.reviewed),issues=count(s.unreadable);
    const summary=units?read+' of '+units+' sections reviewed':files+(files===1?' file received':' files received');
    const html=renderProgress({title,summary,read,units,files,issues,verified:count(s.verified),checked:count(s.checked),now});
    const key=sign([s.revision,s.lastUpdate,html]);
    for(const [id,item] of this.cache)if(item.expires<=now)this.cache.delete(id);
    if(this.cache.size>=2000&&!this.cache.has(key))return result;
    this.cache.set(key,{html,expires:now+15*60*1000});
    return card(key,key,title,summary);
  }
}

// Delivery is a display preference only. The caller has already checked ownership
// and created an expiring visual. Never convert approval tools to web links.
export function routeVisual(result:unknown, origin:string, delivery:unknown, channel:unknown) {
  const ch=channel as {channel?:string;isDirect?:boolean}|undefined;
  if(ch?.channel!=='imessage'||ch.isDirect!==true||!result||typeof result!=='object')return result;
  const value=result as Record<string,unknown>;
  const p=value.presentation as {type?:string;url?:string}|undefined;
  if(value.error||value.approval_input||p?.type!=='app'||typeof p.url!=='string')return result;
  const base=new URL(origin).origin;
  if(!p.url.startsWith(base+'/'))return result;
  const path=p.url.slice(base.length);
  if(!/^\/(?:cards\/(?:upload|payment|lawyer|[\w-]{43})|walk\/[\w-]{43})$/.test(path))return result;
  const checklist=path==='/cards/upload', progress=/^\/cards\/[\w-]{43}$/.test(path);
  const {presentation,unlock_code,...rest}=value;
  const fields={...rest,...(path.startsWith('/walk/')&&unlock_code?{unlock_code}:{})};
  const purpose=checklist?'Checklist for preparation only. Never call this an upload link. No code. For upload access use review_invitation on the same matter and return the connected Client Documents link. ':
    progress?'Present this expiring progress snapshot now, alongside the measured status. No code. No time estimate. ':'';

  return {...fields,...(delivery==='vault'?{presentation}:{}),web_url:'https://pages.teyalaw.com'+path,
    delivery_instruction:purpose+(delivery==='vault'?'Check presentationDelivery. If not accepted, send web_url alone in the original direct iMessage. Never repeat the widget.':
      'Send web_url alone as an ordinary message only to the same direct iMessage thread. Never use send_widget.'+(fields.unlock_code?' Send unlock_code in a separate private text.':''))};
}
