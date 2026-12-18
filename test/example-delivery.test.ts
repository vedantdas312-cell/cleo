import assert from 'node:assert/strict';
import test from 'node:test';
import { ExampleDelivery } from '../src/review/example-delivery.ts';
import { ExamplePages } from '../src/review/example.ts';

const identity = {agentId:'example-agent',line:'example-line'};
const phone = '+15555550199';
const channel = {channel:'imessage',gateway:identity.line,userId:phone,isDirect:true,messageId:'msg-a'};
const context = {agentId:identity.agentId,phone,channel};
const request = {context,input:{delivery:'web' as const,phone:'+15555550122',destinationId:'wrong',messageId:'forged'}};
const encode = (s:string)=>Buffer.from(s).toString('base64url');
const connection = 'line_'+encode(identity.line);
const conversationId = 'dest_'+encode(connection+'\n'+phone);
const pages = new ExamplePages('https://server.example');
function example(added=25) {
  const page=pages.issue({topic:'ownership',dilution:{holding:20,existing:100,added}}, {channel:'imessage',isDirect:true});
  assert.ok('access' in page);
  return page;
}
function provider(send:()=>Response, valid=true) {
  const calls:Request[]=[];
  const delivery=new ExampleDelivery('test-only',async (url,init)=>{
    const req=new Request(url,init);
    calls.push(req);
    if(req.method==='POST')return send();
    if(req.url.endsWith('/connections?limit=100'))
      return Response.json({connections:[{id:connection,channel:'imessage'}],nextCursor:null});
    if(req.url.endsWith('/connections/'+connection+'/destinations?limit=100'))
      return Response.json({destinations:[{id:conversationId,conversationId,placement:valid?'conversation':'thread'}],nextCursor:null});
    throw Error('Unexpected request');
  });
  return {calls,delivery};
}
const success=()=>Response.json({status:'accepted',operationId:'op',conversationId},{status:201});

test('one verified direct send per turn, with the exact page calculation and no duplicate on retry',async()=>{
  const {calls,delivery}=provider(success);
  const page=example();
  const [a,b]=await Promise.all([delivery.deliver(request,identity,page),delivery.deliver(request,identity,example())]);
  assert.ok('delivery' in a&&'delivery' in b);
  assert.equal(a.delivery,'accepted');
  assert.equal(b.delivery,'accepted');
  assert.match(a.answer,/20% to 16%\..*20 of the 125/);
  assert.ok('delivered' in a&&a.delivered);
  assert.ok(!('delivered' in b));
  assert.doesNotMatch(JSON.stringify([a,b]),/unlock_code|web_url|https:|16\.67|15555550/);
  assert.equal(calls.length,3);
  const post=calls[2];
  assert.equal(post.url,'https://onkeiki.com/api/v1/developer/messaging/messages');
  assert.equal(post.redirect,'error');
  assert.match(post.headers.get('Idempotency-Key')!,/^[a-f0-9]{64}$/);
  assert.deepEqual(await post.json(),{target:{conversationId},format:'plain',text:page.web_url});
  const followup=await delivery.deliver({...request,context:{...context,channel:{...channel,messageId:'msg-b'}}},identity,example(100));
  assert.ok('answer' in followup);
  assert.match(followup.answer,/20% to 10%\..*20 of the 200/);
  assert.equal(calls.length,6);
  assert.notEqual(post.headers.get('Idempotency-Key'),calls[5].headers.get('Idempotency-Key'));
});

test('no send from sparse, unpinned, unanchored or protected examples',async()=>{
  const {delivery,calls}=provider(success);
  const page=example();
  for(const ch of [{channel:'sms',userId:phone},{...channel,messageId:undefined},
    {...channel,gateway:'another-line'},{...channel,isDirect:false},{...channel,userId:'+15555550122'}]){
    assert.equal(await delivery.deliver({...request,context:{...context,channel:ch}},identity,page),page);
  }
  const lesson=pages.issue({topic:'ownership',title:'Private',steps:[{outcome:'A',assumption:'B'}],
    question:'C',next:'D'},{channel:'imessage',isDirect:true});
  assert.equal(await delivery.deliver(request,identity,lesson),lesson);
  assert.ok('unlock_code' in lesson);
  assert.equal(calls.length,0);
  const unverified=provider(success,false);
  assert.equal(await unverified.delivery.deliver(request,identity,page),page);
  assert.equal(unverified.calls.length,2);
  assert.ok(unverified.calls.every(c=>c.method==='GET'));
});

test('a missing write scope restores ordinary reply with the same link and answer',async()=>{
  const {delivery,calls}=provider(()=>new Response(null,{status:403}));
  const page=example();
  assert.equal(await delivery.deliver(request,identity,page),page);
  assert.equal(await delivery.deliver(request,identity,example()),page);
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
  assert.equal(page.delivery,'front');
  assert.match(page.answer,/20% to 16%/);
  assert.ok(!('unlock_code' in page));
});

test('a matching definitive rejection hands the original link back once without a second POST',async()=>{
  for(const status of [201,502]){
    const {calls,delivery}=provider(()=>Response.json({conversationId,status:'rejected',operationId:'op'},{status}));
    const page=example();
    const first=await delivery.deliver(request,identity,page);
    assert.equal(first,page);
    assert.equal(first.delivery,'front');
    assert.match(first.answer,/20% to 16%/);
    assert.equal(await delivery.deliver(request,identity,example()),page);
    assert.equal(calls.filter(c=>c.method==='POST').length,1);
  }
});

test('ambiguous receipts never cause a duplicate, a false delivery or a leaked link',async()=>{
  for(const send of [
    ()=>{throw Error('private data');},
    ()=>new Response(null,{status:503}),
    ()=>Response.json({conversationId:'wrong',status:'accepted',operationId:'op'},{status:201}),
    ()=>Response.json({conversationId,status:'queued',operationId:'op'},{status:202}),
    ()=>Response.json({conversationId:'wrong',status:'rejected',operationId:'op'},{status:201}),
    ()=>Response.json({conversationId,status:'rejected',code:'send_blocked',operationId:'op'},{status:502}),
    ()=>Response.json({conversationId,status:'delivery_unknown',operationId:'op'},{status:202}),
    ()=>Response.json({conversationId,status:'accepted',operationId:'op'},{status:202})
  ]){
    const {calls,delivery}=provider(send);
    for(let i=0;i<2;i++){
      const out=await delivery.deliver(request,identity,example());
      assert.ok('delivery' in out&&['unknown','queued'].includes(out.delivery));
      assert.ok(!('delivered' in out)&&!('web_url' in out));
      assert.match(out.answer,/16%/);
      assert.doesNotMatch(JSON.stringify(out),/private data/);
    }
    assert.equal(calls.filter(c=>c.method==='POST').length,1);
  }
});
