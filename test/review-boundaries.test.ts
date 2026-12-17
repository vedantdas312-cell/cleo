import { Intake } from '../src/intake/index.ts';
import { schema as intakeSchema } from '../src/intake/access.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { Pool } from 'pg';
import { Dispatch } from '../src/review/dispatch.ts';
import { Ledger, schema } from '../src/review/ledger.ts';
import { Runner } from '../src/review/runner.ts';
import {WebApprovals} from '../src/review/web-approvals.ts';
import {propose} from '../src/review/approvals.ts';
import { Review } from '../src/review/index.ts';
import { createApp } from '../src/server.ts';
import { type Store } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';

const database = process.env.INTAKE_TEST_DATABASE_URL;
const env = { TRIGGER_SECRET_KEY: 'test-only', CLEO_TASK_SECRET: randomUUID() };
const sign = (raw:string) => createHmac('sha256',env.CLEO_TASK_SECRET).update(raw).digest('hex');

async function serve(t:TestContext, server:Server) {
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.close(); });
  const a = server.address();
  assert.ok(a && typeof a !== 'string');
  return 'http://127.0.0.1:' + a.port;
}

async function setup(t:TestContext) {
  const name = 'boundary_' + randomUUID().replaceAll('-','');
  const root = new Pool({connectionString:database});
  const pool = new Pool({connectionString:database,options:'-c search_path=' + name});
  t.after(async () => {
    await pool.end();
    try { await root.query('DROP SCHEMA IF EXISTS ' + name + ' CASCADE'); }
    finally { await root.end(); }
  });
  await root.query('CREATE SCHEMA ' + name);
  await pool.query(intakeSchema);
  await pool.query(schema);
  return new Ledger(pool);
}

test('task callback checks the signature over exact bytes and rejects oversized or misplaced requests', async t => {
  const calls:string[][]=[];
  const dispatch=new Dispatch({} as Pool, {run:async(id:string,lease:string)=>{ calls.push([id,lease]); }} as unknown as Runner, env);
  const base=await serve(t,createServer(async(req,res)=>{
    if(!await dispatch.handle(req,res,new URL(req.url!,'https://test.invalid'))) res.writeHead(404).end();
  }));
  const id=randomUUID(), lease=randomUUID();
  const raw=JSON.stringify({id,lease});
  const post=async(body:string,signature:string,path='/internal/review')=>{
    const response=await fetch(base+path,{method:'POST',body,headers:{'x-cleo-task':signature}});
    await response.text();
    return response.status;
  };
  assert.equal(await post(raw,''),403);
  assert.equal(await post(raw+' ',sign(raw)),403);
  assert.equal(await post(raw,sign(raw),'/other'),404);
  const tooBig=' '.repeat(513)+raw;
  assert.equal(await post(tooBig,sign(tooBig)),403);
  assert.equal((await fetch(base+'/internal/review')).status,403);
  assert.deepEqual(calls,[]);
  assert.equal(await post(raw,sign(raw)),204);
  assert.deepEqual(calls,[[id,lease]]);
});

