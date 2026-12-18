import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import type { RealtimeSession } from '@openai/agents/realtime';
import { realtimeModel, realtimeOutput } from '../src/speech/profile.ts';
import { noteKey, record } from '../src/speech/realtime.ts';
import { encodeNote, VoiceNotes } from '../src/speech/voice.ts';
import { Workflow } from '../src/workflow.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from '../src/local-store.ts';
import { createApp } from '../src/server.ts';

test('voice notes never fall back to the desktop or general API key', () => {
  const other = { OPENAI_API_KEY: 'other', CLEO_VOICE_ENV: '.local/voice.env' };
  assert.equal(noteKey(other), undefined);
  assert.equal(noteKey({ ...other, CLEO_REALTIME_API_KEY: '  ' }), undefined);
  assert.equal(noteKey({ ...other, CLEO_REALTIME_API_KEY: 'voice-only' }), 'voice-only');
});

const spoken = 'Hi there. I can explain this clause.';
const pcm = Buffer.alloc(48000);
for (let i=0; i<24000; i++) pcm.writeInt16LE(Math.round(4000 * Math.sin(i * 0.1)), i * 2);

class MockSession extends EventEmitter {
  transport = new EventEmitter();
  script: string[] = [];
  closed = false;
  transcript = spoken;
  status = 'completed';
  async connect({apiKey}: {apiKey: string}) {
    assert.equal(apiKey, 'synthetic-only');
    this.transport.emit('*', {type:'session.updated'});
    this.transport.emit('*', {type:'session.updated'});
    this.emit('audio', {data:pcm, responseId:'response'});
    this.transport.emit('*', {type:'response.output_audio_transcript.done', transcript:this.transcript, response_id:'response'});
    this.transport.emit('*', {type:'response.done', response:{id:'response', status:this.status}});
  }
  sendMessage(s: string) { this.script.push(s); }
  close() { this.closed = true; }
}
const render = (s: MockSession) => record(spoken, 'synthetic-only', () => s as unknown as RealtimeSession);

test('one isolated recording uses the companion profile, sends only the script, and checks its transcript', async () => {
  assert.equal(realtimeModel, 'gpt-realtime-2.1');
  assert.deepEqual(realtimeOutput(), {voice:'marin', format:{type:'audio/pcm',rate:24000}});
  const s = new MockSession();
  assert.deepEqual(await render(s), pcm);
  assert.deepEqual(s.script, [JSON.stringify(spoken)]);
  assert.ok(s.closed);
  for (const change of [{ transcript:'Different terms' }, { transcript:'' }, {status:'incomplete'}]) {
    const bad = new MockSession();
    Object.assign(bad, change);
    await assert.rejects(render(bad), /unavailable/);
    assert.ok(bad.closed);
  }
});

test('rejects unsafe scripts, concurrent duplicates, silence and expired clips without a cooldown', async t => {
  let n = 0;
  const notes = new VoiceNotes(async () => { n++; return encodeNote(pcm); });
  assert.equal(VoiceNotes.withKey(''), undefined);
  for (const s of ['hi', 'a@b.com', 'one\ntwo', 'http://example.org', 'word '.repeat(66)]) {
    await assert.rejects(notes.render(s,'a','https://example.org'));
  }
  assert.equal(n,0);
  assert.throws(() => encodeNote(Buffer.alloc(48000)), /silent/);
  const first = notes.render(spoken, 'a', 'https://example.org');
  await assert.rejects(notes.render(spoken,'a','https://example.org'), /busy/);
  const clip = await first;
  const path = new URL(clip.download_url).pathname;
  assert.ok(notes.get(path));
  const next = await notes.render(spoken,'a','https://example.org');
  assert.notEqual(next.download_url,clip.download_url);
  assert.equal(n,2);
  const now = Date.now();
  t.mock.method(Date,'now',()=>now + 181000);
  assert.equal(notes.get(path), undefined);
});

