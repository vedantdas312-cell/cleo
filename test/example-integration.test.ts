import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from '../src/local-store.ts';
import { Workflow } from '../src/workflow.ts';
import { createApp } from '../src/server.ts';
// @ts-expect-error The Worker is an untyped JavaScript module.
import { serve } from '../pages/worker.mjs';
// @ts-expect-error Deployment configuration is an untyped JavaScript module.
import { target } from '../scripts/deploy-maritime.mjs';

test('signed contextual example opens through Pages and survives replay',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'example-'));
  const identity={agentId:'test-agent',line:'test-line',secret:'synthetic-identity-secret-long-enough-for-tests'};
  const store=new LocalStore(join(dir,'store.sqlite'));
  const workflow=new Workflow(store,{webhookKey:'synthetic-webhook-key-for-tests',downloadSecret:'synthetic-download-secret-for-tests-long',
    publicUrl:target.origin,attachmentOrigins:['https://media.example'],keikiIdentity:identity});
  const server=createApp(workflow,undefined,undefined,identity.secret);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  try {
    const phone='+15555550100';
    const input={topic:'ownership',title:'Dilution',steps:[{outcome:'New shares dilute existing holders.',assumption:'No new shares to the holder.'}],
      question:'Were new shares allocated to you?',next:'Check the issue terms.',dilution:{holding:100,existing:1000,added:250}};
    const context={phone,agentId:identity.agentId,channel:{channel:'sms',gateway:identity.line,isDirect:true,userId:phone}};
    const body=JSON.stringify({input,context}), timestamp=String(Date.now());
    const headers={'content-type':'application/json','x-keiki-timestamp':timestamp,
      'x-keiki-signature':'sha256='+createHmac('sha256',identity.secret).update(timestamp+'.'+body).digest('hex')};
    assert.equal((await fetch(base+'/tools/show_context_example',{method:'POST',body})).status,401);
    for(const patch of [{channel:{...context.channel,isDirect:false}},
      {channel:{...context.channel,channelId:'group-id'}},{preflight:true}]){
      const denied=JSON.stringify({input,context:{...context,...patch}});
      const signed={...headers,'x-keiki-signature':'sha256='+createHmac('sha256',identity.secret).update(timestamp+'.'+denied).digest('hex')};
      assert.notEqual((await fetch(base+'/tools/show_context_example',{method:'POST',body:denied,headers:signed})).status,200);
    }
    const response=await fetch(base+'/tools/show_context_example',{method:'POST',body,headers});
    assert.equal(response.status,200);
    const {web_url,unlock_code}=await response.json();
    const load=async(url:string,init:RequestInit)=>fetch(base+new URL(url).pathname,init);
    const initial=await serve(new Request(web_url),{},load);
    assert.match(await initial.text(),/Open your walkthrough/);
    const open=()=>serve(new Request(web_url,{method:'POST',headers:{Origin:'https://pages.teyalaw.com',
      'Content-Type':'application/x-www-form-urlencoded'},body:'pin='+unlock_code}),{},load);
    const wrong=()=>serve(new Request(web_url,{method:'POST',headers:{Origin:'https://pages.teyalaw.com',
      'Content-Type':'application/x-www-form-urlencoded'},body:'pin=00000000'}),{},load);
    const unlocked=await open();
    assert.equal(unlocked.status,200);
    const cookie=unlocked.headers.get('set-cookie')!.split(';')[0];
    assert.match(cookie,/^__Host-teya-[0-9a-f]{20}=/);
    const html=await unlocked.text();
    assert.match(html,/8%/);assert.match(html,/10%/);assert.match(html,/Issue shares/);
    assert.match(html,/Illustrative example/);
    for(let i=0;i<5;i++)assert.equal((await open()).status,403);
    const reload=await serve(new Request(web_url,{headers:{Cookie:cookie}}),{},load);
    assert.equal(reload.status,200);assert.match(await reload.text(),/8%/);
    const secondBody=JSON.stringify({input,context:{...context,phone,userId:phone},});
    const secondTime=String(Date.now()+1);
    const second=await fetch(base+'/tools/show_context_example',{method:'POST',body:secondBody,headers:{...headers,
      'x-keiki-timestamp':secondTime,'x-keiki-signature':'sha256='+createHmac('sha256',identity.secret).update(secondTime+'.'+secondBody).digest('hex')}});
    assert.equal(second.status,200);
    const secondUrl=(await second.json()).web_url;
    for(let i=0;i<5;i++){
      const attempt=await serve(new Request(secondUrl,{method:'POST',headers:{Origin:'https://pages.teyalaw.com',
        'Content-Type':'application/x-www-form-urlencoded'},body:'pin=00000000'}),{},load);
      assert.equal(attempt.status,403);
    }
    const locked=await serve(new Request(secondUrl),{},load);
    assert.equal(locked.status,410);
    assert.match(await locked.text(),/Example unavailable/);
  } finally {server.close();rmSync(dir,{recursive:true,force:true});}
});
