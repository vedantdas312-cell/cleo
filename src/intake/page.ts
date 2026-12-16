import { handoffPage } from './handoff-page.ts';
import { chunkSize, formats } from './storage.ts';

export function page(nonce: string) {
  return String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cleo · Private files</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0 auto;padding:24px 18px 80px;max-width:720px;color:#1b342e;background:#f7f6f1;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Liberation Sans",Arial,system-ui,sans-serif}
header,footer,.row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
strong{font:600 28px Georgia,serif}h1,h2{font:400 30px Georgia,serif;margin:8px 0 16px}h2{font-size:23px}
section,details{margin-top:20px;padding:22px;border-radius:16px;background:white;border:1px solid #dfe4dc}
article{border-top:1px solid #dfe4dc;padding:14px 0}article p{margin:2px 0 8px}p,label,small,output{overflow-wrap:anywhere;white-space:pre-wrap}
small{display:block;color:#48625a;margin:5px 0}input,select,button{font:inherit;max-width:100%;padding:10px;border:1px solid #96aba1;border-radius:9px}
input[type=file],select,progress,label{width:100%;display:block;margin:10px 0}input[type=checkbox]{width:19px;height:19px;vertical-align:middle}
button{color:white;background:#185244;cursor:pointer;margin:4px 4px 4px 0;border-color:transparent;padding:10px 16px}
button.alt{color:#185244;background:#edf2ed}button:disabled{opacity:.55;cursor:wait}summary{cursor:pointer}
output{display:block;color:#7e3216;font-weight:600;margin:12px 0}progress{accent-color:#185244}[hidden]{display:none!important}
button,input,select{min-height:44px}input[type=checkbox]{min-height:0}button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #955723;outline-offset:3px}
audio,video{display:block;width:100%;margin:12px 0}video{max-height:60svh;background:#122521;border-radius:8px}
h1,h2,article,li{overflow-wrap:anywhere}#notice:not(:empty){padding:12px 16px;border:1px solid #dbc9b8;border-radius:12px;background:#fff9ed}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin:16px 0}
.metrics div{border-radius:10px;background:#f1f5f2;padding:12px}.metrics dt{font-size:14px}.metrics dd{margin:4px 0 0;font:24px Georgia,serif}
#progress details{margin:12px 0 0;padding:14px}#progress ul{padding-left:20px}
#progress li{padding:5px 0}#progress .warning{border-left:3px solid #af5a27;padding-left:12px;color:#7e3216}
#add input::file-selector-button{font:inherit;border:0;border-radius:6px;padding:8px 10px;background:#edf2ed;color:#185244}
@media(max-width:480px){body{padding:14px 12px 64px}section,details{padding:15px;margin-top:12px}.metrics{grid-template-columns:1fr 1fr}.row{gap:4px}h1{font-size:26px}#add button,#done,#verify{width:100%}}
#files article>b{display:block;margin:6px 0;color:#315b50}#notice{position:static}#share article{scroll-margin-top:12px}
.identity{display:flex;align-items:center;gap:14px}.identity span{background:#e8eee8;color:#185244;border-radius:50%;font:24px Georgia,serif;padding:14px}.identity div{min-width:0}
#share details,.preview{padding:14px;margin:10px 0;background:#f4f7f4;border-radius:12px}
#share input:not([type=checkbox]),textarea{display:block;width:100%;margin:6px 0;font:inherit;border:1px solid #96aba1;border-radius:9px;padding:10px;resize:vertical}
#share details p{max-height:45vh;overflow:auto}#share small{overflow-wrap:anywhere}
</style></head>
<body><header><strong>Cleo</strong> Private files <button class="alt" hidden id="logout">Sign out</button></header>
<output role="status" id="notice"></output>
<section id="gate" hidden><h1>Verify your access</h1>
<p>Check your private chat for an eight-digit code. If Cleo introduced you by email as counsel, check your inbox instead. The code expires in five minutes.</p>
<button id="send">Send code</button>
<div id="entry" hidden><p><label for="code">Verification code</label>
<input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></p>
<button id="verify">Verify and continue</button></div></section>
<main hidden id="room">
<div class="row"><h1 id="heading">Your files</h1><button class="alt" id="refresh">Refresh status</button></div>
<small id="expiry"></small>
<section hidden id="add"><h2>Add documents or media</h2>
<p id="formats">Choose documents, images, recordings or ZIP archives up to 512 MB each. Uploading here leaves any chat copies in place.</p>
<small id="resume">Keep this page open while uploading. If interrupted, reselect the same file under File receipts to resume.</small>
<input aria-label="Choose files" aria-describedby="formats resume" type="file" id="choose" multiple accept="${Object.keys(formats).map(x => '.'+x).join(',')}">
<button id="upload">Upload selected files</button><div id="queue" aria-live="polite"></div></section>
<section><h2>File receipts</h2><div id="files"></div><button hidden id="done">I’m done uploading</button></section>
<section id="progress" aria-live="polite" hidden></section>
<details id="preferences" hidden></details>
<section id="share" hidden></section>
<details id="activity" hidden><summary>Recent access history</summary><div id="events"></div></details>
</main>
<script nonce="${nonce}">
'use strict';
const $=id=>document.getElementById(id);
let token=location.hash.slice(1), context='', busy=false;
history.replaceState(null,'','/intake');
const chunkSize=${chunkSize};
const when=x=>new Date(x).toLocaleString();
const item=(parent,tag,text)=>{
  const el=document.createElement(tag);
  if(text!==undefined) el.textContent=text;
  parent.append(el);
  return el;
};
const notice=text=>{
  const box=$('notice');
  box.textContent=text;
  if(text&&!text.startsWith('Preparing '))box.scrollIntoView?.({block:'nearest'});
};
const resources=new Set();
let preview=null, mediaEpoch=0, expireTimer;
function release(url){
  if(resources.delete(url))URL.revokeObjectURL(url);
}
function closePreview(){
  if(!preview)return;
  const {player,panel,src}=preview;
  preview=null;player.onerror=null;player.pause();player.removeAttribute('src');player.load();
  panel.remove();release(src);
}
function releaseMedia(){
  mediaEpoch++;closePreview();
  for(const url of resources)release(url);
}
window.addEventListener('pagehide',releaseMedia);
window.addEventListener('pageshow',e=>{if(e.persisted && context)run(refresh)();});
function clear(){
  clearTimeout(expireTimer);releaseMedia();
  context=''; token=''; $('code').value='';
  $('room').hidden=$('logout').hidden=$('gate').hidden=true;
  $('room').replaceChildren();
}
const errors={400:'Check the information and try again.',401:'Code or link expired, or the code was incorrect.',403:'Access denied. Reopen your invitation.',409:'The file status changed. Refresh and retry.',413:'File or matter limit reached.',415:'Unsupported file type.',422:'File rejected. Check its format and make sure it is readable and unlocked.',429:'Please wait before requesting another code.'};
async function call(action,data={},extra){
  const res=await fetch('/intake/'+action,{method:'POST',redirect:'error',cache:'no-store',
    headers:{'X-Intake-Context':context,'Content-Type':extra?'application/octet-stream':'application/json',...extra},
    body:extra?data:JSON.stringify(data)});
  if(!res.ok){
    if((res.status===401 || res.status===403) && !token){clear();throw Error('Open the invitation from your message to verify again.');}
    if(res.status===422&&action==='confirm_intro')throw Error('Incorrect or expired email code. Check it or request another.');
    throw Error(errors[res.status]||'Service interrupted. Refresh and retry.');
  }
  return action==='file'?res.blob():res.json();
}
function run(fn){
  return async()=>{
    if(busy)return;
    busy=true;notice('');
    document.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{await fn();}catch(e){notice(e.message);}
    finally{busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false);}
  };
}
function button(parent,text,fn){
  const b=item(parent,'button',text);
  b.onclick=run(fn);return b;
}
$('send').onclick=run(async()=>{
  await call('challenge',{token});$('entry').hidden=false;$('send').textContent='Resend code';
  $('code').focus();
});
$('verify').onclick=run(async()=>{
  await call('verify',{token,code:$('code').value});token='';$('code').value='';$('gate').hidden=true;await refresh();
});
$('logout').onclick=run(async()=>{
  releaseMedia();
  try{await call('logout');}finally{clear();}
  notice('Signed out. Reopen your invitation to return.');
});
$('refresh').onclick=run(refresh);
$('done').onclick=run(async()=>{await call('done');await refresh();notice('Upload list confirmed. Check review progress below.');});
async function digest(blob){
  const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
async function send(file,id,parent){
  const msg=item(parent,'p',file.name+' · Preparing');
  try{
    let pos=0;
    if(id){
      const previous=await call('resume',{id});
      if(file.name!==previous.name||file.size!==previous.size)throw Error('Choose the same file to resume.');
      for(const saved of previous.digests){
        const part=file.slice(pos,pos+chunkSize);
        if(await digest(part)!==saved)throw Error('File contents changed. Start a new upload.');
        pos+=part.size;
      }
      if(pos!==previous.position)throw Error('Refresh and retry.');
    }else id=(await call('begin',{name:file.name,size:file.size})).id;
    const bar=item(parent,'progress');bar.setAttribute('aria-label','Upload progress for '+file.name);bar.max=file.size;bar.value=pos;
    while(pos<file.size){
      const part=file.slice(pos,pos+chunkSize);
      const ack=await call('chunk',part,{'X-File':id,'X-Position':String(pos)});
      if(ack.position!==pos+part.size)throw Error('Refresh and retry.');
      pos=ack.position;bar.value=pos;msg.textContent=file.name+' · '+Math.floor(100*pos/file.size)+'%';
    }
    msg.textContent=file.name+' · Checking and storing';
    await call('finish',{id});msg.textContent=file.name+' · Received';
  }catch(e){msg.textContent=file.name+' · '+e.message;}
}
$('upload').onclick=run(async()=>{
  const files=Array.from($('choose').files);
  if(!files.length)return notice('Choose files first.');
  $('queue').replaceChildren();
  for(const file of files){if(!context)return;await send(file,null,$('queue'));}
  $('choose').value='';await refresh();
});
function sizeLabel(size){
  if(size>=1048576)return (size/1048576).toFixed(1)+' MB';
  if(size>=1024)return Math.ceil(size/1024)+' KB';
  return size.toLocaleString()+' bytes';
}
const describe=f=>f.name+' · '+sizeLabel(f.size)+' · '+(f.category?'Version '+f.revision:when(f.created));
const mediaTypes=new Map(Object.entries(${JSON.stringify(Object.fromEntries(Object.entries(formats).filter(([,type])=>/^(audio|video)\//.test(type))))}));
async function fileUrl(f,mime){
  const session=context, epoch=mediaEpoch;
  const data=await call('file',{id:f.id});
  if(!session||session!==context||epoch!==mediaEpoch||data.size!==f.size)throw Error('The transfer was incomplete. Refresh and retry.');
  const src=URL.createObjectURL(data.slice(0,data.size,mime));
  resources.add(src);
  return src;
}
function mediaActions(el,f){
  const ext=f.name.split('.').pop().toLowerCase();
  const mime=mediaTypes.get(ext);
  if(mime){
    const kind=mime.startsWith('video/')?'video':'audio';
    const play=button(el,'Preview '+kind,async()=>{
      closePreview();
      const player=document.createElement(kind);
      if(!player.canPlayType(mime))return notice('This browser cannot play the file. Download it to open it on your device.');
      notice('Preparing '+sizeLabel(f.size)+' for playback…');
      const src=await fileUrl(f,mime);
      notice('');
      const panel=item(el,'div');
      preview={player,panel,src};
      player.controls=true;player.playsInline=true;player.preload='metadata';
      player.setAttribute('aria-label',f.name);
      player.onerror=()=>{
        if(preview?.player!==player)return;
        closePreview();notice('Playback unavailable. Download the file to open it on your device.');
      };
      panel.append(player);player.src=src;player.focus();
      button(panel,'Close preview',()=>{closePreview();play.focus();}).className='alt';
    });
    play.setAttribute('aria-label','Preview '+kind+' '+f.name);
  }
  const download=button(el,'Download',async()=>{
    const link=document.createElement('a');link.download=f.name;
    const src=await fileUrl(f,'application/octet-stream');
    link.href=src;link.click();setTimeout(()=>release(src),60000);
  });
  download.setAttribute('aria-label','Download '+f.name);
  if(mime)download.className='alt';
}
function renderFile(f,lawyer){
  const el=item($('files'),'article');
  item(el,'p',describe(f));
  const labels={received:'Received',checking:'Checking and storing',uploading:'Uploaded '+f.position.toLocaleString()+' bytes',retry:'Interrupted',rejected:'Rejected. Choose a readable, unlocked file.'};
  item(el,'b',f.category?'Preliminary AI draft':labels[f.stage]);
  if(f.sha256)item(el,'small','SHA-256 '+f.sha256);
  if(lawyer){
    if(f.stage==='received')mediaActions(el,f);
  }else if(f.stage==='rejected'){
    button(el,'Exclude from review',async()=>{
      if(!confirm('Exclude this rejected file from the review? Any replacement must be uploaded separately.'))return;
      await call('discard',{id:f.id});await refresh();
    }).className='alt';
  }else if(['uploading','retry'].includes(f.stage)){
    if(f.position===f.size)button(el,'Retry checks',async()=>{await call('finish',{id:f.id});await refresh();});
    else{
      const input=item(el,'input');input.type='file';input.setAttribute('aria-label','Reselect '+f.name);
      button(el,'Resume with original file',async()=>{
        if(!input.files.length)return notice('Reselect the original file first.');
        await send(input.files[0],f.id,$('queue'));await refresh();
      });
    }
    if(f.unfinished)button(el,'Exclude unfinished upload',async()=>{
      if(f.sha256&&!confirm('Exclude this upload from review? A copy may already exist in private storage. This will not erase it.'))return;
      await call('discard',{id:f.id});await refresh();
    }).className='alt';
  }
}
${handoffPage}
function sharing(state){
  const panel=$('share');panel.replaceChildren();
  panel.hidden=!state.lawyers.length&&!state.grants.length;
  item(panel,'h2','Lawyer access');
  for(const grant of state.grants){
    const row=item(panel,'article');
    item(row,'b',grant.name+' · '+grant.organization);
    item(row,'small',grant.revoked?'Revoked '+when(grant.revoked):'Expires '+when(grant.expires));
    if(grant.whole)item(row,'small','Entire matter, including files added during access.');
    for(const f of state.files.filter(f=>grant.files?.includes(f.id)))item(row,'small',describe(f)+' · '+f.sha256);
    if(!grant.revoked&&Date.parse(grant.expires)>Date.now())button(row,'Revoke access',async()=>{await call('revoke',{id:grant.id});await refresh();});
  }
  if(state.handoff)return counsel(panel,state.handoff);
  if(!state.lawyers.length)return;
  item(panel,'p','Select a verified recipient and the exact versions they may download for 24 hours. Revocation can stop future downloads. It cannot recall copies already downloaded.');
  const select=item(panel,'select');select.setAttribute('aria-label','Verified lawyer');
  item(select,'option','Choose a lawyer').value='';
  for(const p of state.lawyers)item(select,'option',p.name+' · '+p.organization).value=p.id;
  const checks=state.files.filter(f=>f.stage==='received').map(f=>{
    const label=item(panel,'label'),box=item(label,'input');box.type='checkbox';
    label.append(' '+describe(f));item(label,'small',f.sha256);
    return {box,f};
  });
  const result=item(panel,'div');
  button(panel,'Review access',async()=>{
    const p=state.lawyers.find(p=>p.id===select.value),files=checks.filter(x=>x.box.checked).map(x=>x.f);
    if(!p||!files.length)return notice('Select a recipient and at least one file.');
    const summary=files.map(f=>describe(f)+' · '+f.sha256).join('\n');
    if(!confirm('Allow '+p.name+' at '+p.organization+' to download these files for 24 hours?\n\n'+summary))return;
    const grant=await call('approve',{approved:true,hours:24,lawyer:p.id,name:p.name,organization:p.organization,binding:p.binding,files:files.map(f=>f.id)});
    result.replaceChildren();
    item(result,'p','Send this link privately to '+p.name+'. They must verify their registered number. Copy before refreshing.');
    const link=item(result,'input');link.readOnly=true;link.value=grant.url;link.select();
    button(result,'Copy private link',async()=>{await navigator.clipboard.writeText(grant.url);notice('Copied.');});
    button(result,'Revoke now',async()=>{await call('revoke',{id:grant.id});await refresh();});
  });
}
function showProgress(panel,p){
  panel.replaceChildren();
  item(panel,'h2','Review progress');
  const state=p.state||'Waiting for files';
  item(panel,'b',state.charAt(0).toUpperCase()+state.slice(1));
  if(p.lastUpdate)item(panel,'small','Last update · '+when(p.lastUpdate));
  const stats=item(panel,'dl');stats.className='metrics';
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
  function stat(label,done,total){
    const group=item(stats,'div');
    item(group,'dt',label);item(group,'dd',count(done)+' / '+count(total));
  }
  stat('Files processed',p.extracted,p.files);
  stat('Units reviewed',p.reviewed,p.units);
  stat('Findings verified',p.verified,p.checked);
  item(panel,'small','A review unit is a page, text section or media segment. Duplicate files count once. Counts may grow as processing continues.');
  if(p.units>0){
    const bar=item(panel,'progress');
    bar.setAttribute('aria-label','Evidence reviewed');bar.max=p.units;bar.value=count(p.reviewed);
  }
  const warn=text=>item(panel,'p',text).className='warning';
  if(p.unreadable||p.blocked){
    const problems=[];
    if(p.unreadable)problems.push(count(p.unreadable)+' unreadable '+(p.unreadable===1?'unit':'units'));
    if(p.blocked)problems.push(count(p.blocked)+' blocked review '+(p.blocked===1?'task':'tasks'));
    warn('Needs attention · '+problems.join(' · '));
  }
  if(p.pendingUploads?.length){
    warn('These files have not been included in the review.');
    for(const f of p.pendingUploads)item(panel,'p',f.name+' · '+f.stage);
  }
  if(p.questions?.length){
    item(panel,'h3','Open questions');
    item(panel,'small','Reply in your conversation with the agent. Use this page for files. Never share passwords or verification codes.');
    const list=item(panel,'ul');
    for(const question of p.questions)item(list,'li',question);
  }
  if(p.issues?.length){
    const box=item(panel,'details');
    item(box,'summary','Files to inspect ('+p.issues.length+' of '+count(p.unreadable)+' affected units)');
    const list=item(box,'ul');
    for(const issue of p.issues)item(list,'li',issue.path+' · Unit '+issue.page+' · '+issue.blocked);
  }
  if(p.checked>p.verified)warn('Still unverified · '+(p.checked-p.verified)+(p.checked-p.verified===1?' finding needs human review.':' findings need human review.'));
  if(p.budget_paused)warn('Some work is paused at the configured spending limit. Saved results are still available. Contact the team to resume.');
  if(p.delayed)warn('Processing is delayed. Refresh later to see the latest saved progress.');
  if(p.delivery_issue)warn('A message may have been missed. Check this page for updates.');
  if(p.memory_issue)warn('Saved context could not sync. Earlier answers may need checking.');
  if(p.ready)item(panel,'small','Preliminary review only. Check material decisions with your lawyer.');
}
async function refresh(){
  const state=await call('status');
  if(context&&context!==state.context){clear();return notice('Session changed. Reopen your link.');}
  releaseMedia();
  context=state.context;
  clearTimeout(expireTimer);
  const remaining=Date.parse(state.expires)-Date.now();
  if(remaining<=0){clear();return notice('Invitation expired. Ask for a new link.');}
  if(remaining<=2147483647)expireTimer=setTimeout(()=>{clear();notice('Invitation expired. Ask for a new link.');},remaining);
  $('room').hidden=$('logout').hidden=false;
  const lawyer=!!state.recipient;
  $('heading').textContent=lawyer?'Files for '+state.recipient.name:'Your files';
  $('expiry').textContent='Invitation expires '+when(state.expires);
  $('files').replaceChildren();
  if(!state.files.length)item($('files'),'p','No uploads yet.');
  for(const f of state.files)renderFile(f,lawyer);
  for(const group of ['review','draft']){
    const docs=(state.generated||[]).filter(f=>f.category===group);
    if(docs.length)item($('files'),'h2',group==='review'?'Review reports':'Proposed revisions');
    for(const f of docs)renderFile({...f,stage:'received'},true);
  }
  if(lawyer)return;
  $('add').hidden=$('done').hidden=$('progress').hidden=$('activity').hidden=false;
  const panel=$('progress');
  if(state.progress){
    showProgress(panel,state.progress);
    if(state.progress.summary)item(panel,'p',state.progress.summary);
  }else{
    if(!panel.childElementCount)item(panel,'h2','Review progress');
    if(!panel.querySelector('output'))item(panel,'output','Progress unavailable. Showing any previous update. Refresh to retry.');
  }
  preferences(state);
  sharing(state);
  $('events').replaceChildren();
  for(const e of state.events)item($('events'),'p',when(e.happened)+' · '+(e.name||'You')+' · '+e.event.replace(/_/g,' '));
}
if(/^[A-Za-z0-9_-]{43}$/.test(token))$('gate').hidden=false;
else{token='';run(refresh)();}
</script></body></html>`;
}