test('failed generation allows an immediate retry', async () => {
  let attempts = 0;
  const notes = new VoiceNotes(async () => {
    if (++attempts === 1) throw new Error('interrupted');
    return encodeNote(pcm);
  });
  await assert.rejects(notes.render(spoken,'a','https://example.org'), /interrupted/);
  assert.equal((await notes.render(spoken,'a','https://example.org')).voice,true);
});

test('direct iMessage, internal download and real audio encode and decode without a provider call', async t => {
  const identity = {agentId:'test',line:'line'};
  const dir = mkdtempSync(join(tmpdir(), 'teya-note-'));
  const store = new LocalStore(join(dir, 'test.sqlite'));
  const workflow = new Workflow(store,{webhookKey:'w'.repeat(32),downloadSecret:'d'.repeat(32),
    publicUrl:'https://example.org',attachmentOrigins:['https://example.org'],keikiIdentity:identity});
  const scripts: string[] = [];
  const voice = new VoiceNotes(async text => {
    scripts.push(text);
    return encodeNote(await render(new MockSession()));
  });
  const server = createApp(workflow,undefined,undefined,'s'.repeat(32),voice);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { server.close(); store.db.close(); rmSync(dir, {recursive:true, force:true}); });
  const base = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  const phone = '+15555550199';
  const channel = {channel:'imessage',isDirect:true,userId:phone,provider:'photon',teamId:identity.line};
  const post = (context = {}, key = 'w'.repeat(32)) => fetch(base+'/tools/render_voice_note', {
    method:'POST', headers:{'content-type':'application/json','x-orchid-api-key':key},
    body:JSON.stringify({input:{spoken},context:{agentId:identity.agentId,phone,channel,...context}}),
  });
  const worker = {channel:'sms',gateway:identity.line,userId:phone,isDirect:true,messageId:'inbound'};
  assert.equal((await post({}, 'invalid')).status,401);
  assert.equal((await post({channel:worker}, 'invalid')).status,401);
  for (const patch of [
    {channel:worker,preflight:true}, {channel:worker,internal:true}, {channel:worker,agentId:'wrong'},
    ...[{gateway:'wrong'}, {gateway:undefined}, {teamId:'wrong'}, {provider:'unknown'}, {isDirect:false},
      {userId:'+15555550101'}, {channel:'synthetic'}].map(fields => ({channel:{...worker,...fields}})),
  ]) assert.ok([403,422].includes((await post(patch)).status));
  for (const patch of [{preflight:true},{internal:true},{agentId:'other'},{channel:{...channel,isDirect:false}},
    {channel:{...channel,channel:'sms'}},{channel:{...channel,teamId:'other'}}]) {
    assert.ok((await post(patch)).status >= 400);
  }
  assert.equal(scripts.length,0);
  const other = '+15555550198';
  assert.equal((await post({phone:other,channel:{...channel,userId:other}})).status,200);
  const reply = await post({channel:worker});
  assert.equal(reply.status,200);
  const clip = await reply.json();
  assert.equal(clip.voice,true);
  assert.match(clip.instruction,/voice=true in the same direct or group iMessage/);
  assert.match(clip.instruction,/worker downloads privately/);
  assert.match(clip.instruction,/Only the front calls send_file once/);
  assert.match(clip.instruction,/saved sandbox path privately/);
  assert.deepEqual(scripts,[spoken,spoken]);
  const path = new URL(clip.download_url).pathname;
  assert.match(path,/^\/speech\/[\w-]{32}\.m4a$/);
  assert.equal((await fetch(base+path+'x')).status,404);
  const result = await fetch(base+path);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(result.headers.get('content-type'),'audio/mp4');
  const decoded = execFileSync('ffmpeg',['-v','error','-xerror','-i','pipe:0','-f','s16le','pipe:1'],
    { input:Buffer.from(await result.arrayBuffer()) });
  assert.ok(decoded.length >= pcm.length && decoded.some(b=>b!==0));
  assert.equal((await post()).status,200);
  assert.equal(scripts.length,3);
});