test('verified channel identity scopes review tools and source references across clients and matters', {skip:!database}, async t=>{
  const db=await setup(t);
  const identity={agentId:'test-agent',line:'test-line'};
  const key=randomUUID();
  const workflow=new Workflow({saveSender:async()=>{}} as unknown as Store,{
    publicUrl:'https://test.invalid',webhookKey:key,downloadSecret:randomUUID(),
    keikiIdentity:identity,attachmentOrigins:['https://uploads.invalid'],
  });
  const review=Object.assign(Object.create(Review.prototype) as Review,{
    db,handle:async()=>false,
  });
  const identitySecret=randomUUID();
  const base=await serve(t,createApp(workflow,undefined,review,identitySecret));
  for(const [path,method] of [['/intake','GET'],['/intake/approve','POST'],['/intake/handoff','GET']]){
    assert.equal((await fetch(base+path,{method})).status,404);
  }
  const ownerPhone='+12025550123';
  const owner=workflow.ownerForSender(ownerPhone);
  const signed=async(path:string,data:unknown,secret:string=identitySecret,stamp=String(Date.now()))=>{
    const body=JSON.stringify(data);
    return fetch(base+path,{method:'POST',body,headers:{'content-type':'application/json','x-keiki-timestamp':stamp,
      'x-keiki-signature':'sha256='+createHmac('sha256',secret).update(stamp+'.'+body).digest('hex')}});
  };
  const sender={channel:'photon',teamId:identity.line,addressing:{isDm:true},userId:ownerPhone};
  const who={agent:{id:identity.agentId},sender};
  assert.equal((await signed('/meeting/identity',who,'incorrect')).status,401);
  assert.equal((await (await signed('/meeting/identity',who)).json()).userId,owner);
  const direct={input:{},context:{agentId:identity.agentId,phone:ownerPhone,
    channel:{channel:'imessage',provider:'photon',teamId:identity.line,userId:ownerPhone,isDirect:true}}};
  const once=String(Date.now());
  assert.equal((await signed('/tools/list_review_skills',direct,identitySecret,once)).status,200);
  assert.equal((await signed('/tools/list_review_skills',direct,identitySecret,once)).status,409);
  assert.equal((await signed('/tools/open_review',direct,identitySecret,once)).status,409);
  assert.equal((await signed('/tools/list_review_skills',direct,'incorrect')).status,401);
  const worker={channel:'sms',isDirect:true,userId:ownerPhone,gateway:identity.line,messageId:'inbound'};
  const viaWorker={input:{},context:{...direct.context,channel:worker}};
  assert.equal((await signed('/tools/list_review_skills',viaWorker,'incorrect')).status,401);
  assert.equal((await signed('/tools/list_review_skills',viaWorker)).status,200);
  const opened=await signed('/tools/open_review',{...viaWorker,input:{objective:'Test worker',request_id:randomUUID(),delivery:'vault'}});
  assert.equal(opened.status,200);
  const native=await opened.json();
  assert.equal(native.presentation.url,'https://test.invalid/cards/upload');
  assert.equal(native.web_url,'https://pages.teyalaw.com/cards/upload');
  // A worker can lose the matter ID between a successful upload and a follow-up.
  // Sealed means intake finished, not that a report has been delivered.
  await db.pool.query("UPDATE cr_matters SET sealed=true,revision=1 WHERE id=$1",[native.matter_id]);
  await db.pool.query("INSERT INTO cr_files(id,matter,receipt,digest) VALUES(gen_random_uuid(),$1,'{}','existing')",[native.matter_id]);
  const wrong=await signed('/tools/review_uploads',{...viaWorker,input:{matter_id:'https://pages.teyalaw.com/approve#expired'}});
  assert.equal(wrong.status,422);
  assert.match((await wrong.json()).error,/review_status without matter_id/);
  const recover=async(input={})=>(await signed('/tools/review_status',{...viaWorker,input})).json();
  const recovered=await recover();
  assert.equal(recovered.matter_id,native.matter_id);
  assert.equal(recovered.files,1);
  assert.match(recovered.web_url,/^https:\/\/pages\.teyalaw\.com\/cards\/[\w-]{43}$/);
  assert.equal(recovered.unlock_code,undefined);
  await assert.rejects(review.tool(owner,'review_status',{}));
  await assert.rejects(review.tool(owner,'review_status',{}, {channel:{channel:'imessage',isDirect:false}}));
  await assert.rejects(review.tool(owner,'review_status',{}, {channel:direct.context.channel,preflight:true}));
  const fresh={objective:'First time',request_id:randomUUID()};
  const duplicate=await (await signed('/tools/open_review',{...viaWorker,input:fresh})).json();
  assert.equal(duplicate.status,'confirm_matter');
  assert.equal(duplicate.web_url,undefined);
  assert.equal(duplicate.matter_id,undefined);
  const separate={...fresh,separate_matter:true};
  const browser=await signed('/tools/open_review',{...viaWorker,input:separate});
  assert.equal(browser.status,200);
  const fallback=await browser.json();
  assert.equal(fallback.presentation,undefined);
  assert.equal(fallback.web_url,native.web_url);
  const outside=await db.create('other-owner','Do not reveal','other-review',false);
  const matches=await recover({owner:'other-owner',phone:'+12025550124'});
  assert.equal(matches.status,'confirm_matter');
  assert.equal(matches.web_url,undefined);
  assert.equal(matches.matter_id,undefined);
  assert.deepEqual(matches.reviews.map((r:any)=>[r.matter_id,r.files]).sort(),[[native.matter_id,1],[fallback.matter_id,0]].sort());
  assert.ok(!JSON.stringify(matches).includes(outside.id));
  assert.doesNotMatch(JSON.stringify(matches),/Do not reveal|Test worker|First time|unlock_code|drive.google/);
  assert.equal((await recover({matter_id:native.matter_id})).files,1);
  assert.equal((await signed('/tools/review_status',{...viaWorker,input:{matter_id:outside.id}})).status,422);
  assert.equal((await db.pool.query('SELECT FROM drive_decisions')).rowCount,0);
  // The same signed request after setup must bypass public-card delivery entirely.
  review.intake=new Intake(db,{INTAKE_DRIVE_ADMINS:'owner@example.org',INTAKE_DRIVE_OAUTH_JSON:JSON.stringify({
    email:'owner@example.org',client_id:'test',client_secret:'test',refresh_token:'test'})});
  await db.pool.query("INSERT INTO intake_workspaces VALUES($1,'owner@example.org',gen_random_uuid(),'drive')",[owner]);
  await db.pool.query(`WITH room AS (
    INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned,client_email,sync_due)
    VALUES(gen_random_uuid(),$1,$2,'overview','drive',true,'client@example.org',now()) RETURNING id)
    INSERT INTO intake_sections SELECT id,'client','client-documents',true FROM room`,[owner,fallback.matter_id]);
  for(const [path,input] of [['open_review',separate],['review_invitation',{matter_id:fallback.matter_id}]] as const){
    const connected=await (await signed('/tools/'+path,{...viaWorker,input})).json();
    assert.equal(connected.upload,'https://drive.google.com/drive/folders/client-documents');
    for(const key of ['folder','presentation','web_url','unlock_code'])assert.equal(connected[key],undefined);
  }
  const first=await db.create(owner,'First offer','a',false);
  const other=await db.create(owner,'Unrelated offer','b',false);
  const file=randomUUID(), page=randomUUID();
  await db.pool.query("INSERT INTO cr_files(id,matter,receipt,digest) VALUES($1,$2,'{}','example')",[file,first.id]);
  await db.pool.query("INSERT INTO cr_pages(id,file_id,path,page,kind,content) VALUES($1,$2,'Offer',1,'pdf','Distinctive passage')",[page,file]);
  const progress=await (await signed('/tools/review_status',{...viaWorker,input:{matter_id:first.id}})).json();
  assert.match(progress.web_url,/^https:\/\/pages\.teyalaw\.com\/cards\/[\w-]{43}$/);
  assert.equal(progress.unlock_code,undefined);
  assert.match(progress.delivery_instruction,/progress snapshot now/);
  const html=await (await fetch(base+new URL(progress.web_url).pathname)).text();
  assert.match(html,/0 of 1 sections reviewed/);
  assert.doesNotMatch(html,/Distinctive passage|First offer/);
  const request=async(phone:string, action:string, id:string, line:string=identity.line, webhook:string=key)=>{
    const context={agentId:identity.agentId, phone,channel:{
      provider:'photon',channel:'imessage',isDirect:true,userId:phone,teamId:line,
    }};
    const input={matter_id:id,owner,phone:ownerPhone,page_id:page,enabled:true,answer:'untrusted',request_id:'x'};
    return fetch(base+'/tools/'+action,{method:'POST',headers:{'x-orchid-api-key':webhook,'content-type':'application/json'},
      body:JSON.stringify({context,input})});
  };
  assert.equal((await request(ownerPhone,'review_status',first.id,identity.line,'wrong')).status,401);
  assert.equal((await request(ownerPhone,'review_status',first.id,'wrong')).status,422);
  for(const action of ['review_evidence','review_status','review_findings','review_answer','review_invitation','review_updates','show_review_card']){
    const denied=await request('+12025550124',action,first.id);
    assert.equal(denied.status,422,action);
    assert.doesNotMatch(await denied.text(),/Distinctive passage|First offer/);
  }
  assert.equal((await db.owned(owner,first.id)).updates,false);
  assert.deepEqual((await db.owned(owner,first.id)).answers,[]);
  const wrongMatter=await request(ownerPhone,'review_evidence',other.id);
  assert.equal(wrongMatter.status,200);
  assert.doesNotMatch(await wrongMatter.text(),/Distinctive passage/);
  const correct=await request(ownerPhone,'review_evidence',first.id);
  assert.equal(correct.status,200);
  assert.match(await correct.text(),/Distinctive passage/);
  assert.equal((await request(ownerPhone,'review_updates',first.id)).status,422);
  assert.equal((await db.owned(owner,first.id)).updates,false);
  assert.equal((await db.owned(owner,native.matter_id)).updates,true);
  const stop=await signed('/tools/review_updates',{...viaWorker,input:{matter_id:native.matter_id,enabled:false}});
  review.web=new WebApprovals(db,randomUUID(),identity,async()=>assert.fail('side effect'),async()=>assert.fail('notice'));
  await db.pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,client_email,sync_due) VALUES(gen_random_uuid(),$1,$2,'test','example@example.org',now())",[owner,first.id]);
  const original=review.tool.bind(review);
  review.tool=async(who,action,input,ctx)=>{
    if(action==='show_review_card'||action==='review_invitation'){
      return propose(db,await db.owned(who,first.id),action==='show_review_card'?'intro':'drive','Check','private text',{email:'example@example.org'});
    }
    return original(who,action,input,ctx);
  };
  const proposal=async(action:string,delivery?:string)=>(await signed('/tools/'+action,{...viaWorker,input:{matter_id:first.id,delivery}})).json();
  const drive=await proposal('review_invitation','vault');
  assert.equal(drive.status,'google_connection_required');
  const web=await proposal('show_review_card');
  assert.equal(web.status,'introduction_card');assert.doesNotMatch(JSON.stringify(web),/private text/);
  const vault=await proposal('show_review_card','vault');
  assert.equal(vault.status,'introduction_card');
  assert.equal(vault.approval_input,undefined);
  for(const name of ['prepare_handoff','approve_review_action','offer_review_link'])assert.equal((await signed('/tools/'+name,viaWorker)).status,404);
  assert.equal(stop.status,200);assert.equal((await db.owned(owner,native.matter_id)).updates,false);
});

