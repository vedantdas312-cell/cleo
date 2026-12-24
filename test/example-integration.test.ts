import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { mkdtempSync,readdirSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from '../src/local-store.ts';
import { Workflow } from '../src/workflow.ts';
import { createApp } from '../src/server.ts';
import { ExampleDelivery } from '../src/review/example-delivery.ts';
// @ts-expect-error The Worker is an untyped JavaScript module.
import { serve } from '../pages/worker.mjs';
// @ts-expect-error Deployment configuration is an untyped JavaScript module.
import { target } from '../scripts/deploy-maritime.mjs';

test('signed contextual example opens through Pages and survives replay',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'example-'));
  const original=process.env.TMPDIR;
  t.after(()=>{
    if(original===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=original;
  });
  process.env.TMPDIR=dir;
  const identity={agentId:'test-agent',line:'test-line',secret:'synthetic-identity-secret-long-enough-for-tests'};
  const store=new LocalStore(join(dir,'store.sqlite'));
  const workflow=new Workflow(store,{webhookKey:'synthetic-webhook-key-for-tests',downloadSecret:'synthetic-download-secret-for-tests-long',
    publicUrl:target.origin,attachmentOrigins:['https://media.example'],keikiIdentity:identity});
  const outbound:Request[]=[];
  const delivery=new ExampleDelivery('synthetic',async (url,init)=>{
    const req=new Request(url,init);
    outbound.push(req);
    const line='line_'+Buffer.from(identity.line).toString('base64url');
    const id='dest_'+Buffer.from(line+'\n+15555550100').toString('base64url');
    if(req.method==='POST')return Response.json({status:'accepted',conversationId:id,operationId:'op'},{status:201});
    if(req.url.endsWith('/connections?limit=100'))return Response.json({connections:[{id:line,channel:'imessage'}],nextCursor:null});
    return Response.json({destinations:[{id,conversationId:id,placement:'conversation'}],nextCursor:null});
  });
  const server=createApp(workflow,undefined,undefined,identity.secret,undefined,undefined,delivery);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  try {
    const phone='+15555550100';
    const input={example_version:'hypothetical-v1',topic:'ownership',title:'Dilution',steps:[{outcome:'New shares dilute existing holders.',assumption:'No new shares to the holder.'}],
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
    let tick=Date.now();
    const signedPost=async(ctx:any,extra:any={},path='show_context_example',time=++tick,marker=true)=>{
      const payload=JSON.stringify({input:{...input,...extra,...(!marker?{example_version:undefined}:{})},context:ctx});
      const signature='sha256='+createHmac('sha256',identity.secret).update(String(time)+'.'+payload).digest('hex');
      return fetch(base+'/tools/'+path,{method:'POST',body:payload,headers:{'content-type':'application/json',
        'x-keiki-timestamp':String(time),'x-keiki-signature':signature}});
    };
    for(const delivery of ['web','vault']){
      const r=await signedPost({...context,channel:{channel:'sms',userId:phone}},{delivery});
      assert.equal(r.status,200);const out=await r.json();assert.ok(out.web_url);assert.equal(out.presentation,undefined);
    }
    assert.equal((await signedPost({...context,channel:{...context.channel,chatId:'direct-chat-123',
      inboundText:'A message mentioning imsg:chat:example'}})).status,200);
    const apple='example@example.com';
    assert.equal((await signedPost({...context,phone:apple,channel:{channel:'imessage',provider:'photon',
      teamId:identity.line,isDirect:true,userId:apple}})).status,200);
    for(const channel of [
      {channel:'sms',userId:phone,provider:'photon'},
      {...context.channel,gateway:'wrong-line'}, {...context.channel,provider:'unknown'},
      {...context.channel,userId:'+15555550101'}, {...context.channel,isDirect:false},
      {...context.channel,channelId:'group'}, {...context.channel,gateway:'imsg:chat:123'},
      {channel:'sms',userId:phone,channelId:'imsg:chat:123'}
    ])assert.notEqual((await signedPost({...context,channel})).status,200);
    for(const flags of [{internal:true},{preflight:true},{conversationId:'imsg:chat:123'}])
      assert.notEqual((await signedPost({...context,...flags})).status,200);
    assert.notEqual((await signedPost(context,{},'show_context_example',Date.now()-400000)).status,200);
    assert.notEqual((await signedPost(context,{},'read_contract')).status,200);
    assert.notEqual((await signedPost(context,{},'show_context_example',++tick,false)).status,200);
    assert.equal(await store.getSender(workflow.ownerForSender(phone),identity.agentId,identity.line),undefined);
    const schema=JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../config/cleo-skill-tools.json',import.meta.url),'utf8'))
      .tools.find((t:any)=>t.name==='show_context_example');
    assert.deepEqual(schema.input_schema.properties.delivery.enum,['web','vault']);
    assert.deepEqual(schema.input_schema.properties.example_version.enum,['hypothetical-v1']);
    assert.ok(schema.input_schema.required.includes('example_version'));
    assert.match(schema.description,/web link/);
    const legacyPost=(ctx:any,key='synthetic-webhook-key-for-tests',extra:Record<string,string>={})=>
      fetch(base+'/tools/show_context_example',{method:'POST',body:JSON.stringify({input,context:ctx}),
        headers:{'content-type':'application/json','x-orchid-api-key':key,...extra}});
    assert.equal((await legacyPost(context)).status,200,'pinned legacy direct envelope');
    assert.equal((await legacyPost({...context,channel:{channel:'imessage',provider:'photon',
      teamId:identity.line,isDirect:true,userId:phone}})).status,200,'legacy photon line');
    assert.equal((await legacyPost(context,'wrong-key')).status,401);
    assert.equal((await legacyPost(context,undefined,{'x-keiki-signature':'bad'})).status,401);
    assert.equal((await legacyPost(context,undefined,{'x-keiki-timestamp':'123'})).status,401);
    assert.equal((await legacyPost({...context,channel:{channel:'sms',userId:phone}})).status,200,'legacy sparse example');
    for(const channel of [{channel:'sms',userId:phone,provider:'photon'},{channel:'sms',userId:phone,isDirect:false},{...context.channel,isDirect:false},
      {...context.channel,channelId:'group'},{...context.channel,chatId:'imsg:chat:123'},
      {...context.channel,gateway:'wrong-line'},{...context.channel,userId:'+15555550101'},
      {...context.channel,provider:'unknown'}])
      assert.equal((await legacyPost({...context,channel})).status,401);
    assert.equal((await legacyPost({...context,preflight:true})).status,401);
    assert.equal((await legacyPost({...context,internal:true})).status,401);
    const instant = await signedPost(context,{title:'DO NOT FORWARD',question:'PRIVATE QUESTION',delivery:'web'});
    assert.equal(instant.status,200);
    const example = await instant.json();
    assert.equal(example.access,'instant');
    assert.match(example.web_url,/^https:\/\/pages\.teyalaw\.com\/examples\/[\w-]{43}$/);
    assert.ok(!('unlock_code' in example));
    const page = await serve(new Request(example.web_url),{},(url:string,init:RequestInit)=>fetch(base+new URL(url).pathname,init));
    assert.equal(page.status,200);
    const markup = await page.text();
    assert.match(markup,/10%/);assert.match(markup,/8%/);
    assert.doesNotMatch(markup,/DO NOT FORWARD|PRIVATE QUESTION|Open your walkthrough/);
    assert.equal(example.delivery,'front');
    assert.equal(outbound.length,0);
    const turn={...context,traceId:'verified-turn'};
    const numeric={title:undefined,question:undefined,steps:undefined,next:undefined,
      dilution:{holding:20,existing:100,added:25}};
    const receiptOnly=await (await signedPost(turn,numeric)).json();
    assert.equal(receiptOnly.delivery,'accepted');
    assert.equal(receiptOnly.web_url,undefined);
    assert.match(receiptOnly.answer,/20% to 16%/);
    assert.equal(outbound.length,3);
    const {text:link}=await outbound[2].json();
    assert.match(link,/^https:\/\/pages\.teyalaw\.com\/examples\/[\w-]{43}$/);
    const publicPage=await serve(new Request(link),{},(url:string,init:RequestInit)=>fetch(base+new URL(url).pathname,init));
    assert.equal(publicPage.status,200);
    assert.match(await publicPage.text(),/16%/);
    assert.equal((await signedPost({...turn,channel:{...turn.channel,isDirect:false}},numeric)).status,401);
    const unavailable=await signedPost(turn,{...numeric,dilution:{holding:120,existing:100,added:25}});
    assert.equal(unavailable.status,422);
    assert.deepEqual(await unavailable.json(),{error:'Example unavailable. Answer in the selected reply format.'});
    assert.equal(outbound.length,3);
    const response=await fetch(base+'/tools/show_context_example',{method:'POST',body,headers});
    assert.equal(response.status,200);
    assert.equal((await fetch(base+'/tools/show_context_example',{method:'POST',body,headers})).status,409,'signed replay');
    assert.equal((await response.json()).access,'instant');
    // Free-form lessons remain private and must still pass the original PIN tests.
    const protectedInput = {topic:'timing',dilution:undefined};
    const receipt=await (await signedPost(context,protectedInput)).json();
    assert.match(receipt.web_url,/^https:\/\/pages\.teyalaw\.com\/walk\/[A-Za-z0-9_-]{43}$/);
    assert.match(receipt.unlock_code,/^\d{8}$/);
    assert.equal(receipt.presentation,undefined);
    const {web_url,unlock_code}=receipt;
    const routing=readdirSync(dir).filter(name=>name.startsWith('teya-routing-'));
    assert.equal(routing.length,1);
    const log=readFileSync(join(dir,routing[0],'recent.json'),'utf8');
    const events=JSON.parse(log);
    assert.deepEqual(events.slice(-8).map((e:{stage:string})=>e.stage),[
      'example_submitted','example_accepted','example_submitted','example_invalid_or_unavailable',
      'example_submitted','example_front','example_submitted','example_protected'
    ]);
    for(let i=0;i<events.length;i+=2){
      assert.equal(typeof events[i].attempt,'number');
      assert.equal(events[i].attempt,events[i+1].attempt);
    }
    for(const secret of [phone,'PRIVATE QUESTION',link,web_url,unlock_code,'verified-turn'])
      assert.equal(log.includes(secret),false);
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
    assert.match(html,/New shares dilute existing holders/);
    assert.match(html,/Illustrative example/);
    for(let i=0;i<5;i++)assert.equal((await open()).status,403);
    const reload=await serve(new Request(web_url,{headers:{Cookie:cookie}}),{},load);
    assert.equal(reload.status,200);assert.match(await reload.text(),/New shares dilute existing holders/);
    const secondBody=JSON.stringify({input:{...input,...protectedInput},context:{...context,phone,userId:phone},});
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
