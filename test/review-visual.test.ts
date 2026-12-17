import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setup } from './handoff-fixture.ts';
import { Runner } from '../src/review/runner.ts';
import { MatterCards } from '../src/review/matter-cards.ts';
import { pageStamp, planLesson } from '../src/review/scene.ts';
import { renderLesson } from '../src/review/scene-view.ts';
import type { Finding } from '../src/investigation/index.ts';
import { Vault } from '../src/intake/storage.ts';
import type { TestContext } from 'node:test';

const options={skip:!process.env.INTAKE_TEST_DATABASE_URL};
const direct={channel:{channel:'imessage',isDirect:true}};
const payment='The second payment is $17,500 on approval.';
const evidence=(content:string,id:string)=>({id,path:'<img onerror=bad> '+id,page:3,kind:'pdf',content,digest:'a'.repeat(64)});
function finding(quotes:string[]):Finding {
  return {title:'Check the second payment',priority:'high',verified:true,
    sources:quotes.map((quote,i)=>({pageId:String(i),quote})),
    consequence:'The payment amounts differ.',counterpoint:'Check which version controls.',
    action:'Confirm the closing terms.',question:'Which version was signed?'};
}
function build(quotes:string[]){
  return planLesson(finding(quotes),quotes.map((q,i)=>evidence(q,String(i))));
}
test('verified passages become distinct instructions with source locations and literal values',()=>{
  const values=[payment,payment.replace('17,500','22,500')];
  const lesson=build(values)!;
  assert.equal(lesson.topic,'payments');
  assert.deepEqual(lesson.scenes.map(s=>s.kind),['passages','bars','effect','question']);
  assert.deepEqual(lesson.scenes[1],{kind:'bars',values:[17500,22500],unit:'$'});
  const view=renderLesson(lesson);
  assert.match(view,/\$17,500/);assert.match(view,/\$22,500/);assert.match(view,/p\. 3/);
  assert.ok(view.includes('Difference of $5,000'));
  assert.match(view,/Which version was signed/);assert.doesNotMatch(view,/<img|<script|<form|\$25,000/);
  assert.equal(build(['Vesting starts after the cliff.'])?.topic,'ownership');
  assert.equal(build(['Notice must arrive within 12 days.','The renewal date is in June.'])?.scenes[0].kind,'passages');
  assert.equal(build(['The founder shall assign title.'])?.topic,'obligations');
  assert.equal(build(['A generic table of contents.']),undefined);
});
test('refuse missing or changed evidence, unsupported statements and misleading comparisons',()=>{
  const f=finding([payment]),p=evidence(payment,'0');
  for(const pages of [[],[{...p,id:'1'}],[{...p,content:'Something else'}]])assert.equal(planLesson(f,pages),undefined);
  assert.equal(planLesson({...f,verified:false},[p]),undefined);
  assert.equal(planLesson({...f,verified:'true' as any},[p]),undefined);
  assert.equal(planLesson({...f,sources:[...f.sources,{pageId:'2',quote:'Not present'}]},[p]),undefined);
  for(const changed of ['The second payment is £18,000 on approval.','The second payment is $18,000 at signing.',
    'The second payment is $1,2 on approval.','The second payment is $18 million on approval.']){
    assert.ok(!build([payment,changed])!.scenes.some(s=>s.kind==='bars'));
  }
  assert.ok(!build(['Pay $20 million.','Pay $30 million.'])!.scenes.some(s=>s.kind==='bars'));
});