test('group and resumed voice requests cannot register senders or use private tools', async t => {
  const identity = {agentId:'test', line:'line'};
  const secret = 's'.repeat(32), webhookKey = 'w'.repeat(32);
  const dir = mkdtempSync(join(tmpdir(), 'teya-routing-'));
  const store = new LocalStore(join(dir, 'test.sqlite'));
  const workflow = new Workflow(store,{webhookKey,downloadSecret:'d'.repeat(32),
    publicUrl:'https://example.org',attachmentOrigins:['https://example.org'],keikiIdentity:identity});
  const audio = await encodeNote(pcm);
  let renders = 0;
  const voice = new VoiceNotes(async () => { renders++; return audio; });
  const server = createApp(workflow,undefined,undefined,secret,voice);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { server.close(); store.db.close(); rmSync(dir, {recursive:true, force:true}); });
  const base = 'http://127.0.0.1:' + (server.address() as {port:number}).port + '/tools/';
  const phone = '+15555550199', appleId = 'user@example.org';
  const direct = {channel:'sms',userId:phone};
  const group = {...direct,provider:'photon',gateway:identity.line,channelId:'room',isDirect:false};
  const room = {phone:'imsg:chat:room',channel:group};
  const resumed = {phone,channel:direct};
  const apple = {phone:appleId,channel:{...direct,userId:appleId}};
  const request = (context:object, signed:boolean, signingKey=secret) => {
    const body = JSON.stringify({input:{spoken},context:{agentId:identity.agentId,...context}});
    const stamp = String(Date.now());
    const headers = {'content-type':'application/json',...(signed ? {
      'x-keiki-timestamp':stamp,
      'x-keiki-signature':'sha256='+createHmac('sha256',signingKey).update(stamp+'.'+body).digest('hex'),
    } : {'x-orchid-api-key':webhookKey})};
    return (tool='render_voice_note') => fetch(base+tool,{method:'POST',headers,body});
  };

  assert.equal((await request(room,true,'wrong')()).status,401);
  const legacy = {'content-type':'application/json','x-orchid-api-key':webhookKey};
  const voicePost = (input:object, headers:Record<string,string>) =>
    fetch(base+'render_voice_note',{method:'POST',headers:{...legacy,...headers},
      body:JSON.stringify({input,context:{agentId:identity.agentId,...room}})});
  assert.equal((await voicePost({spoken,example_version:'hypothetical-v1'},{})).status,401);
  assert.equal((await voicePost({spoken},{'x-keiki-signature':'invalid'})).status,401);
  assert.equal((await voicePost({spoken},{'x-orchid-internal':'true'})).status,403);
  for (const context of [
    {...room,heldBack:true}, {...room,silent:true}, {...room,internal:true}, {...room,preflight:true}, {...room,agentId:'wrong'},
    {...room,channel:direct}, {...resumed,channel:group}, {...resumed,channel:{...direct,channelId:'room'}},
    {...resumed,channel:{...direct,userId:appleId}}, {...resumed,channel:{...direct,isDirect:false}},
    {...resumed,channel:{...direct,channel:'api'}}, {...resumed,channel:{...direct,isDirect:'true'}},
    ...[{channelId:undefined},{channelId:''},{gateway:'other'},{gateway:undefined},{provider:'unknown'},
      {userId:undefined},{isDirect:true},{isDirect:undefined},{teamId:'other'}]
      .map(patch => ({...room,channel:{...group,...patch}})),
  ]) assert.equal((await request(context,false)()).status,403);
  assert.equal(renders,0);

  for (const context of [room,resumed,apple,{phone,channel:{...direct,gateway:identity.line}}]) {
    for (const signed of [false,true]) {
      const send = request(context,signed);
      assert.equal((await send()).status,200);
      if (signed) assert.equal((await send()).status,409);
      for (const tool of ['read_contract','recall_contract_context','open_review','review_updates','review_invitation']) {
        assert.equal((await request(context,signed)(tool)).status,signed ? 401 : 422);
      }
    }
    const owner = workflow.ownerForSender(context.phone);
    assert.equal(await store.getSender(owner,identity.agentId,identity.line),undefined);
  }
  assert.equal(renders,8);
});
