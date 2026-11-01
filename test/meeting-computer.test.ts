import test from 'node:test';
import assert from 'node:assert/strict';
import {MaritimeMeetingPresenter} from '../src/meeting-computer.ts';
const binding={owner:'owner-a',sourceId:'source-a',sessionId:'session-a'};
test('Maritime presentation uses an owner-pinned computer and verified image files, never a viewer link or private context',async()=>{
 const calls:any[]=[];let valid=true;
 const request:typeof fetch=async(url,init)=>{
  const path=new URL(String(url)).pathname;calls.push({url:String(url),method:init?.method,body:init?.body});
  assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fixture-key');
  if(path.endsWith('/computers'))return Response.json({id:'computer-a'});
  if(init?.method==='PUT')return new Response(null,{status:204});
  if(path.endsWith('/exec')) {
   const body=JSON.parse(String(init?.body));
   if(body.command.includes('"action":"blank"'))return Response.json({exitCode:0,stdout:'{"blanked":true}'});
   return Response.json({exitCode:null,stdout:JSON.stringify({ready:true,path:'/data/cleo-frame-session-a.jpg',mimeType:'image/jpeg'})});
  }
  if(path.endsWith('/sessions/close'))return Response.json({closed:true});
  return new Response(new Uint8Array([255,216,255,217]));
 };
 const presenter=new MaritimeMeetingPresenter('fixture-key',request);
 await presenter.prepare(binding,'verified-google-doc',['public clause'],()=>valid);
 const frame=await presenter.frame(binding,()=>valid);assert.equal(frame?.mimeType,'image/jpeg');
 const create=JSON.parse(calls[0].body);assert.match(create.externalUserId,/^cleo-presenter-[a-f0-9]{32}$/);assert.equal(create.os,'linux');
 assert.doesNotMatch(JSON.stringify(calls),/PRIVATE_SENTINEL|viewer|oauth|refresh_token/);
 valid=false;assert.equal(await presenter.frame(binding,()=>valid),undefined);await presenter.close(binding);
 assert.ok(calls.some(c=>c.url.endsWith('/sessions/close')));
});
test('unexpected browser response or non-image bytes cannot be exposed as a Google document',async()=>{
 for(const bad of ['response','image']) {
  const presenter=new MaritimeMeetingPresenter('key',async(url,init)=>{
   const path=new URL(String(url)).pathname;
   if(path.endsWith('/computers'))return Response.json({id:'computer'});
   if(init?.method==='PUT')return new Response(null,{status:204});
   if(path.endsWith('/exec'))return Response.json({exitCode:0,stdout:JSON.stringify({ready:bad!=='response',path:'/data/cleo-frame-session-a.jpg',mimeType:'image/jpeg'})});
   return new Response('<html>login</html>');
  });
  await assert.rejects(presenter.prepare(binding,'verified-google-doc',[],()=>true));
  assert.equal(await presenter.frame(binding,()=>true),undefined);
 }
});
