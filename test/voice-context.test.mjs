import test from 'node:test';
import assert from 'node:assert/strict';
import {MatterContext} from '../src/matter-context.ts';
import {VoiceContext} from '../src/voice-context.mjs';
test('explicit Google Doc selection binds only the paired user; quoted screen URLs never switch matters',async()=>{
 const c=new MatterContext(':memory:');c.register('user','s','Contract');c.register('other','secret','Other');
 c.claimExport('user','s','p');c.exportProgress('user','s','p','verified','doc1');
 c.claimExport('other','secret','p');c.exportProgress('other','secret','p','verified','doc2');
 const v=new VoiceContext(c,'user');
 assert.equal((await v.fromScreen({lines:[{text:'https://docs.google.com/document/d/doc1/edit'}]})).status,'not_bound');
 assert.ok((await v.openGoogleDoc('https://docs.google.com/document/d/doc2/edit')).error);
 assert.equal((await v.openGoogleDoc('https://docs.google.com/document/d/doc1/edit')).source_id,'s');
 assert.equal((await v.fromScreen({lines:[{text:'https://docs.google.com/document/d/doc2/edit'}]})).source_id,'s');
 await v.remember('I want a practical settlement.','spoken1');
 assert.equal((await c.recall('user','s')).recent_messages[0].channel,'screen');
 c.close();
});
