import { schema as intakeSchema } from '../src/intake/access.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Ledger,schema } from '../src/review/ledger.ts';
import { Dispatch } from '../src/review/dispatch.ts';
import { Runner } from '../src/review/runner.ts';
import type { Finding } from '../src/investigation/index.ts';
import { Review } from '../src/review/index.ts';
import { Supermemory } from '../src/supermemory.ts';

const database=process.env.INTAKE_TEST_DATABASE_URL;
test('Drive context is available before a report, without restarting analysis for style changes',{skip:!database},async t=>{
  const ns='context_'+randomUUID().replaceAll('-','');
  const root=new Pool({connectionString:database});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);await pool.query(schema);
  const db=new Ledger(pool,true);
  const m=await db.create('owner','Compare the worksheets','start',false);
  const sent:any[]=[];
  let lost:string|undefined;
  const memory=new Supermemory('test',async(url,options)=>{
    if(String(url).endsWith('/profile'))return Response.json({profile:{static:[],dynamic:[],buckets:{preferences:[{memory:'Use two bullets'}]}}});
    const body=JSON.parse(String(options?.body));
    if(sent.length===1 && !lost){lost=String(options?.body);throw Error('response lost after acceptance');}
    sent.push(body);
    return Response.json({id:body.id,status:'queued'});
  });
  const review=Object.assign(Object.create(Review.prototype),{db,memory}) as Review;
  const style={matter_id:m.id,answer:'Use two bullets',request_id:'1',output_only:true,output_scope:'answer'};
  await review.tool('owner','review_answer',style);
  await review.tool('owner','review_answer',style);
  assert.equal((await db.owned('owner',m.id)).revision,m.revision);
  await assert.rejects(review.tool('owner','review_answer',{...style,output_only:false,output_scope:undefined}),/already in use/);
  await review.tool('owner','review_answer',{matter_id:m.id,answer:'No adoption yet',request_id:'2'});
  assert.deepEqual((await db.owned('owner',m.id)).answers,['No adoption yet']);
  const recall={matter_id:m.id,recall_context:true};
  await assert.rejects(review.tool('other','review_evidence',recall));
  const result=await review.tool('owner','review_evidence',recall) as any;
  assert.deepEqual(result.recent_client_messages.map((r:any)=>r.text),['Use two bullets','No adoption yet']);
  assert.deepEqual(result.profile.preferences,['Use two bullets']);
  assert.equal((await pool.query("SELECT FROM cr_jobs WHERE kind='memory'")).rowCount,2);
  const unexpected=()=>{throw Error('Only memory jobs should run');};
  const runner=new Runner(db,{memory,review:unexpected,analyze:unexpected,extract:unexpected,notify:unexpected,verify:unexpected});
  const callbacks:Array<{id:string;lease:string}>=[];
  const dispatch=new Dispatch(pool,runner,{TRIGGER_SECRET_KEY:'mock',CLEO_TASK_SECRET:'s'.repeat(32)},async(_,init)=>{
    callbacks.push(JSON.parse(String(init?.body)).payload);
    return Response.json({id:'scheduled'});
  });
  for(let i=0;i<3;i++){
    await dispatch.tick();
    assert.equal(callbacks.length,1);
    const job=callbacks.shift()!;
    await runner.run(job.id,job.lease);
    if(i===1){
      assert.ok(lost);
      assert.equal((await pool.query("UPDATE cr_jobs SET due=now() WHERE id=$1 AND state='pending' AND attempts=1",[job.id])).rowCount,1);
    }
  }
  assert.equal(JSON.stringify(sent[1]),lost);
  assert.deepEqual(sent[1].content.split('\n').map((line:string)=>JSON.parse(line).text),['Use two bullets','No adoption yet']);
  assert.equal(sent.length,2);assert.equal(sent[0].id,sent[1].id);
  assert.ok(sent.every(b=>b.taskType==='memory'&&b.date));
  assert.equal((await pool.query("SELECT FROM cr_jobs WHERE state<>'done'")).rowCount,0);
  await assert.rejects(review.tool('owner','review_answer',{...style,request_id:'no-scope',output_scope:undefined}),/scope/);
  await assert.rejects(review.tool('owner','review_answer',{...style,output_scope:'draft'}),/already in use/);
  await assert.rejects(review.tool('owner','review_answer',{...style,request_id:'bad',output_only:false}),/scope/);
  assert.equal(result.recent_client_messages[0].output_scope,'answer');
  assert.equal(result.recent_client_messages[1].output_scope,null);
  assert.equal(JSON.parse(sent[0].content).output_scope,'answer');
  for(let i=0;i<9;i++)await db.finish('owner',m.id,'Clarification '+i,'extra-'+i);
  const after=await review.tool('owner','review_evidence',recall) as any;
  assert.equal(after.recent_client_messages.length,8);
  assert.deepEqual(after.output_preferences.map((r:any)=>[r.output_scope,r.text]),[['answer','Use two bullets']]);
  // Previously all client/N rows in a backfill were created in one transaction.
  // Give the newer turns smaller UUIDs so random-ID order is demonstrably wrong.
  await pool.query(`UPDATE cr_jobs SET created=now()+interval '1 second',
    id=('00000000-0000-0000-0000-'||lpad((100-substring(ref from 8)::int)::text,12,'0'))::uuid
    WHERE kind='memory' AND ref LIKE 'client/%' AND state='pending'`);
  for(let i=0;i<9;i++){
    await dispatch.tick();assert.equal(callbacks.length,1);
    const job=callbacks.shift()!;await runner.run(job.id,job.lease);
    const lines=sent.at(-1).content.split('\n');
    assert.equal(JSON.parse(lines.at(-1)).text,'Clarification '+i);
  }
  for(let i=0;i<8;i++)await review.tool('owner','review_answer',{...style,output_scope:'draft',request_id:'draft-'+i,answer:'Revision '+i});
  const recent=await review.tool('owner','review_evidence',recall) as any;
  assert.equal(recent.next_preference_offset,8);
  assert.ok(recent.output_preferences.every((r:any)=>r.output_scope==='draft'));
  const page={...recall,preference_offset:recent.next_preference_offset,context_snapshot:recent.context_snapshot};
  await assert.rejects(review.tool('other','review_evidence',page));
  const earlier=await review.tool('owner','review_evidence',page) as any;
  assert.equal(earlier.next_preference_offset,null);
  assert.equal(earlier.output_preferences[0].output_scope,'answer');
  assert.equal(earlier.output_preferences[0].text,style.answer);
});
test('a blocked draft turn holds later corrections until ordered replay, not unrelated evidence',{skip:!database},async t=>{
  const ns='blocked_'+randomUUID().replaceAll('-','');
  const root=new Pool({connectionString:database});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);await pool.query(schema);
  const db=new Ledger(pool,true);
  const m=await db.create('owner','Compare the worksheets','start',false);
  const review=Object.assign(Object.create(Review.prototype),{db}) as Review;
  const style={matter_id:m.id,request_id:'draft-1',answer:'Use one paragraph',output_only:true,output_scope:'draft'};
  await review.tool('owner','review_answer',style);
  await db.finish('owner',m.id,'Corrected total is proposed','clarify-1');
  const {rows:[blocked]}=await pool.query("UPDATE cr_jobs SET state='blocked',attempts=3 WHERE ref LIKE 'output/%' RETURNING id,ref");
  await pool.query("INSERT INTO cr_jobs(id,matter,revision,kind,ref) VALUES($1,$2,0,'memory','objective')",[randomUUID(),m.id]);
  const posted:any[]=[];
  const memory=new Supermemory('test',async(_,options)=>{
    const body=JSON.parse(String(options?.body));
    posted.push(JSON.parse(body.content.split('\n').at(-1)));
    return Response.json({id:body.id,status:'queued'});
  });
  const unexpected=()=>{throw Error('Only memory jobs should run');};
  const runner=new Runner(db,{memory,review:unexpected,analyze:unexpected,extract:unexpected,notify:unexpected,verify:unexpected});
  const callbacks:Array<{id:string;lease:string}>=[];
  const dispatch=new Dispatch(pool,runner,{TRIGGER_SECRET_KEY:'mock',CLEO_TASK_SECRET:'s'.repeat(32)},async(_,init)=>{
    callbacks.push(JSON.parse(String(init?.body)).payload);
    return Response.json({id:'scheduled'});
  });
  const next=async()=>{
    await dispatch.tick();
    assert.equal(callbacks.length,1);
    const job=callbacks.shift()!;
    await runner.run(job.id,job.lease);
    return job.id;
  };
  await next();
  assert.equal(posted[0].originalObjective,m.objective);
  await dispatch.tick();assert.equal(callbacks.length,0);
  await assert.rejects(review.tool('owner','review_answer',{...style,answer:'Changed'}),/already in use/);
  await review.tool('owner','review_answer',style);
  await review.tool('owner','review_answer',style);
  assert.equal(await next(),blocked.id);
  assert.equal(posted[1].output_scope,'draft');
  assert.equal(posted[1].text,style.answer);
  await next();
  assert.equal(posted[2].text,'Corrected total is proposed');
  const jobs=await pool.query("SELECT ref,attempts FROM cr_jobs WHERE state='done' AND id=$1",[blocked.id]);
  assert.deepEqual(jobs.rows,[{ref:blocked.ref,attempts:4}]);
  assert.equal((await pool.query('SELECT FROM cr_events')).rowCount,2);
});
test('a pre-report correction includes unqueued historical answers before and after report backfill',{skip:!database},async t=>{
  const ns='legacy_'+randomUUID().replaceAll('-','');
  const root=new Pool({connectionString:database});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);await pool.query(schema);
  const legacy=new Ledger(pool);
  const matter=await legacy.create('owner','Compare the worksheets','start',false);
  const id=matter.id;
  await legacy.finish('owner',id,'Original worksheet','z');
  await legacy.finish('owner',id,'First correction','a');
  await pool.query("UPDATE cr_events SET created='2026-01-01T10:00:00Z' WHERE matter=$1",[id]);
  const db=new Ledger(pool,true);
  await db.finish('owner',id,'Use replacement','new');
  const m=await db.owned('owner',id);
  const sent:string[]=[];
  const unexpected=()=>{throw Error('Unexpected service');};
  const runner=new Runner(db,{memory:{add:async(_,__,text)=>{sent.push(text);return {};}},
    review:unexpected,analyze:unexpected,extract:unexpected,notify:unexpected,verify:unexpected});
  const {rows:[latest]}=await pool.query("SELECT * FROM cr_jobs WHERE ref='client/2'");
  await runner.prepare(latest,m);
  await assert.rejects(runner.prepare({...latest,kind:'report',ref:'preliminary'},m),/revision changed/);
  const report=await runner.prepare({...latest,revision:m.revision,kind:'report',ref:'preliminary'},m);
  await db.tx(q=>report(q,m));
  await runner.prepare(latest,m);
  const texts=(s:string)=>s.split('\n').map(line=>JSON.parse(line).text);
  assert.deepEqual(texts(sent[1]),m.answers);
  assert.deepEqual(texts(sent[0]),m.answers);
  assert.equal(sent[0],sent[1]);
  const jobs=await pool.query("SELECT ref,created FROM cr_jobs WHERE matter=$1 AND kind='memory' ORDER BY ref",[id]);
  assert.equal(jobs.rowCount,3);
  for(const row of jobs.rows.slice(0,2))assert.equal(row.created.toISOString(),'2026-01-01T10:00:00.000Z');
});
test('private review, replay, worker recovery, late amendment, verification and memory', {skip:!database},async t=>{
  const ns='review_'+randomUUID().replaceAll('-','');
  const root=new Pool({connectionString:database});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  const db=new Ledger(pool);
  await pool.query(intakeSchema);
  await pool.query(schema);
  await pool.query(schema);
  const owner='founder', objective='Understand the offer';
  const m=await db.create(owner,objective,'start',true);
  assert.equal((await db.create(owner,objective,'start',true)).id,m.id);
  assert.equal((await db.create(owner,objective,'start',false)).updates,true);
  await assert.rejects(db.create(owner,'different','start',false));
  await assert.rejects(db.owned('other',m.id));
  const file={driveId:'01',name:'Deal.pdf',size:128,mime:'application/pdf',sha256:'a'.repeat(64)};
  await Promise.all([db.receipt(owner,m.id,file),db.receipt(owner,m.id,file)]);
  await db.receipt(owner,m.id,{...file,driveId:'02',name:'Duplicate.pdf'});
  await assert.rejects(db.receipt(owner,m.id,{...file,sha256:'b'.repeat(64)}));
  assert.equal((await pool.query('SELECT * FROM cr_receipts')).rowCount,2);
  assert.equal((await pool.query('SELECT * FROM cr_files')).rowCount,1);
  const notices:string[]=[],memory=new Set<string>(),coverage=new Set<string>();
  const callbacks:{id:string,lease:string}[]=[];
  let late=false,seen=false;
  const runner=new Runner(db,{
    extract:async function*(f,caller,caseId){
      assert.equal(caller,owner);
      assert.equal(caseId,m.id);
      for(let page=1;page<=(f.driveId==='01'?41:1);page++) yield {path:f.name,page,text:f.driveId==='01'?'Price 200 on page '+page:'Amendment replaces the price with 100',kind:'pdf'};
    },
    review:async({pages})=>pages.map(p=>{
      coverage.add(p.id);
      return {pageId:p.id,summary:p.text,quotes:[p.text],issues:[]};
    }),
    analyze:async({notes,role})=>{
      if(role!=='finance')return [];
      const f:Finding={title:'Price',consequence:'conditional',counterpoint:'possible change',action:'confirm',priority:'high',
        sources:[{pageId:notes[0].pageId,quote:notes[0].quotes[0]}]};
      return [f];
    },
    verify:async({pages,finding})=>{
      if(late&&pages.some(p=>p.text.includes('Amendment')))seen=true;
      return {...finding,verified:true};
    },
    notify:async(_,msg)=>{notices.push(msg);return 'queued';},
    memory:{add:async(_,id)=>{memory.add(id);return {};}}
  });
  const dispatcher=new Dispatch(pool,runner,{TRIGGER_SECRET_KEY:'mock',CLEO_TASK_SECRET:'s'.repeat(32)},async(_,init)=>{
    const data=JSON.parse(String(init?.body));
    assert.deepEqual(Object.keys(data.payload).sort(),['id','lease']);
    callbacks.push(data.payload);
    return Response.json({id:'scheduled'});
  });
  const status=()=>Review.prototype.status.call({db} as Review,owner,m.id);
  const advance=async()=>{
    await dispatcher.tick();
    if(!callbacks.length)return false;
    await Promise.all(callbacks.splice(0).flatMap(({id,lease})=>[runner.run(id,lease),runner.run(id,lease)]));
    const retry=await pool.query("SELECT kind,ref,state,attempts FROM cr_jobs WHERE state='blocked' OR state='pending' AND attempts>0");
    assert.deepEqual(retry.rows,[]);
    return true;
  };
  await db.finish(owner,m.id);
  await dispatcher.tick();
  const expired=callbacks.shift()!;
  await pool.query("UPDATE cr_jobs SET state='running',until_at=now()-interval '1 minute' WHERE id=$1",[expired.id]);
  await advance();
  await runner.run(expired.id,expired.lease);
  for(let i=0;i<30 && await advance();i++){}
  const initial=await status();
  assert.equal(initial.state,'preliminary review ready');
  assert.equal(initial.reviewed,41);
  assert.ok(initial.verified>0);
  assert.equal(notices.length,2);
  assert.ok(notices.some(msg=>msg.includes('review_status for matter '+m.id)&&msg.includes('progress snapshot')));
  assert.equal(memory.size,12);
  const room=randomUUID();
  await pool.query('INSERT INTO intake_rooms(id,owner,matter,folder) VALUES($1,$2,$3,$4)',[room,owner,m.id,'test-folder']);
  await pool.query("INSERT INTO intake_receipts(id,room,name,mime,size,stage) VALUES($1,$2,'late.pdf','application/pdf',20,'uploading')",[randomUUID(),room]);
  assert.equal((await status()).ready,false);
  await pool.query("UPDATE intake_receipts SET stage='rejected' WHERE room=$1",[room]);
  assert.equal((await status()).ready,false);
  await pool.query("UPDATE intake_receipts SET stage='discarded' WHERE room=$1",[room]);
  assert.equal((await status()).ready,true);
  late=true;
  await db.receipt(owner,m.id,{...file,name:'Late.pdf',driveId:'03',sha256:'c'.repeat(64)});
  assert.equal((await status()).state,'awaiting upload confirmation');
  assert.equal((await status()).verified,0);
  await db.finish(owner,m.id);
  await db.finish(owner,m.id,'No execution yet','reply1');
  await db.finish(owner,m.id,'No execution yet','reply1');
  await assert.rejects(db.finish(owner,m.id,'Different','reply1'));
  for(let i=0;i<40 && await advance();i++){}
  const final=await status();
  assert.equal(memory.size,14);
  assert.equal(final.revision,3);
  assert.equal(final.reviewed,42);
  assert.equal(coverage.size,42);
  assert.equal(seen,true);
  assert.equal(final.state,'preliminary review ready');
  assert.equal((await db.owned(owner,m.id)).answers.length,1);
  assert.equal((await pool.query('SELECT * FROM cr_staged')).rowCount,0);
  await assert.rejects(Review.prototype.status.call({db} as Review,'other',m.id));
});

