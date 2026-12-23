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
