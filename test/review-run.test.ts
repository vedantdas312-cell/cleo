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

const database=process.env.INTAKE_TEST_DATABASE_URL;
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
  await assert.rejects(db.rebuildMemory('other',m.id));
  assert.equal(await db.rebuildMemory(owner,m.id),14);
  for(let i=0;i<20 && await advance();i++){}
  assert.equal(memory.size,14,'Stable IDs must be reused on rebuild');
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
