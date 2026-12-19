import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { ExamplePages } from '../src/review/example.ts';
import { Narration } from '../src/speech/narration.ts';
// @ts-expect-error Worker is JavaScript.
import { serve } from '../pages/worker.mjs';

const script = `say 1 "Hey, so here’s how it works. Imagine a payment that depends on approval."
box task at=180,43 size=172,52 color=blue
label line1 at=180,43 text="Work delivered" color=white
say 2 "Delivery starts the review. It does not answer the next question."
arrow a at=180,72 to=180,110 color=blue
stroke gate pts=180,117;276,174;180,231;84,174;180,117 color=gold
label ask at=180,174 text="Approved?" color=gold
say 3 "If the work is approved, the payment clock starts."
stroke yespath pts=84,174;64,174;64,219 color=mint
label yes at=65,242 text="Yes" color=mint
arrow ya at=64,268 to=64,301 color=mint
box pay at=85,338 size=146,58 color=mint
label paid at=85,338 text="Clock starts" color=mint
say 4 "If it is not approved, look for a correction or review period."
stroke nopath pts=276,174;296,174;296,219 color=pink
label no at=296,242 text="No" color=pink
arrow na at=296,268 to=296,301 color=pink
box wait at=275,338 size=146,58 color=pink
label waiting at=275,338 text="Check review" color=pink
say 5 "So the detail to check is what counts as approval, not just when you delivered."
highlight focus target=ask color=gold
stroke emphasis pts=139,194;164,192;204,191;220,193 color=gold`;
const direct = {channel:'imessage',isDirect:true};
const site = 'https://pages.teyalaw.com';
const origin = 'https://b259077e-1eff-426b-8f36-2289b6f445e2.mtm.sh';

test('authored scenes require the exact unlock session; the browser never chooses the script',async t=>{
  const spoken:string[]=[];
  const pages=new ExamplePages(origin,new Narration(async line=>{
    spoken.push(line);
    const bytes=Buffer.alloc(24000);
    for(let i=0;i<bytes.length;i+=2)bytes.writeInt16LE(Math.round(600*Math.sin(i/15)),i);
    return bytes;
  }));
  const backend=createServer(async(req,res)=>{
    if(!await pages.handle(req,res,new URL(req.url!,origin)))res.writeHead(404).end();
  });
  backend.listen(0,'127.0.0.1');
  await once(backend,'listening');
  t.after(()=>{backend.close();});
  const base='http://127.0.0.1:'+(backend.address() as {port:number}).port;
  const load=(url:string,init:RequestInit)=>{
    assert(!new Headers(init.headers).get('cookie')?.includes('unrelated'));
    return fetch(base+new URL(url).pathname,init);
  };
  const page=(url:string,init?:RequestInit):Promise<Response>=>serve(new Request(url,init),{},load);
  const example={scene_script:script,topic:'obligations',title:'Approval',question:'What is approval?',next:'Check terms.',
    steps:[{outcome:'Review comes first.',assumption:'Approval is required.'}]};
  assert.throws(()=>pages.issue(example,{...direct,isDirect:false}));
  const issued=pages.issue(example,direct);
  assert.ok('unlock_code' in issued);
  const url=issued.web_url;
  const cue=(n:number,cookie='')=>({method:'POST',headers:{origin:site,'Content-Type':'application/json',cookie},body:JSON.stringify({cue:n})});
  const locked=await (await page(url)).text();
  assert.match(locked,/8-digit code/);
  assert.doesNotMatch(locked,/Work delivered/);
  assert.equal((await page(url+'/narration',cue(0))).status,403);
  const opened=await page(url,{method:'POST',headers:{origin:site,'Content-Type':'application/x-www-form-urlencoded'},body:'pin='+issued.unlock_code});
  const cookie=opened.headers.get('set-cookie')!.split(';')[0];
  const html=await opened.text();
  assert.match(html,/data-board-player/);
  assert.match(html,/Work delivered/);
  assert.match(opened.headers.get('content-security-policy')!,/script-src 'sha256-/);
  assert.deepEqual(spoken,[]);
  assert.equal((await page(url+'/narration',cue(0,cookie.split('=')[0]+'='+'x'.repeat(43)))).status,403);
  assert.equal((await page(url+'/narration',cue(5,cookie))).status,400);
  for(const n of [0,4,0])assert.equal((await page(url+'/narration',cue(n,cookie+'; unrelated=x'))).status,200);
  assert.equal(spoken.length,2);
  assert.match(spoken[1],/counts as approval/);
  const counts={topic:'ownership',dilution:{holding:30,existing:150,added:50}};
  const publicPage=pages.issue({...counts,scene_script:script},direct);
  assert.ok(!('unlock_code' in publicPage));
  const result=await (await page(publicPage.web_url)).text();
  assert.doesNotMatch(result,/Work delivered/);
  assert.match(result,/15%/);
  assert.match(result,/data-board-player/);
  assert.equal((await page(publicPage.web_url+'/narration',cue(3))).status,200);
  t.mock.method(Date,'now',()=>new Date().getTime()+901000);
  assert.equal((await page(url+'/narration',cue(1,cookie))).status,410);
});