test('replayed and superseded callbacks cannot publish obsolete findings, unreadable sources stay visible', {skip:!database}, async t=>{
  const db=await setup(t);
  const matter=await db.create('owner','Pre-signing review','unique',false);
  const review=Object.assign(Object.create(Review.prototype) as Review,{db});
  const file={driveId:'A',name:'Draft.pdf',size:10,mime:'application/pdf',sha256:'f'.repeat(64)};
  await db.receipt(matter.owner,matter.id,file);
  await db.finish(matter.owner,matter.id);
  let reads=0, interrupted=false;
  const runner=new Runner(db,{
    extract:async function*(f){
      if(f.driveId==='A') yield {path:f.name,page:1,kind:'pdf',text:'Potential payment'};
      else yield {path:f.name,page:1,kind:'blocked',text:'',blocked:'Unreadable schedule'};
    },
    review:async({pages})=>pages.map(p=>{
      reads++;
      return {pageId:p.id,summary:p.text,quotes:[p.text],issues:[]};
    }),
    analyze:async({notes,role})=>role==='finance'?[{
      title:'Earlier price',consequence:'conditional',counterpoint:'review pending',action:'confirm',priority:'high',
      sources:[{pageId:notes[0].pageId,quote:notes[0].quotes[0]}],
    }]:[],
    verify:async({finding})=>{
      if(!interrupted) {
        interrupted=true;
        await db.receipt(matter.owner,matter.id,{...file,driveId:'B',name:'Replacement.pdf',sha256:'e'.repeat(64)});
      }
      return {...finding,verified:true};
    },
    notify:async()=>{throw Error('Updates disabled');},
  });
  const deliveries:{id:string,lease:string}[]=[];
  const dispatcher=new Dispatch(db.pool,runner,env,async(_,init)=>{
    deliveries.push(JSON.parse(String(init?.body)).payload);
    return Response.json({id:'scheduled'});
  });
  for(let i=0;i<30;i++){
    await dispatcher.tick();
    if(!deliveries.length) break;
    for(const {id,lease} of deliveries.splice(0)){
      await runner.run(id,randomUUID());
      await runner.run(id,lease);
      await runner.run(id,lease);
    }
  }
  assert.equal(interrupted,true);
  assert.equal(reads,1);
  const status=await review.status(matter.owner,matter.id);
  assert.equal(status.unreadable,1);
  assert.equal(status.reviewed,1);
  assert.equal(status.verified,0);
  assert.equal(status.state,'needs attention');
  assert.equal(status.issues[0].path,'Replacement.pdf');
  const results=await review.tool(matter.owner,'review_findings',{matter_id:matter.id});
  assert.ok('findings' in results);
  assert.deepEqual(results.findings,[]);
  assert.equal((await db.pool.query("SELECT COUNT(*)::int AS n FROM cr_jobs WHERE state='done' AND kind='verify'")).rows[0].n,0);
});

