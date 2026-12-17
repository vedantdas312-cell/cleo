import { createHmac } from 'node:crypto';

// Only public guidance and short-lived anonymous counts can leave the authenticated
// tool response. A forwarded card can never authorize anything or read a file.
const stages = new Map([
  ['awaiting upload confirmation','Waiting for your uploads'],['extracting','Reading files'],
  ['reviewing','Review in progress'],['cross-checking','Checking citations'],
  ['needs attention','Some files need attention'],['needs human review','Human review needed'],
  ['preliminary review ready','Preliminary review ready'],['delayed','Review delayed'],
  ['Drive refresh failed','Drive sync interrupted'],['work paused for budget review','Review paused']
]);
const intro = '<h1>Jesse Strauss</h1><p>Your Fractional General Counsel</p><details open><summary>What to expect</summary>Business counsel for startups. Ask Teya for an introduction in Messages. Opening this card shares nothing.</details><details><summary>Before you approve</summary>Check the recipient, the full file list and how long access lasts. Approve only the exact request in Keiki Vault.</details>';
const upload = '<h1>Gather your files</h1><p>Use your private Google Drive folder. Sign in with the address you gave Teya.</p><details open><summary>01 · Client Documents</summary>Upload signed agreements, amendments, exhibits and drafts. Include any side letters or approvals. Keep the filenames and dates.</details><details><summary>02 · Review &amp; Findings</summary>Look here for the preliminary findings and questions that need your attention.</details><details><summary>03 · Drafts &amp; Revisions</summary>Keep proposed edits separate from signed originals.</details><p>Tell Teya in Messages when you’ve finished uploading.</p>';
const terms = '<h1>What changed?</h1><p>Illustration only. Check the exact wording in your documents.</p><details open><summary>“Shall pay”</summary>Look for a commitment, its deadline and any conditions that must be met first.</details><details><summary>“May pay”</summary>Check who decides whether payment happens and whether another clause limits that choice.</details><details><summary>Question to ask</summary>If the money never arrives, what happens to the shares or rights already granted?</details>';
const pages = new Map([['upload',upload],['lawyer',intro],['payment',terms]]);
function page(content:string){
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teya · Review</title>
  <style>:root{color-scheme:light dark;--ink:#172e29;--accent:#136950;--bg:#faf9f4;--line:#c8d6cd}@media(prefers-color-scheme:dark){:root{--ink:#e7f2ef;--accent:#98e6c6;--bg:#12231e;--line:#355247}}
  body{margin:0 auto;padding:24px 20px;max-width:440px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui}header{color:var(--accent);font-weight:700;letter-spacing:.14em;font-size:12px}
  h1{font:normal 31px/1.12 Georgia,serif;margin:18px 0 12px}summary{cursor:pointer;font-weight:600;color:var(--accent);padding:12px 0}details{border-top:1px solid var(--line);padding-bottom:8px}progress{width:100%;accent-color:var(--accent)}p{margin:10px 0 20px}</style>
  <body><header>TEYA &nbsp; / &nbsp; REVIEW</header><main>${content}</main></body></html>`;
}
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
    const fixed=pages.get(path);
    return fixed?page(fixed):undefined;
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
    const summary=units?read+' of '+units+' sections reviewed':files+' files received';
    const html=page(`<h1>${title}</h1><p>${summary}</p>${units?'<progress aria-label="Sections reviewed" value="'+read+'" max="'+units+'"></progress>':''}
    <details open><summary>Coverage</summary>${files} files received · ${issues} unreadable sections. Sections may include pages, tables or transcripts.</details>
    <details><summary>Independent checks</summary>${count(s.verified)} of ${count(s.checked)} findings confirmed. A completed page count doesn’t mean every conclusion is verified.</details>
    <p>Snapshot at ${new Date(now).toISOString().slice(11,16)} UTC. Ask Teya for the latest status in Messages.</p>`);
    const key=sign([s.revision,s.lastUpdate,html]);
    for(const [id,item] of this.cache)if(item.expires<=now)this.cache.delete(id);
    if(this.cache.size>=2000&&!this.cache.has(key))return result;
    this.cache.set(key,{html,expires:now+15*60*1000});
    return card(key,key,title,summary);
  }
}
