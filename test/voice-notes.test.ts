import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceNotes } from '../src/voice-notes.ts';
import { Workflow, type Config } from '../src/workflow.ts';
import { LocalStore } from '../src/local-store.ts';
import { createApp } from '../src/server.ts';
import { once } from 'node:events';

const audio={bytes:Buffer.from('RIFF-test-audio'),transcript:'Hello.',seconds:1};
test('audio generation is durable, owner-isolated, bounded and does not regenerate failed or changed requests',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cleo-notes-')),path=join(dir,'context.sqlite');let calls=0;
  const generate=async()=>{calls++;return audio;};let notes=new VoiceNotes(path,'test',generate);
  try {
    const first=await notes.create('alice',{request_id:'a',text:'Hello.'});assert.equal(first.status,'generated');
    notes.close();notes=new VoiceNotes(path,'test',generate);
    assert.deepEqual(await notes.create('alice',{request_id:'a',text:'Hello.'}),first);assert.equal(calls,1);
    await assert.rejects(notes.create('alice',{request_id:'a',text:'Changed.'}),/different speech/);
    await assert.rejects(notes.create('alice',{request_id:'long',text:'x'.repeat(1801)}));
    assert.throws(()=>notes.get('bob','a'),/not found/);
    await notes.create('bob',{request_id:'a',text:'Hello.'});assert.equal(calls,2);
    notes.generate=async()=>{calls++;throw Error('private provider body');};
    assert.equal((await notes.create('alice',{request_id:'failed',text:'Hello.'})).status,'failed');
    await notes.create('alice',{request_id:'failed',text:'Hello.'});assert.equal(calls,3);
    notes.db.prepare('UPDATE voice_notes SET created=0 WHERE id=?').run('a');
    assert.throws(()=>notes.get('alice','a'),/expired/);notes.purge();
    assert.equal(notes.db.prepare("SELECT count(*) AS n FROM voice_notes WHERE id='a'").get()!.n,0);
  } finally {notes.close();rmSync(dir,{recursive:true,force:true});}
});

test('concurrent retries generate once and signed audio is purpose-bound with webhook authentication',async()=>{
  let done!:(value:typeof audio)=>void,calls=0;
  const notes=new VoiceNotes(':memory:','test',()=>{calls++;return new Promise(resolve=>done=resolve);});
  const dir=mkdtempSync(join(tmpdir(),'cleo-note-http-'));
  const store=new LocalStore(join(dir,'store.sqlite'));
  const config:Config={webhookKey:'test-webhook-key-1234567890',downloadSecret:'test-secret-1234567890123456789012345',publicUrl:'https://cleo.example',allowedSenders:['tester'],attachmentOrigins:['https://media.example']};
  const workflow=new Workflow(store,config,fetch,undefined,undefined,undefined,notes);
  const body={input:{request_id:'reply-1',text:'Hello.'},context:{phone:'tester',channel:'imessage'}};
  const app=createApp(workflow);app.listen(0,'127.0.0.1');await once(app,'listening');
  const address=app.address() as {port:number},origin='http://127.0.0.1:'+address.port;
  try {
    const pending=workflow.voiceNote(body);
    assert.equal((await workflow.voiceNote(body)).status,'generating');assert.equal(calls,1);
    done(audio);const result=await pending;assert.equal(result.status,'generated');assert.ok('download_url' in result);
    const url=new URL(result.download_url!);assert.deepEqual(workflow.voiceDownload(url),audio.bytes);
    for(const change of ['owner','expires','signature']){
      const bad=new URL(url);bad.searchParams.set(change,change==='expires'?'1':'invalid');assert.throws(()=>workflow.voiceDownload(bad));
    }
    const cross=new URL(url);const owner=url.searchParams.get('owner')!,expires=Number(url.searchParams.get('expires'));
    cross.searchParams.set('signature',workflow.sign('reply-1',owner,expires));assert.throws(()=>workflow.voiceDownload(cross));
    const downloaded=await fetch(origin+url.pathname+url.search);assert.equal(downloaded.headers.get('content-type'),'audio/wav');assert.equal(downloaded.headers.get('cache-control'),'no-store');
    assert.match(downloaded.headers.get('content-disposition')!,/^inline/);
    assert.ok('playback_url' in result);
    const playerUrl=new URL(result.playback_url!);
    const player=await fetch(origin+playerUrl.pathname+playerUrl.search);
    assert.match(player.headers.get('content-type')!,/^text\/html/);
    assert.equal(player.headers.get('referrer-policy'),'no-referrer');
    assert.match(player.headers.get('content-security-policy')!,/default-src 'none'/);
    const html=await player.text();assert.match(html,/<audio controls/);assert.ok(!html.includes('Hello.'));
    const part=await fetch(origin+url.pathname+url.search,{headers:{Range:'bytes=0-3'}});
    assert.equal(part.status,206);assert.equal(await part.text(),'RIFF');assert.equal(part.headers.get('content-range'),`bytes 0-3/${audio.bytes.length}`);
    const suffix=await fetch(origin+url.pathname+url.search,{headers:{Range:'bytes=-5'}});
    assert.equal(suffix.status,206);assert.equal(await suffix.text(),'audio');
    assert.equal((await fetch(origin+url.pathname+url.search,{headers:{Range:'bytes=999-1000'}})).status,416);
    const head=await fetch(origin+url.pathname+url.search,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
    playerUrl.searchParams.set('signature','bad');assert.equal((await fetch(origin+playerUrl.pathname+playerUrl.search)).status,422);
    assert.equal((await fetch(origin+'/tools/create_voice_note',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).status,401);
    const denied=await fetch(origin+'/tools/create_voice_note',{method:'POST',headers:{'content-type':'application/json','x-orchid-api-key':config.webhookKey},body:JSON.stringify({...body,context:{phone:'other',channel:'imessage'}})});assert.equal(denied.status,422);
    assert.equal(calls,1);
  } finally {app.closeAllConnections();await new Promise<void>(resolve=>app.close(()=>resolve()));notes.close();store.db.close();rmSync(dir,{recursive:true,force:true});}
});
