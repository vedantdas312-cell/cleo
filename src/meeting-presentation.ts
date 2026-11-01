import { createHash } from 'node:crypto';

// This page has no desktop capture, microphone, private context, links or third-party assets.
// Its only input is a short-lived, server-gated public document frame.
const script = `
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const root=document.getElementById('document'),status=document.getElementById('status');
let expires=0,busy=false,current='',content='',selected='',mode='',frameBusy=false,frameAt=0,frameUrl='',generation=0;
function blank(){current='';content='';selected='';mode='';generation++;root.replaceChildren();if(frameUrl)URL.revokeObjectURL(frameUrl);frameUrl='';status.textContent='Presentation paused';}
function text(tag,value,parent,className){const el=document.createElement(tag);el.textContent=value;if(className)el.className=className;parent.append(el);return el;}
async function imageFrame(){
 if(frameBusy||mode!=='google_doc'||performance.now()>expires)return;frameBusy=true;const version=generation;
 try{
  const response=await fetch('/meeting/presentation-frame',{headers:{Authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw new Error('unavailable');const blob=await response.blob();
  if(version!==generation||mode!=='google_doc'||performance.now()>expires)return;
  const image=root.querySelector('img');if(!image)return;
  const url=URL.createObjectURL(blob);image.src=url;if(frameUrl)URL.revokeObjectURL(frameUrl);frameUrl=url;frameAt=performance.now();
 }catch{const image=root.querySelector('img');if(image)image.removeAttribute('src');status.textContent='Google document is loading or unavailable';}
 finally{frameBusy=false;}
}
async function refresh(){
 if(busy)return;busy=true;
 try{
  const response=await fetch('/meeting/presentation-data',{headers:{Authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(700)});
  if(!response.ok)throw new Error('closed');const frame=await response.json();if(!frame.active||!frame.document)throw new Error('closed');
  expires=performance.now()+750;const fingerprint=JSON.stringify(frame);if(fingerprint===current)return;current=fingerprint;
  const doc=frame.document,redline=doc.redlines.find(r=>r.id===frame.selectedRedlineId);
  if(frame.mode==='google_doc'){
   if(mode!=='google_doc'||selected!==frame.selectedRedlineId){generation++;root.replaceChildren();const image=text('img','',root,'google-document');image.alt='Live Google Docs review copy';const caption=text('aside','',root,'change-caption');if(redline){text('strong',redline.id+' · Proposed change',caption);if(frame.selectedDiff){for(const part of frame.selectedDiff){const value=!part.added&&!part.removed&&part.value.length>100?part.value.slice(0,40)+' … '+part.value.slice(-40):part.value;text(part.added?'ins':part.removed?'del':'span',value,caption);}}else{text('del',redline.original,caption);text('ins',redline.replacement,caption);}}frameAt=0;}
   mode='google_doc';selected=frame.selectedRedlineId;void imageFrame();
  }else{
   const next=JSON.stringify(doc);
   if(mode!=='contract'||content!==next){generation++;root.replaceChildren();text('h1',doc.title,root);for(const p of doc.paragraphs){const paragraph=text('p','',root,'paragraph');paragraph.id='paragraph-'+p.id;const changes=doc.redlines.filter(r=>r.paragraphId===p.id).sort((a,b)=>p.text.indexOf(a.original)-p.text.indexOf(b.original));let cursor=0;for(const change of changes){const index=p.text.indexOf(change.original);text('span',p.text.slice(cursor,index),paragraph);text('del',change.original,paragraph);text('ins',change.replacement,paragraph);cursor=index+change.original.length;}text('span',p.text.slice(cursor),paragraph);}content=next;}
   mode='contract';if(selected!==frame.selectedRedlineId){for(const el of root.querySelectorAll('.selected'))el.classList.remove('selected');const paragraph=redline&&document.getElementById('paragraph-'+redline.paragraphId);if(paragraph){paragraph.classList.add('selected');paragraph.scrollIntoView({behavior:'smooth',block:'center'});}selected=frame.selectedRedlineId;}
  }
  status.textContent=mode==='google_doc'?'Cleo · Google Docs review copy':'Cleo · saved contract redlines';
 }catch{expires=0;blank();}finally{busy=false;}
}
setInterval(()=>{if(performance.now()>expires)blank();else if(mode==='google_doc'&&frameAt&&performance.now()-frameAt>6000){const image=root.querySelector('img');if(image)image.removeAttribute('src');}},50);
setInterval(refresh,250);setInterval(imageFrame,1500);refresh();addEventListener('pagehide',blank);
`;
export const presentationCsp = `default-src 'none'; script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
export const presentationHtml = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Cleo public contract view</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f4ef;color:#222;font:22px/1.5 Georgia,serif;padding:24px 42px;width:100vw;height:100vh;overflow:hidden}header{font:14px system-ui,sans-serif;color:#6b655b;margin-bottom:16px}h1{font-size:30px;font-weight:500}#document{height:calc(100vh - 85px);overflow:auto;scroll-behavior:smooth}.paragraph{white-space:pre-wrap;padding:12px 18px;margin:0}.selected{background:#fff4d6;border-left:4px solid #a58230}del{color:#953d35;text-decoration:line-through}ins{color:#185a43;text-decoration:underline;margin-left:4px}.google-document{display:block;width:100%;height:calc(100% - 130px);object-fit:contain;background:white}.change-caption{font:16px/1.4 system-ui,sans-serif;background:#fff;padding:12px 18px;height:130px;overflow:auto}.change-caption strong{display:block}.change-caption del,.change-caption ins,.change-caption span{white-space:pre-wrap}footer{position:fixed;bottom:10px;font:13px system-ui,sans-serif;color:#777}
</style><header>Cleo / Contract discussion</header><main id="document"></main><footer id="status">Presentation paused</footer><script>${script}</script></html>`;
