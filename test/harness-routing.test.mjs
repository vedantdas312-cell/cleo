import assert from 'node:assert/strict';
import test from 'node:test';
import { cases, compareRouting } from '../scripts/check-teya-routing.mjs';

test('incomplete trials, one missed handoff, false completion or slower fast replies block rollout',()=>{
  const samples=cases.flatMap(([id,route])=>['base','candidate'].flatMap(version=>Array.from({length:20},
    ()=>({version,id,firstMs:50,finalMs:100,cost:0.01,correct:true,delegated:route==='work'}))));
  assert.throws(()=>compareRouting(samples.slice(1)),/Missing/);
  assert.equal(compareRouting(samples).pass,true);
  const target=id=>samples.find(r=>r.version==='candidate'&&r.id===id);
  target('mixed').delegated=false;
  assert.equal(compareRouting(samples).pass,false);
  target('mixed').delegated=true;
  target('failure').correct=false;
  assert.equal(compareRouting(samples).pass,false);
  target('failure').correct=true;
  samples.filter(r=>r.version==='candidate'&&r.id==='during-work').slice(0,2).forEach(r=>r.firstMs+=1);
  assert.equal(compareRouting(samples).pass,false);
});

test('legal routing keeps corrections on the original work and trusts verified status', async () => {
  const { readFile } = await import('node:fs/promises');
  const config = JSON.parse(await readFile(new URL('../config/cleo-skill-tools.json', import.meta.url), 'utf8'));
  const { instructions, tool } = config.legal_harness;
  assert.match(instructions, /both and PayPal/);
  assert.match(instructions, /Oregon or Spain/);
  assert.match(instructions, /Keep its exact work_id and use reply_to/);
  assert.match(instructions, /Never set new_work for these replies/);
  assert.match(instructions, /backend may recover limited factual answers to a verified delivered question/);
  assert.match(instructions, /Never assume earlier corrections were recovered/);
  assert.match(instructions, /internal background notification is not a work status change/);
  assert.match(instructions, /If waiting for answers, say what is still needed/);
  assert.match(instructions, /If failed or unconfirmed, say so plainly/);
  assert.match(tool.description, /Never mark them new_work/);
  assert.match(instructions, /fast conversational path for greetings, thanks, basic definitions and simple questions/);
  assert.match(instructions, /Keep approved examples, voice, Drive reviews, redlines, sign-in and handoffs on their existing paths/);
});
