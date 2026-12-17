import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import {Readable} from 'node:stream';
import {AgentMail,authentic,forFounder,ProviderError,wake} from '../src/handoff/mail.ts';
const inbox='app@example.org',from='lawyer@example.com';
test('only deliberate questions in private authenticated email',()=>{
  const msg={message_id:'m',thread_id:'t',inbox_id:inbox,from:'J <'+from+'>',to:[inbox],labels:['received'],authentication_results:{dmarc:'pass'}};
  assert.ok(authentic(msg,from,inbox));
  for(const delta of [{from:'other@example.com'},{cc:[from]},{reply_to:[inbox]},{labels:['spam']},{authentication_results:{dmarc:'fail'}},{headers:{'Auto-Submitted':'auto-replied'}}])
    assert.ok(!authentic({...msg,...delta},from,inbox));
  assert.equal(forFounder('Ask founder: Was that signed?\nPrivate thought'), 'Was that signed?');
  for(const line of ['Was it signed?', 'Ask founder: What password?', 'Private\nAsk founder: Really?','Ask founder: Open https://example.com?'])assert.equal(forFounder(line),undefined);
});
test('private replies explicitly select a single recipient and never blindly retry',async()=>{
  const env={AGENTMAIL_INBOX_ID:inbox,AGENTMAIL_API_KEY:'fake'};
  const mail=new AgentMail(env,async(url,r)=>{
    assert.match(String(url),/messages\/p%2Fm\/reply$/);
    assert.deepEqual(JSON.parse(String(r?.body)),{to:[from],reply_all:false,text:'Yes',track_opens:false});
    return Response.json({message_id:'m',thread_id:'t'});
  });
  const reply={to:from,parent:'p/m',text:'Yes',subject:''};
  assert.equal((await mail.send(reply)).message_id,'m');
  await assert.rejects(mail.send({...reply,cc:inbox}));
  for(const status of [429,400,503])await assert.rejects(new AgentMail(env,async()=>new Response(null,{status})).send(reply),
    e=>e instanceof ProviderError && e.outcome===(status===429?'retry':status===400?'refused':'unknown'));
});
test('signed notifications accelerate the correct thread only',async()=>{
  const raw=Buffer.from(JSON.stringify({event_type:'message.received',message:{inbox_id:inbox,thread_id:'t'}}));
  const secret='whsec_'+Buffer.from('test'.repeat(8)).toString('base64');
  const req=(delta=0,bad=false)=>{
    const stamp=String(Math.floor(Date.now()/1000)-delta);
    const mac=createHmac('sha256','test'.repeat(8)).update('id.'+stamp+'.').update(raw).digest('base64');
    return Object.assign(Readable.from([bad?Buffer.from('malformed'):raw]),{headers:{'svix-id':'id','svix-timestamp':stamp,'svix-signature':'v1,'+mac}}) as unknown as IncomingMessage;
  };
  assert.equal(await wake(req(),secret,inbox),'t');
  await assert.rejects(wake(req(),'whsec_',inbox));
  await assert.rejects(wake(req(500),secret,inbox));
  await assert.rejects(wake(req(0,true),secret,inbox));
});