async function ready(t:TestContext){
  const f=await setup();
  t.after(f.close);
  const {db,review,owner,m,h,pool}=f;
  review.cards=new MatterCards(db,f.env.PUBLIC_URL,f.env.INTAKE_SECRET,h);
  const {rows:[page]}=await pool.query('UPDATE cr_pages SET content=$1 RETURNING id',[payment]);
  const result={...finding([payment]),visualEvidence:[{id:page.id,stamp:pageStamp({...evidence(payment,page.id),page:1,path:'Agreement.pdf'})}]};
  result.sources[0].pageId=page.id;
  const job=randomUUID();
  await pool.query("INSERT INTO cr_jobs(id,matter,revision,kind,ref,state,result) VALUES($1,$2,1,'verify','v','done',$3)",[job,m.id,result]);
  const server=createServer(async(req,res)=>{
    try{
      const handled=await review.cards!.handle(req,res,new URL(req.url!,f.env.PUBLIC_URL));
      if(!handled){res.writeHead(404);res.end();}
    }catch(error){res.writeHead(500);res.end(String(error));}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const get=(url:string,body?:string,cookie='',origin=f.env.PUBLIC_URL)=>fetch('http://127.0.0.1:'+address.port+new URL(url).pathname,
    {method:body?'POST':'GET',body,headers:{cookie,origin,'content-type':'application/x-www-form-urlencoded'}});
  const show=async(topic:string)=>review.tool(owner,'show_review_card',{matter_id:m.id,topic},direct) as Promise<any>;
  return {...f,job,get,show};
}
test('the first review creates a private walkthrough, forwarding, reuse and newer revisions cannot expose it',options,async t=>{
  const {review,owner,m,get,pool,show}=await ready(t);
  const read=(context:any)=>review.tool(owner,'review_findings',{matter_id:m.id},context) as Promise<any>;
  for(const ctx of [undefined,{channel:{channel:'sms',isDirect:true}},{channel:{channel:'imessage',isDirect:false}},{...direct,preflight:true}]){
    assert.ok(!(await read(ctx)).presentation);
  }
  await assert.rejects(review.tool('other','show_review_card',{matter_id:m.id,topic:'explain'},direct));
  const card=await read(direct),url=card.presentation.url;
  assert.ok(!(await read(direct)).presentation);
  assert.match(card.unlock_code,/^\d{8}$/);
  assert.ok(!JSON.stringify(card.presentation).includes(card.unlock_code));
  assert.ok(!url.includes(m.id));
  const pin='pin='+card.unlock_code;
  assert.doesNotMatch(await (await get(url)).text(),/17,500|Agreement.pdf/);
  assert.equal((await get(url,pin,'','https://bad.example')).status,403);
  assert.equal((await get(url,'pin=00000000')).status,403);
  const opened=await get(url,pin);
  assert.equal(opened.status,200);assert.match(await opened.text(),/17,500/);
  assert.equal(opened.headers.get('cache-control'),'private, no-store, no-transform');
  const cookie=opened.headers.get('set-cookie')!.split(';')[0];
  assert.match(await (await get(url,undefined,cookie)).text(),/17,500/);
  assert.doesNotMatch(await (await get(url)).text(),/17,500/);
  assert.equal((await get(url,pin)).status,410);
  await pool.query("UPDATE cr_pages SET content=content||' Amended by addendum.'");
  assert.equal((await get(url,undefined,cookie)).status,410);
  await pool.query('UPDATE cr_pages SET content=$1',[payment]);
  await pool.query('UPDATE cr_pages SET blocked=$1',['bad scan']);
  assert.equal((await get(url,undefined,cookie)).status,410);
  assert.equal((await show('explain')).status,'unavailable');
  await pool.query('UPDATE cr_pages SET blocked=NULL');
  const fresh=await show('explain');
  await pool.query('UPDATE cr_matters SET revision=revision+1');
  assert.equal((await get(fresh.presentation.url,'pin='+fresh.unlock_code)).status,410);
});
test('attempt limit and expiry apply even when a card link is copied',options,async t=>{
  const {show,get,pool}=await ready(t);
  const first=await show('explain');
  for(let i=0;i<5;i++)await get(first.presentation.url,'pin=00000000');
  assert.equal((await get(first.presentation.url,'pin='+first.unlock_code)).status,410);
  const second=await show('explain');
  await pool.query("UPDATE cr_visual_cards SET expires=now()-interval '1 minute'");
  assert.equal((await get(second.presentation.url,'pin='+second.unlock_code)).status,410);
});
test('two taps request one approval. Only an approved original introduction triggers a receipt',options,async t=>{
  const {show,get,notices,sent,review,owner,m,drain}=await ready(t);
  t.mock.method(Vault.prototype,'folder',async()=> 'folder');
  t.mock.method(Vault.prototype,'share',async()=> 'permission');
  const {presentation}=await show('lawyer');
  const view=await (await get(presentation.url)).text();
  assert.match(view,/<button[^>]+>Introduce me/);assert.doesNotMatch(view,/17,500|founder@example/);
  assert.equal(notices.length,0);
  const requests=await Promise.all([get(presentation.url,'request=intro'),get(presentation.url,'request=intro')]);
  assert.deepEqual(requests.map(r=>r.status).sort(),[202,410]);
  assert.equal(notices.length,1);assert.match(notices[0],/prepare_handoff/);
  assert.equal(sent.length,0);
  await assert.rejects(review.tool(owner,'prepare_handoff',{matter_id:m.id},direct));
  await assert.rejects(review.tool(owner,'prepare_handoff',{matter_id:m.id,expected_revision:2},direct));
  const proposal=await review.tool(owner,'prepare_handoff',{matter_id:m.id,expected_revision:1},direct) as any;
  await assert.rejects(review.tool(owner,'approve_review_action',proposal.approval_input,direct));
  await review.tool(owner,'approve_review_action',proposal.approval_input,{...direct,approval:{actionId:randomUUID(),decidedVia:'keiki_vault'}});
  assert.equal(notices.length,1);assert.equal(sent.length,0);
  await drain();await drain();
  assert.equal(sent.length,2);assert.equal(notices.length,2);
  assert.match(notices[1],/sent the email to Jesse and copied you/);
});

test('a provider outage cannot turn a failed request into a pending approval on reload',options,async t=>{
  const {show,get,provider,sent}=await ready(t);
  const {presentation}=await show('lawyer');
  provider.notice='unavailable';
  const post=await get(presentation.url,'request=intro');
  assert.equal(post.status,503);
  assert.match(await (await get(presentation.url)).text(),/couldn’t confirm/);
  const retry=await show('lawyer');assert.notEqual(retry.presentation.url,presentation.url);
  assert.equal((await get(presentation.url)).status,410);
  assert.equal(sent.length,0);
});

test('draw a calendar only for explicit, valid dates and distinguish verified math from prose',()=>{
  const due=build(['Final payment on 2027-07-12.','First payment on 2026-03-01.'])!;
  const calendar=due.scenes.find(s=>s.kind==='dates');
  assert.deepEqual(calendar?.dates.map(d=>d.date),['2026-03-01','2027-07-12']);
  for(const first of ['Next spring','2026-02-31','2026-05-01 or 2026-09-01']){
    assert.ok(!build(['Payment on '+first,'Payment on 2027-12-01'])!.scenes.some(s=>s.kind==='dates'));
  }
  const f=finding([payment]);f.consequence+='\n#1 invented  1 + 1 = 7';
  assert.equal(planLesson(f,[evidence(payment,'0')]),undefined);
  const markup=renderLesson(build(['Each buyer shall fund the second payment.','Each buyer may fund the second payment.'])!);
  assert.match(markup,/<mark>shall<\/mark>/);assert.match(markup,/<mark>may<\/mark>/);
});

test('an inserted or removed phrase is highlighted on the side where it exists',()=>{
  const base='The founder must assign inventions created during the engagement.';
  const expanded=base.replace('during','before or during');
  for(const pair of [[base,expanded],[expanded,base]]){
    const html=renderLesson(build(pair)!);
    assert.match(html,/<mark>before or<\/mark>/);
    assert.doesNotMatch(html,/<mark>must<\/mark>/);
  }
});

test('opted-in completion prompts a private walkthrough without another client message',options,async t=>{
  const {db,pool,owner,m,review}=await ready(t);
  let visual:any,notice='';
  const runner=new Runner(db,{notify:async(recipient:string,text:string)=>{
    assert.equal(recipient,owner);
    notice=text;
    // Simulate a synchronous Keiki tool call before its notice response returns.
    visual=await review.tool(owner,'review_findings',{matter_id:m.id},direct);
    return 'queued';
  }} as Runner['services']);
  await db.tx(q=>db.enqueue(q,m,'notice','reviewed'));
  const {rows:[job]}=await pool.query("UPDATE cr_jobs SET lease=gen_random_uuid() WHERE kind='notice' RETURNING id,lease");
  await runner.run(job.id,job.lease);
  assert.match(notice,/call review_findings/);
  assert.doesNotMatch(notice,/Agreement.pdf|17,500/);
  assert.equal(visual.presentation.type,'app');
  assert.match(visual.unlock_code,/^\d{8}$/);
});

test('walkthrough illustrations follow the checked terms and do not assume the reverse of a condition',()=>{
  const units=renderLesson(build(['Notice requires 18 days.','Notice requires 6 days.'])!);
  assert.match(units,/Difference of 12 days/);
  assert.equal(units.match(/class="appear"/g)?.length,24);
  assert.match(renderLesson(build(['Payment on 2028-03-01.','Payment on 2028-02-28.'])!),/2 calendar days apart/);
  const choice=renderLesson(build(['Each buyer shall fund the second payment.','Each buyer may fund the second payment.'])!);
  assert.match(choice,/another path/);
  const barred=renderLesson(build(['Each buyer shall not fund the second payment.','Each buyer may not fund the second payment.'])!);
  assert.doesNotMatch(barred,/another path/);
  const condition=renderLesson(build(['If <approval> is issued, the buyer shall pay $8,000.'])!);
  assert.match(condition,/triggerB/);assert.match(condition,/exception or a backup plan/);
  assert.doesNotMatch(condition,/<approval>|<script|<form|<img|https?:/);
});