test('failed streams purge staging and malformed citations remain visible without blocking a report', {skip:!database},async t=>{
  const ns='issues_'+randomUUID().replaceAll('-','');
  const root=new Pool({connectionString:database});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  const db=new Ledger(pool);
  await pool.query(intakeSchema);
  await pool.query(schema);
  const owner='founder', m=await db.create(owner,'Review terms','case',false);
  const file={driveId:'01',name:'Deal.pdf',size:128,mime:'application/pdf',sha256:'a'.repeat(64)};
  await db.receipt(owner,m.id,file);
  await db.finish(owner,m.id);
  let interrupted=true;
  const runner=new Runner(db,{
    extract:async function*(){
      yield {path:file.name,page:1,text:'Payment due today',kind:'pdf'};
      if(interrupted)throw Error('Interrupted');
    },
    review:async({pages})=>pages.map(p=>({pageId:p.id,summary:p.text,quotes:[p.text],issues:[]})),
    analyze:async({notes,role})=>role!=='finance'?[]:['bad-id',randomUUID(),notes[0].pageId].map((pageId,i)=>({
      title:'Missing source '+i,priority:'high' as const,consequence:'unclear',action:'clarify',counterpoint:'unknown',
      sources:[{pageId,quote:'Payment due today'}]
    })),
    verify:async({finding})=>({...finding,verified:true,sources:[{pageId:randomUUID(),quote:'Payment due today'}]}),
    notify:async()=>'queued'
  });
  const step=async()=>{
    const {rows}=await pool.query(`UPDATE cr_jobs SET lease=gen_random_uuid(),due=now()
      WHERE state='pending' RETURNING id,lease`);
    for(const job of rows) await runner.run(job.id,job.lease);
    return rows.length;
  };
  assert.equal(await step(),1);
  assert.equal((await pool.query('SELECT * FROM cr_staged')).rowCount,0);
  assert.equal((await pool.query('SELECT * FROM cr_pages')).rowCount,0);
  interrupted=false;
  for(let i=0;i<9&&await step();i++){}
  const checks=await pool.query("SELECT state,result FROM cr_jobs WHERE kind='verify'");
  assert.equal(checks.rowCount,3);
  for(const row of checks.rows){
    assert.equal(row.state,'done');
    assert.equal(row.result.verified,false);
    assert.deepEqual(row.result.sources,[]);
  }
  assert.equal((await pool.query("SELECT * FROM cr_jobs WHERE kind='report' AND state='done'")).rowCount,1);
});

