import test from 'node:test';
import assert from 'node:assert/strict';
import {VoiceNotes} from '../src/speech/voice.ts';

test('speech only accepts short plain text, validates output and expires private clips',async t=>{
  const service=new VoiceNotes(),host='https://example.invalid';
  const audio=Buffer.alloc(5000);audio.write('ftyp',4);
  const fake=async()=>audio;
  for(const sample of [undefined,42,'','a'.repeat(421),'word '.repeat(66),'hello\nworld','https://bad','a@b.c']){
    await assert.rejects(service.render(sample,host,fake),/spoken/);
  }
  await assert.rejects(service.render('test',host,async()=>Buffer.alloc(1234)),/Invalid/);
  t.mock.timers.enable({apis:['setTimeout']});
  const result=await service.render('Only this test',host,fake);
  const uri=new URL(result.download_url);
  assert.equal(uri.origin,host);
  assert.equal(service.get(uri.pathname),audio);
  assert.equal(service.get(uri.pathname+'x'),undefined);
  assert.doesNotMatch(JSON.stringify(result),/Only this test/);
  assert.notEqual((await service.render('Only this test',host,fake)).download_url,result.download_url);
  t.mock.timers.tick(180001);
  assert.equal(service.get(uri.pathname),undefined);
});
