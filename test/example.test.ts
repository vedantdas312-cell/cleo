import test from 'node:test';
import assert from 'node:assert/strict';
import { ExamplePages, exampleLesson } from '../src/review/example.ts';

const sample={topic:'ownership',title:'Leaving after two years',steps:[
  {outcome:'If vesting is monthly over four years, half may have vested after two years.',assumption:'Assumes a completed cliff and no special exit terms.'},
  {outcome:'The remaining half may lapse on departure.',assumption:'Check the actual vesting and leaver terms.'}
],question:'Does the agreement change treatment for a good leaver?',next:'Check the vesting schedule and departure terms.'};
test('contextual example uses bounded hypothetical scenes',()=>{
  const lesson=exampleLesson(sample);
  assert.equal(lesson.topic,'ownership');
  assert.equal(lesson.scenes.length,3);
  assert.throws(()=>exampleLesson({...sample,steps:[]}));
  assert.throws(()=>exampleLesson({...sample,title:'x'.repeat(121)}));
  assert.throws(()=>exampleLesson({...sample,topic:'unknown'}));
});
test('private links require direct channel and carry separate code',()=>{
  const pages=new ExamplePages('https://example.test');
  assert.throws(()=>pages.issue(sample,{channel:'imessage',isDirect:false}));
  assert.throws(()=>pages.issue(sample,{channel:'sms',isDirect:true}));
  const result=pages.issue(sample,{channel:'imessage',isDirect:true});
  assert.match(result.web_url,/^https:\/\/pages\.teyalaw\.com\/walk\/[A-Za-z0-9_-]{43}$/);
  assert.ok('unlock_code' in result);
  assert.match(result.unlock_code,/^\d{8}$/);
  assert.ok(!result.web_url.includes(result.unlock_code));
});
test('routing guidance recognizes meaning and preserves simple replies',async()=>{
  const {readFile}=await import('node:fs/promises');
  const prompt=await readFile(new URL('../config/cleo-instructions.md',import.meta.url),'utf8');
  for(const phrase of ['meaning, not exact phrases','first questions','leaving after two years','Do not use emojis','show_context_example'])
    assert.ok(prompt.includes(phrase),phrase);
});

test('dilution shows holder change upfront and preserves small differences',()=>{
  const base={topic:'ownership',title:'Example',steps:[{outcome:'Ownership may fall.',assumption:'No new shares.'}],
    question:'Any allocation?',next:'Check terms.'};
  const calc=(holding:number,existing:number,added:number)=>{
    const scene=exampleLesson({...base,dilution:{holding,existing,added}}).scenes[0];
    assert.equal(scene.kind,'calculation');
    if(scene.kind!=='calculation')throw Error('Missing calculation');
    return scene.condition;
  };
  assert.match(calc(100,1000,250),/10% to 8%/);
  assert.match(calc(1,3,1),/≈ 33.33% to 25%/);
  const tiny=calc(1,1000000000,1);
  const labels=tiny.match(/from (.+?) to (.+?)\. This assumes/);
  assert.ok(labels);assert.notEqual(labels[1],labels[2]);
  assert.doesNotMatch(calc(1000000000,1000000000,1),/100% to 100%/);
  assert.throws(()=>calc(4,3,1));
});

test('interactive requests require a tool result before the front replies',async()=>{
  const {readFile}=await import('node:fs/promises');
  const prompt=await readFile(new URL('../config/cleo-instructions.md',import.meta.url),'utf8');
  const section=prompt.split('## Interactive explanation dispatch')[1].split('For every turn,')[0];
  for(const phrase of ['front must delegate via task','show_context_example before writing',
    'actual web_url and, only if supplied, unlock_code','When access is instant', 'Do not send an interim reply','short acknowledgment',
    'If the tool fails','the front sends','do not claim a link was sent'])
    assert.ok(section.includes(phrase),phrase);
  const config=JSON.parse(await readFile(new URL('../config/cleo-skill-tools.json',import.meta.url),'utf8'));
  const description=config.tools.find((t:any)=>t.name==='show_context_example').description;
  assert.match(description,/Call this tool before answering/);
  assert.match(section,/first questions even when the client has not asked for an example/);
  assert.match(section,/front must delegate via task/);
  assert.match(section,/Respect an explicit request to skip visuals/);
  assert.match(description,/ordinary first questions/);
  assert.match(description,/requests for text only or no visuals/);
  assert.match(description,/actual web_url/);
  assert.match(section,/ordinary reply tool/);
  assert.match(section,/Never call send_widget/);
  assert.match(description,/never send_widget/);
});

test('unlock form uses origin-only referrers without changing lesson pages',async()=>{
  const {unlockPage,renderLesson}=await import('../src/review/scene-view.ts');
  for(const wrong of [false,true]){
    const html=unlockPage(wrong);
    assert.match(html,/<head><meta name="referrer" content="strict-origin">/);
    assert.match(html,/<form method="post"/);
  }
  const lesson=exampleLesson({topic:'timing',title:'Example',steps:[{outcome:'Delay.',assumption:'No extension.'}],
    question:'Any extension?',next:'Check terms.'});
  assert.doesNotMatch(renderLesson(lesson,true),/name="referrer"/);
  assert.doesNotMatch(renderLesson(lesson),/name="referrer"/);
});