test('Maritime executes the same reserved job without a Trigger development key or external callback',async()=>{
  const id=randomUUID(),lease=randomUUID(),calls:string[][]=[];
  const dispatch=new Dispatch({} as Pool,{run:async(...a:string[])=>{calls.push(a);}} as unknown as Runner,
    {CLEO_REVIEW_EXECUTOR:'maritime'},async()=>{throw Error('Network requests forbidden');});
  await dispatch.schedule(id,lease);
  assert.deepEqual(calls,[[id,lease]]);
  assert.equal(await dispatch.handle({} as any,{} as any,new URL('https://test.invalid/internal/review')),false);
});

test('review lookup reaches every owned matter without selecting a one-item final page', {skip:!database}, async t=>{
  const db=await setup(t);
  const review=Object.assign(Object.create(Review.prototype) as Review,{db});
  const lookup=(after?:string):Promise<any>=>review.tool('owner','review_status',{after},{channel:{channel:'imessage',isDirect:true}});
  assert.equal((await lookup()).status,'no_review');
  const foreign=await db.create('other','Private','one',false);
  const ids=[];
  for(let n=0;n<21;n++)ids.push((await db.create('owner','Review',String(n),false)).id);
  const first=await lookup();
  assert.equal(first.reviews.length,20);
  assert.equal(first.next_after,first.reviews.at(-1).matter_id);
  const last=await lookup(first.next_after);
  assert.equal(last.status,'confirm_matter');
  assert.equal(last.matter_id,undefined);
  assert.equal(last.next_after,undefined);
  const found=[...first.reviews,...last.reviews].map(r=>r.matter_id);
  assert.deepEqual(found,ids.sort());
  assert.ok(!found.includes(foreign.id));
  await assert.rejects(lookup('invalid'));
});

