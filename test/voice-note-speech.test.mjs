import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { generateVoiceNote } from '../src/voice-note-speech.mjs';

function fakeSession({transcript='Notice is thirty days.',status='completed',silent=false}={}) {
  return class extends EventEmitter {
    static closed=0;
    transport=new EventEmitter();
    async connect(){if(!silent)queueMicrotask(()=>this.transport.emit('*',{type:'session.updated'}));}
    sendMessage(){
      this.emit('audio',{data:Buffer.alloc(4800)});
      this.transport.emit('*',{type:'response.done',response:{status,output:[{content:[{transcript}]}]}});
    }
    close(){this.constructor.closed++;}
  };
}
test('Realtime narration wraps PCM and rejects changed meaning, incomplete or timed-out speech',async()=>{
  const Session=fakeSession();
  const audio=await generateVoiceNote('Notice is thirty days.','test',{Session});
  assert.equal(audio.bytes.subarray(0,4).toString(),'RIFF');
  assert.equal(audio.bytes.readUInt32LE(24),24000);assert.equal(audio.seconds,0.1);assert.equal(Session.closed,1);
  for(const options of [{transcript:'Notice is sixty days.'},{transcript:'Notice is not thirty days.'},{status:'incomplete'},{silent:true}]){
    const Session=fakeSession(options);
    await assert.rejects(generateVoiceNote('Notice is thirty days.','test',{Session,timeoutMs:20}),/no audio released/);
    assert.equal(Session.closed,1);
  }
});