test('a same-folder check recovers an untouched legacy Word batch once and rescans the bytes',
  {skip:!database},async t=>{
  const ns='legacy_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:database,options:'-c search_path='+ns});
  await pool.query('CREATE SCHEMA '+ns);
  t.after(async()=>{await pool.query('DROP SCHEMA '+ns+' CASCADE');await pool.end();});
  const db=new Ledger(pool);
  await pool.query(intakeSchema);
  await pool.query(schema);
  const owner='founder',m=await db.create(owner,'Read my Word files','req',false),room=randomUUID();
  await pool.query(`INSERT INTO intake_rooms(id,owner,matter,folder,client_email) VALUES($1,$2,$3,'folder','test@example.com')`,[room,owner,m.id]);
  for(const name of ['batch.zip','one.docx']){
    const driveId=randomUUID(),sha256=(name==='one.docx'?'a':'b').repeat(64),mime='application/zip';
    await pool.query(`INSERT INTO intake_receipts(id,room,name,mime,size,stage,sha256) VALUES($1,$2,$3,$4,20,'received',$5)`,[driveId,room,name,mime,sha256]);
    await db.receipt(owner,m.id,{name,driveId,sha256,size:20,mime});
  }
  await db.finish(owner,m.id);
  await pool.query(`UPDATE cr_files SET processed=true WHERE receipt->>'name'='batch.zip'`);
  await pool.query(`UPDATE cr_jobs j SET attempts=3,state=CASE WHEN f.processed THEN 'done' ELSE 'blocked' END FROM cr_files f WHERE j.ref=f.id::text`);
  await pool.query(`INSERT INTO cr_pages(id,file_id,path,page,kind,content,blocked)
    SELECT gen_random_uuid(),id,'batch.zip!/one.docx::unpaginated',1,'docx-xml','old','Word pagination incomplete. sandbox unavailable' FROM cr_files WHERE processed`);
  await db.tx(async q=>db.enqueue(q,await db.owned(owner,m.id,q),'notice','received'));
  await pool.query("UPDATE cr_jobs SET state='done' WHERE kind='notice'");
  await assert.rejects(db.retryWordBatch('wrong',m.id));
  await pool.query("UPDATE intake_receipts SET stage='missing'");
  assert.equal(await db.retryWordBatch(owner,m.id),0);
  await pool.query("UPDATE intake_receipts SET stage='received'");
  await pool.query("UPDATE cr_pages SET blocked=NULL");
  assert.equal(await db.retryWordBatch(owner,m.id),0);
  await pool.query("UPDATE cr_pages SET blocked='Word pagination incomplete. sandbox unavailable'");
  const review=Object.assign(Object.create(Review.prototype) as Review,{db,intake:{refresh:async()=>({files:2,added:0})}});
  const check=async()=>await review.tool(owner,'review_uploads',{matter_id:m.id}) as {retried:number};
  const attempts=await Promise.all([check(),check()]);
  assert.deepEqual(attempts.map(r=>r.retried).sort(),[0,2]);
  assert.equal((await pool.query('SELECT FROM cr_pages')).rowCount,0);
  assert.equal((await pool.query("SELECT FROM cr_jobs WHERE kind='extract' AND state='pending' AND attempts=0")).rowCount,2);
  assert.equal((await pool.query('SELECT FROM cr_receipts')).rowCount,2);
  assert.equal((await review.status(owner,m.id)).state,'extracting');
  assert.equal((await db.owned(owner,m.id)).updates,false);
});
