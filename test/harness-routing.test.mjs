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

test('routing recovers the right work without impersonating a client or releasing held documents', async () => {
  const { readFile } = await import('node:fs/promises');
  const config = JSON.parse(await readFile(new URL('../config/cleo-skill-tools.json', import.meta.url), 'utf8'));
  const { instructions, tool } = config.legal_harness;
  assert.ok(instructions.length <= 8192, 'The managed-work instruction field must stay within its existing limit');
  assert.ok(tool.description.length <= 2048, 'Tool discovery must retain a valid bounded description');
  assert.match(instructions, /Discover manage_legal_work by exact name.*search_tools and execute_tools/);
  assert.match(instructions, /exact current inbound.*not a paraphrase or fabricated transcript/);
  assert.match(instructions, /Never send or submit your own “Updated request”, “Ready to draft”.*as client input/);
  assert.match(instructions, /Only the client can supply a requested restatement; wait for it/);
  assert.match(instructions, /match requested documents, delivered question, timing and latest corrections before selecting a candidate/);
  assert.match(instructions, /never choose by list order, age or one matching type/);
  assert.match(instructions, /freelancer agreement plus NDA with NDA later means only the agreement may proceed/);
  assert.match(instructions, /jurisdiction-only correction does not release either hold/);
  assert.match(instructions, /resolve_work, unverified and ambiguous confirm no change/);
  assert.match(instructions, /Use returned report as a ceiling/);
  assert.match(instructions, /fresh status proves it for this work\/revision and latest_recorded=true/);
  assert.match(instructions, /A status check alone never applies an edit/);
  assert.match(tool.description, /no request-text argument/);
  assert.equal(tool.input_schema.properties.input, undefined);
  assert.equal(tool.input_schema.properties.request, undefined);
});
