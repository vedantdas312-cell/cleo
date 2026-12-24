import test from 'node:test';
import assert from 'node:assert/strict';
import {History,digest} from '../src/handoff/history.ts';
import {setup} from './handoff-fixture.ts';

test('paged messaging history uses both pinned identifiers, excludes prior text and fails closed on gaps',async()=>{
  const line='+12025550123',sender='+12025550124';
  const id='line_'+Buffer.from(line).toString('base64url');
  const dest='dest_'+Buffer.from(id+'\n'+sender).toString('base64url');
  let wrong=false,missing=false,tied=false;
  const h=new History('test',line,async owner=>owner==='verified'?sender:undefined,async url=>{
    const {pathname,searchParams}=new URL(String(url));
    if(pathname.endsWith('/connections'))return Response.json({connections:[{id,channel:'imessage'}],nextCursor:null});
    if(pathname.endsWith('/'+id+'/destinations'))return Response.json({destinations:[{id:dest,conversationId:wrong?'foreign':dest,placement:'conversation',label:sender}],nextCursor:null});
    assert.ok(pathname.endsWith('/'+dest+'/messages'));
    return Response.json(searchParams.has('cursor')?
      {messages:[{id:'first',direction:'inbound',text:'Question',createdAt:'2026-01-01T10:00:00Z'}],nextCursor:null}:
      {messages:[{id:'last',direction:'outbound',text:missing?'':'Answer',createdAt:tied?'2026-01-01T11:00:00+01:00':'2026-01-01T10:01:00Z'}],nextCursor:'more'});
  });
  const read=()=>h.snapshot('verified',digest('first'));
  assert.match(await read(),/Question.*Answer/s);
  await assert.rejects(h.snapshot('other',digest('first')));
  await assert.rejects(h.snapshot('verified',digest('unknown')));
  tied=true;await assert.rejects(read());tied=false;
  missing=true;await assert.rejects(read());
  missing=false;wrong=true;await assert.rejects(read());
});

test('reject ambiguous matter, asserted calls and stop overrides', {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const {review,owner,m,db,close}=await setup();t.after(close);
  await db.pool.query("UPDATE cr_matters SET call_once=true WHERE id=$1",[m.id]);
  await db.pool.query((await import('../src/review/ledger.ts')).schema);
  assert.equal((await db.owned(owner,m.id)).call_once,false);
  const channel={channel:'imessage',isDirect:true,messageId:'last'};
  const prefs=(enabled:boolean,call_once=false)=>review.tool(owner,'review_updates',{matter_id:m.id,enabled,call_once},{channel});
  const message={direction:'inbound' as const,id:'last',createdAt:new Date().toISOString(),text:'yes'};
  review.history!.latest=async()=>message;
  await assert.rejects(prefs(true,true));
  message.text='yes, call me once about review '+m.id.slice(0,8)+' v1';
  review.call=false;await assert.rejects(prefs(true,true));
  review.call=true;channel.messageId='other';await assert.rejects(prefs(true,true));
  channel.messageId='last';await prefs(true,true);
  assert.equal((await db.owned(owner,m.id)).call_once,true);
  await prefs(false);
  message.text='resume updates';message.createdAt=new Date(Date.now()-60000).toISOString();
  await assert.rejects(prefs(true));
  assert.equal((await db.create(owner,m.objective,'unique',true)).updates,false);
  await db.create(owner,'Other review','other',true);
  await assert.rejects(review.tool(owner,'show_review_card',{matter_id:m.id,topic:'lawyer',expected_revision:1},{channel}),/isolate/);
});

test('the signed triggering message starts the transcript even if later texts arrive before the tool', {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const {review,db,owner,close}=await setup();t.after(close);
  const channel={channel:'imessage',isDirect:true,messageId:'request'};
  const input={request_id:'second',objective:'Check request',messageId:'forged'};
  const opened=await review.tool(owner,'open_review',input,{channel}) as {matter_id:string};
  const {history_start}=await db.owned(owner,opened.matter_id);
  assert.equal(history_start,digest('request'));
  const history=review.history!;
  const rows=['previous','request','later'].map((id,i)=>({id,text:id,direction:'inbound' as const,createdAt:new Date(1000*i).toISOString()}));
  history.messages=async()=>rows;
  assert.match(await history.snapshot(owner,history_start!),/^((?!previous).)*request.*later/s);
  rows[2].createdAt=rows[1].createdAt;
  await assert.rejects(history.snapshot(owner,history_start!));
  rows.splice(1,1);
  await assert.rejects(history.snapshot(owner,history_start!));
});

test('verified inbound recovery skips only authenticated worker notices and keeps the notice turn rejectable',async()=>{
  const now=Date.now();
  const time=(seconds:number)=>new Date(now-seconds*1000).toISOString();
  const original={id:'original',direction:'inbound' as const,text:'Original request',createdAt:time(20)};
  const notice={id:'notice',direction:'inbound' as const,text:'verified worker notice',createdAt:time(15)};
  const latest={id:'latest',direction:'inbound' as const,text:'additional facts',createdAt:time(5)};
  const history=new History('synthetic','line',async()=>'+15555550199');
  history.messages=async()=>[original,notice,latest];
  const matches=(owner:string,anchor:string|string[],text:string|null)=>owner==='owner'&&[anchor].flat().includes('original')&&text===notice.text;
  const verified=await history.verifiedForTool('owner','latest','Original request\nadditional facts',original,matches);
  assert.equal(verified.latest.id,'latest');
  history.messages=async()=>[original,notice];
  assert.equal((await history.verifiedForTool('owner','original',original.text,undefined,matches)).latest.id,'original');
  await assert.rejects(history.verifiedForTool('owner','original',original.text));
  const submittedNotice=await history.verifiedForTool('owner','notice',notice.text,original,matches);
  assert.equal(submittedNotice.latest.id,'notice');
  history.messages=async()=>[original,notice,latest];
  assert.equal((await history.verifiedForTool('owner','latest',latest.text,original,matches)).latest.id,'latest');
});
