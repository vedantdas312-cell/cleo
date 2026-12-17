import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {approvalPage} from '../src/review/approval-page.ts';
import {ReviewCards} from '../src/review/cards.ts';

const dm={channel:'imessage',isDirect:true},owner='private-owner',now=10_000;
const status={state:'needs human review',files:1,units:42,reviewed:38,unreadable:2,verified:1,checked:4,
  summary:'private-summary',questions:['secret question'],pendingUploads:[{name:'agreement.pdf'}],handoff:{email:'private@example.com'}};
function setup(){return new ReviewCards('https://teya.example','x'.repeat(32))}
test('Keiki receives a minimal expiring snapshot with exact coverage and a distinct verification count',()=>{
  const cards=setup();
  const read=(who:string)=>cards.attach('review_status',status,dm,who,now) as {presentation:{id:string;type:string;url:string}};
  const {presentation:p}=read(owner);
  assert.equal(p.type,'app');
  assert.match(p.url,/^https:\/\/teya\.example\/cards\/[\w-]{43}$/);
  assert.equal(read(owner).presentation.id,p.id);
  assert.notEqual(read('somebody else').presentation.id,p.id);
  const html=cards.get(p.id,now+1)!;
  assert.match(html,/38 of 42/);assert.match(html,/1 of 4 findings confirmed/);assert.match(html,/Human review needed/);
  assert.doesNotMatch(html+JSON.stringify(p),/private|agreement.pdf|example.com|secret question|<script|<form/);
  assert.equal(cards.get(p.id,now+900000),undefined);
  assert.equal(cards.get(p.id+'1'),undefined);
});
test('only direct iMessage receives cards and approval payloads remain unmodified',()=>{
  const cards=setup();
  for(const channel of [undefined,{...dm,isDirect:false},{channel:'sms',isDirect:true}]){
    assert.equal(cards.attach('review_status',status,channel,owner),status);
  }
  for(const data of [{...status,approval_input:{}},{...status,state:'<script>'},{...status,error:'invalid'}]){
    assert.equal(cards.attach('review_status',data,dm,owner),data);
  }
  const opened=cards.attach('open_review',{matter_id:'hidden'},dm,owner) as {presentation:{url:string}};
  assert.equal(opened.presentation.url,'https://teya.example/cards/upload');
  for(const path of ['upload','lawyer','payment'])assert.match(cards.get(path)!,/<details/);
  assert.equal(cards.get('../files'),undefined);
  const sync=cards.attach('review_uploads',{progress:status},dm,owner) as {presentation:{caption:string}};
  assert.equal(sync.presentation.caption,'Human review needed');
});

test('counsel profile carries the supplied portrait, direct email and scope of an introduction',()=>{
  const html=setup().get('lawyer')!;
  const image=html.match(/<img src="data:image\/jpeg;base64,([^"]+)" alt="Jesse Strauss">/);
  assert.ok(image);
  assert.deepEqual(Buffer.from(image[1],'base64'),readFileSync(new URL('../src/review/jesse-strauss.jpg',import.meta.url)));
  const text=html.replace(image[0],'').replace(/<script>[\s\S]*?<\/script>/,'');
  assert.match(text,/class="ticket-float"/);
  assert.doesNotMatch(text,/grayscale\(/);
  assert.match(text,/prefers-reduced-motion:reduce/);
  assert.match(text,/<h1>Jesse Strauss<\/h1>/);
  assert.match(text,/mailto:Jesse@yourfractionalgc\.com/);
  assert.match(text,/\$130 million in financing/);
  assert.match(text,/\$100 million in real estate joint ventures/);
  assert.doesNotMatch(text,/how much equity the investor keeps/);
  assert.match(text,/Introduce us.*transcript.*entire matter folder.*until you revoke/);
  assert.doesNotMatch(text,/admit one|\bYC\b|y combinator|<script|<form|https?:|<img/i);
});

test('payment walkthrough is an interactive example and cannot authorize a handoff',()=>{
  const html=setup().get('payment')!;
  assert.match(html,/in this example/);
  for (const step of ['words','money','ask','one','both']){
    assert.ok(html.includes('id="'+step+'"'));
    assert.ok(html.includes('for="'+step+'"'));
  }
  assert.match(html,/\$25,000.*\$50,000/);
  assert.doesNotMatch(html,/<script|<form|https?:|<img|mailto:/);
});

test('private introductions reuse the original ticket, animation and explanation with one final button',()=>{
  const sample=setup().get('lawyer')!;
  const {html}=approvalPage();
  const ticket=sample.match(/<div class="counsel">[\s\S]*?<\/section>/)?.[0];
  assert.ok(ticket&&html.includes(ticket));
  const areas=sample.match(/<details><summary>What Jesse can help you with[\s\S]*?<\/details>/)?.[0];
  assert.ok(areas&&html.includes(areas));
  assert.equal(areas.match(/<li>/g)?.length,9);
  const animation=sample.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if(animation)assert.ok(html.includes(animation));
  assert.match(html,/<button class="primary" type="button" id="introduce">Introduce us<\/button>/);
  assert.match(html,/Read both emails[\s\S]*Read the transcript/);
  assert.doesNotMatch(html,/passkey|Face ID|24 hours|request=intro/i);
  assert.doesNotMatch(sample,/id="introduce"/);
});
