// Runs only inside Cleo's dedicated Maritime presentation computer. It never
// receives private notes, OAuth credentials, arbitrary URLs or model code.
import {spawn} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
const input=JSON.parse(process.argv[2]??'{}');
if(!['open','locate','frame','blank'].includes(input.action)||!/^[-\w]{1,100}$/.test(input.session??''))throw new Error('Invalid presentation operation');
const stateFile='/data/cleo-presentation-state.json',endpoint='http://127.0.0.1:9223';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
let targets;
for(let i=0;i<40;i++) {
  try {targets=await fetch(endpoint+'/json/list').then(r=>r.json());break;}catch{}
  if(i===0) {
    const child=spawn('/usr/bin/chromium',['--user-data-dir=/data/cleo-public-browser','--incognito','--no-first-run','--no-default-browser-check','--disable-sync','--disable-extensions','--lang=en-US','--remote-debugging-port=9223','--remote-debugging-address=127.0.0.1','--window-size=1280,800','--app=about:blank'],{detached:true,stdio:'ignore'});child.unref();
  }
  await pause(200);
}
const target=targets?.find(t=>t.type==='page');if(!target)throw new Error('Presentation browser unavailable');
const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
let seq=0;const pending=new Map();
ws.addEventListener('message',event=>{const d=JSON.parse(event.data);if(!d.id)return;const p=pending.get(d.id);if(!p)return;pending.delete(d.id);clearTimeout(p.timer);d.error?p.reject(new Error('Browser command failed')):p.resolve(d.result);});
function call(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Browser command timeout'));},8000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
const evaluate=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result?.value;
const key=async(key,code,modifiers=0)=>{await call('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers});await call('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers});};
try {
  await call('Page.enable');
  let state;try{state=JSON.parse(await readFile(stateFile,'utf8'));}catch{}
  if(input.action==='open') {
    if(!/^[\w-]{10,200}$/.test(input.documentId??''))throw new Error('Invalid review document');
    state={session:input.session,documentId:input.documentId};
    await writeFile(stateFile,JSON.stringify(state),{mode:0o600});
    await call('Page.navigate',{url:'https://docs.google.com/document/d/'+state.documentId+'/edit?hl=en'});
  } else if(state?.session!==input.session)throw new Error('Presentation session changed');
  if(input.action==='blank') {await call('Page.navigate',{url:'about:blank'});await writeFile(stateFile,'{}');console.log(JSON.stringify({blanked:true}));}
  else {
    let ready=false;
    for(let i=0;i<50;i++) {
      ready=await evaluate(`location.origin==='https://docs.google.com' && location.pathname===${JSON.stringify('/document/d/'+state.documentId+'/edit')} && !!document.querySelector('.kix-page-paginated')`);
      if(ready)break;
      if(input.action==='frame')break;
      await pause(200);
    }
    if(!ready)throw new Error('Google review document is not ready');
    if(input.action==='locate') {
      if(!Array.isArray(input.queries)||!input.queries.length||input.queries.length>4||input.queries.some(q=>typeof q!=='string'||!q.trim()||q.length>240))throw new Error('Invalid public passage');
      let found=false;
      for(const query of input.queries) {
        await key('f','KeyF',2);await key('a','KeyA',2);await call('Input.insertText',{text:query});await pause(400);
        const matches=await evaluate("document.body.innerText.match(/(?:^|\\n)([0-9]+) of ([0-9]+)(?:\\n|$)/)?.slice(1)");
        await key('Escape','Escape');await pause(200);
        if(matches&&Number(matches[0])===1&&Number(matches[1])===1){found=true;break;}
      }
      if(!found)throw new Error('Public passage was not uniquely located in Google Docs');
    }
    {const image=await call('Page.captureScreenshot',{format:'jpeg',quality:80,captureBeyondViewport:false});const path='/data/cleo-frame-'+input.session+'.jpg';await writeFile(path,Buffer.from(image.data,'base64'),{mode:0o600});console.log(JSON.stringify({ready:true,path,mimeType:'image/jpeg'}));}
  }
} finally {ws.close();}