test('failed reader uses passage selection only on a fresh dispatched attempt', {skip:!database}, async t=>{
  const db=await setup(t);
  const m=await db.create('owner','Review','one',false);
  const room=randomUUID(), driveId=randomUUID(), sha256='f'.repeat(64);
  await db.pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,client_email) VALUES($1,$2,$3,'folder','test@example.com')",[room,m.owner,m.id]);
  await db.pool.query("INSERT INTO intake_receipts(id,room,name,mime,size,stage,sha256) VALUES($1,$2,'Test.pdf','application/pdf',10,'received',$3)",[driveId,room,sha256]);
  await db.receipt(m.owner,m.id,{driveId,name:'Test.pdf',size:10,mime:'application/pdf',sha256});
  await db.finish(m.owner,m.id);
  const attempts:boolean[]=[];
  const runner=new Runner(db,{
    extract:async function*(){yield {path:'Test.pdf',page:1,kind:'pdf',text:'Original'};},
    review:async({pages,selectPassages})=>{
      attempts.push(!!selectPassages);
      if(attempts.length<4) throw Error('Unsupported citation');
      return pages.map(p=>({pageId:p.id,summary:p.text,quotes:[p.text],issues:[]}));
    },
    analyze:async()=>[],verify:async({finding})=>finding,notify:async()=>{throw Error('Updates disabled');},
  });
  const dispatcher=new Dispatch(db.pool,runner,env,async(_,init)=>{
    const {id,lease}=JSON.parse(String(init?.body)).payload;
    await runner.run(id,lease);
    await runner.run(id,lease);
    return Response.json({id:'scheduled'});
  });
  await dispatcher.tick();
  await dispatcher.tick();
  assert.deepEqual(attempts,[false]);
  assert.equal((await db.pool.query('SELECT note FROM cr_pages')).rows[0].note,null);
  for(let n=0;n<2;n++){
    await db.pool.query("UPDATE cr_jobs SET due=now() WHERE kind='read'");
    await dispatcher.tick();
  }
  assert.deepEqual(attempts,[false,true,true]);
  const review=Object.assign(Object.create(Review.prototype) as Review,{db,intake:{refresh:async()=>({files:1,added:0})}});
  const input={matter_id:m.id,resume_blocked_reads:true};
  const context={channel:{channel:'imessage',isDirect:true}};
  const resume=async()=>await review.tool(m.owner,'review_uploads',input,context) as {queued_reads:number};
  await assert.rejects(review.tool('other','review_uploads',input,context));
  await assert.rejects(review.tool(m.owner,'review_uploads',input));
  await assert.rejects(review.tool(m.owner,'review_uploads',input,{...context,preflight:true}));
  await review.tool(m.owner,'review_status',{matter_id:m.id},context);
  await review.tool(m.owner,'review_uploads',{matter_id:m.id},context);
  assert.equal((await db.pool.query("SELECT state FROM cr_jobs WHERE kind='read'")).rows[0].state,'blocked');
  await db.pool.query("UPDATE intake_receipts SET stage='missing'");
  assert.equal((await resume()).queued_reads,0);
  await db.pool.query("UPDATE intake_receipts SET stage='received'");
  const retries=await Promise.all([resume(),resume()]);
  assert.deepEqual(retries.map(r=>r.queued_reads).sort(),[0,1]);
  await dispatcher.tick();
  assert.deepEqual(attempts,[false,true,true,true]);
  assert.equal((await resume()).queued_reads,0);
  assert.deepEqual((await db.pool.query('SELECT note FROM cr_pages')).rows[0].note.quotes,['Original']);
});
