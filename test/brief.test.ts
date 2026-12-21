import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import JSZip from 'jszip';
import { synthesize,type Issue } from '../src/brief/synthesis.ts';
import { prepareBrief } from '../src/brief/index.ts';
import { fitsRequest } from '../src/investigation/structured.ts';
import { publishReview,reportSchema } from '../src/handoff/reports.ts';
import { inspectDocx } from '../src/docx.ts';
import { Dispatch } from '../src/review/dispatch.ts';
import { Ledger,schema,type Matter } from '../src/review/ledger.ts';
import { Runner } from '../src/review/runner.ts';
import type { Finding } from '../src/investigation/index.ts';

const matter:Matter={id:randomUUID(),owner:'owner',revision:3,sealed:true,objective:'Check the closing conditions.',
  answers:['I was told this would be automatic.'],updates:true};
const quote='Upon approval & delivery,\nthe Company shall issue 30 shares.';
const source={id:randomUUID(),kind:'pdf',path:'terms.pdf',page:7,digest:'a'.repeat(64),content:quote};
const other={...source,id:randomUUID(),path:'amendment.pdf',content:'No approval shall be required.'};
const issue:Finding={title:'Approval condition',priority:'high',consequence:'The closing may be delayed.',
  counterpoint:'An amendment could remove this step.',action:'Request the signed amendment.',
  sources:[{pageId:source.id,quote}],verified:true};
const second:Finding={...issue,title:'Possible waiver',priority:'medium',sources:[{pageId:other.id,quote:other.content}]};
const proposal={refs:['F1','F2'],heading:'Approval and waiver',question:'Does the signed amendment dispense with approval?',
  proposedClause:'Upon delivery, the Company shall issue 30 shares.'};
const env={KEIKI_WORKER_KEY:'synthetic',KEIKI_REVIEW_AGENT:'review'};
function completion(value:unknown){
  return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(value)}}]});
}
function response(item:{refs:string[];heading:string;question:string;proposedClause:string|null}=proposal,covered=['F1','F2']){
  return completion({items:[item],covered});
}
function database(findings=[issue,second],validReads=2){
  return {async query(sql:string,params:unknown[]){
    assert.equal(params[0],matter.id);
    if(sql.includes('FROM cr_matters')){
      assert.deepEqual(params,[matter.id,matter.owner,matter.revision]);
      return {rows:validReads-->0?[{...matter,changed:new Date('2026-02-02')}]:[]};
    }
    if(sql.includes('max(revision)')) return {rows:[{revision:1}]};
    if(sql.includes('FROM cr_jobs'))return {rows:[
      {revision:1,result:{...issue,action:'Check form.'}},{revision:1,result:{...issue,title:'Old issue'}},
      ...findings.map(result=>({revision:3,result}))]};
    if(sql.includes('p.id=ANY')) return {rows:[source,other]};
    if(sql.includes('AS gap')) return {rows:[{...source,gap:null},{...other,gap:null},{...source,page:8,gap:'Unreadable scan'}]};
    throw Error('Unexpected query');
  }} as unknown as Pool;
}
async function body(bytes:Buffer){return (await inspectDocx(bytes)).paragraphs.map(p=>p.text).join('\n');}

test('reconciliation uses approved legal references and creates three dated, source-linked Word files',async()=>{
  let requestBody:any;
  const report=await prepareBrief(database(),matter,env,async(_,init)=>{
    requestBody=JSON.parse(String(init?.body));
    return response();
  });
  assert.equal(requestBody.model,'review');
  assert.equal(requestBody.tool_choice,'none');
  requestBody.instructions=requestBody.messages[0].content;
  requestBody.input=requestBody.messages[1].content;
  assert.match(requestBody.instructions,/Drafting linked amendments and exceptions/);
  assert.match(requestBody.instructions,/mike-issues-list-draft/);
  assert.match(requestBody.instructions,/cleo-document-drafting/);
  assert.match(requestBody.instructions,/Verify party names/);
  assert.doesNotMatch(requestBody.input,new RegExp(source.id));
  assert.deepEqual(JSON.parse(requestBody.input).findings.map((f:{id:string})=>f.id),['F1','F2']);
  assert.match(report.summary,/2 of 3 source units/);
  assert.ok(report.lawyerBrief.includes(proposal.question));
  assert.deepEqual(report.documents.map(d=>d.category),['review','review','draft']);
  for(const file of report.documents){
    assert.match(file.name,/AI preliminary draft - v3 - 2026-02-02.docx$/);
    const zip=await JSZip.loadAsync(file.bytes);
    assert.match(await zip.file('word/styles.xml')!.async('string'),/Times New Roman/);
    assert.match(await zip.file('word/document.xml')!.async('string'),/12240.*15840/);
    assert.match(await zip.file('word/footer.xml')!.async('string'),/AI-PREPARED PRELIMINARY DRAFT/);
    const text=await body(file.bytes);
    assert.match(text,/terms.pdf .*pdf page 7/);
    assert.match(text,/amendment.pdf/);
    if(file.category==='review'){
      assert.ok(text.includes(quote));
      assert.match(text,/Unreadable scan/);
      assert.match(text,/CHANGES SINCE V1/);
      assert.match(text,/Updated · F1/);
      assert.match(text,/Not repeated · Old issue/);
    }else{
      assert.ok(text.includes(proposal.proposedClause));
      assert.ok(!text.includes(matter.answers[0]));
    }
  }
  assert.ok((await body(report.documents[1].bytes)).includes(matter.answers[0]));
});

test('rejects stale reviews before reading sources or after a concurrent revision',async()=>{
  await assert.rejects(prepareBrief(database([],0),matter,{}),/revision has changed/);
  await assert.rejects(prepareBrief(database(undefined,1),matter,env,async()=>response()),/revision has changed/);
});

test('rejects proposed provisions citing unknown findings or inventing amounts',async()=>{
  await assert.rejects(prepareBrief(database(),matter,env,async()=>response({...proposal,refs:['F7']})),/reference/);
  const held=await prepareBrief(database(),matter,env,async()=>response({...proposal,proposedClause:'Issue 40 shares.'}));
  assert.match(await body(held.documents[2].bytes),/RESERVED/);
  for(const doc of held.documents)assert.doesNotMatch(await body(doc.bytes),/Issue 40 shares/);
});

test('a share count cannot substantiate a deadline, new currency, share class or second issuance',async()=>{
  for(const proposedClause of ['Issue 30 shares within 30 days.', 'Issue 30 shares within thirty days.',
    'Pay USD 30.', 'Issue 30 preferred shares.', 'Issue 30 shares and issue another 30 shares.', 'Issue thirty-five shares.']){
    const held=await prepareBrief(database(),matter,env,async()=>response({...proposal,proposedClause}));
    assert.match(await body(held.documents[2].bytes),/RESERVED/,proposedClause);
  }
});

test('accepts sourced units without reviving an old answer across an omitted correction',async()=>{
  const answers=['Earlier short answer','X'.repeat(2200),...Array(5).fill('Y'.repeat(2200))];
  const findings=[{...issue,id:'F1',citations:[{location:'Agreement',quote:'Deliver thirty (30) shares within 30 business days.'}]}];
  const item={...proposal,refs:['F1'],proposedClause:'The Company shall deliver thirty (30) shares within 30 business days.'};
  let used:string[]=[];
  const result=await synthesize({...matter,answers},findings,env,async(_,init)=>{
    used=JSON.parse(JSON.parse(String(init?.body)).messages[1].content).answers;
    return response(item,['F1']);
  });
  assert.deepEqual(used,answers.slice(2));
  assert.match(result.scope,/5 of 7 client responses/);
  assert.match(result.scope,/only partially checked/);
  assert.equal(result.items[0].proposedClause,item.proposedClause);
  const held=await synthesize(matter,findings,env,async()=>response({...item,
    proposedClause:'Deliver thirty (30) shares within 30 calendar days.'},['F1']));
  assert.equal(held.items[0].proposedClause,null);
});

test('unverified or unsupported findings stay out of proposed language and trigger no provider request',async()=>{
  const unsupported={...issue,sources:[...issue.sources,{pageId:source.id,quote:'Unsupported'}]};
  const result=await prepareBrief(database([unsupported,{...second,verified:false}]),matter,{});
  assert.match(result.summary,/0 of 2 findings/);
  const review=await body(result.documents[0].bytes);
  assert.match(review,/Unresolved lead/);
  assert.ok(!review.includes(issue.consequence));
  assert.match(await body(result.documents[2].bytes),/Drafting deferred/);
});

function requiredFinding(id:string,text:string):Issue{
  return {id,title:'Closing approval',priority:'high',consequence:'The closing may be delayed.',
    counterpoint:'Confirm any signed waiver.',action:'Check approval.',
    citations:[{location:id+' agreement',quote:text}]};
}

test('counsel synthesis keeps required findings in the former thirty-to-forty-eight KB gap',async()=>{
  const finding=requiredFinding('F1','Approval is required. '+'x'.repeat(34_000)+'.');
  let calls=0;
  const item={...proposal,refs:['F1'],proposedClause:null};
  const result=await synthesize(matter,[finding],env,async(_,init)=>{
    calls++;
    const body=JSON.parse(String(init?.body));
    assert.equal(body.response_format.json_schema.name,'counsel_reconciliation');
    const content=body.messages[1].content;
    assert.ok(Buffer.byteLength(content)>30_000&&Buffer.byteLength(content)<48_000);
    assert.deepEqual(JSON.parse(content).findings,[finding]);
    return response(item,['F1']);
  });
  assert.equal(calls,1);
  assert.match(result.scope,/1 of 1 findings/);
  assert.deepEqual(result.items[0].citations,finding.citations);
});

test('counsel synthesis rejects duplicate, missing and foreign coverage or citation IDs',async()=>{
  const findings=[requiredFinding('F1','Approval is required.'),requiredFinding('F2','A waiver may apply.')];
  for(const covered of [['F1'],['F1','F1'],['F1','F3'],['F1','F2','F2']])
    await assert.rejects(synthesize(matter,findings,env,async()=>response(proposal,covered)),/finding coverage/);
  await assert.rejects(synthesize(matter,findings,env,async()=>response({...proposal,refs:['F1','F1']})),/reference/);
  const duplicateInput=[findings[0],{...findings[1],id:findings[0].id}];
  await assert.rejects(synthesize(matter,duplicateInput,env,async()=>{throw Error('Unexpected request');}),/Ambiguous finding reference/);
  const large=findings.map(f=>({...f,citations:[{...f.citations[0],quote:f.citations[0].quote+' '+'x'.repeat(26_000)+'.'}]}));
  await assert.rejects(synthesize(matter,large,env,async()=>completion({reviews:[
    {id:'F1',assessment:'Read.',conflict:null,excerpts:[{location:'F1 agreement',quote:'Approval is required.'}]},
    {id:'F1',assessment:'Read.',conflict:null,excerpts:[{location:'F1 agreement',quote:'Approval is required.'}]},
  ]})),/batch finding coverage/);
  await assert.rejects(synthesize(matter,large,env,async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    const input=JSON.parse(body.messages[1].content);
    if(body.response_format.json_schema.name==='counsel_reconciliation')return response();
    return completion({reviews:(input.findings as Issue[]).map(f=>({
      id:f.id,assessment:'Review the approval.',conflict:f.id==='F1'?'Missing signed waiver.':null,
      excerpts:[{...f.citations[0],quote:f.id==='F1'?'Approval is required.':'A waiver may apply.'}],
    }))});
  }),/Unresolved cross-finding conflict/);
});

const url=process.env.INTAKE_TEST_DATABASE_URL;
test('real ledger excludes a source belonging to another matter even when the quote matches',{skip:!url},async t=>{
  const ns='brief_'+randomUUID().replaceAll('-','');
  const root=new Pool({connectionString:url});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString:url,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(schema);
  const unrelated=randomUUID(),file=randomUUID();
  await pool.query(`INSERT INTO cr_matters(id,owner,request_id,objective,sealed,revision) VALUES
    ($1,$2,'test','Review',true,3),($3,'other','test','Separate',true,3)`,[matter.id,matter.owner,unrelated]);
  await pool.query(`INSERT INTO cr_files(id,matter,receipt,digest) VALUES ($1,$2,'{}',$3)`,[file,unrelated,source.digest]);
  await pool.query(`INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) VALUES ($1,$2,'private.pdf',1,'pdf',$3,'{}')`,[source.id,file,quote]);
  await pool.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,state,result) VALUES($1,$2,3,'verify','one','done',$3)`,[randomUUID(),matter.id,issue]);
  const result=await prepareBrief(pool,matter,{});
  assert.match(result.summary,/0 of 1 findings/);
  assert.doesNotMatch(await body(result.documents[1].bytes),/private.pdf/);
  await assert.rejects(prepareBrief(pool,{...matter,owner:'other'},{}),/unavailable/);
});

for(const mode of ['covered batches','indivisible finding','oversized reconciliation'] as const){
  test(`report runner handles counsel ${mode} without omitted evidence`,{skip:!url},async t=>{
    const ns='counsel_'+randomUUID().replaceAll('-','');
    const root=new Pool({connectionString:url});
    await root.query('CREATE SCHEMA '+ns);
    const pool=new Pool({connectionString:url,options:'-c search_path='+ns});
    t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
    await pool.query(schema);
    await pool.query(reportSchema);
    await pool.query(`
      CREATE TABLE terminal_reports(job uuid NOT NULL);
      CREATE FUNCTION audit_terminal_report() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind='report' AND NEW.state='blocked' AND NEW.failure_reason='input_limit' AND
          (OLD.state<>'blocked' OR OLD.failure_reason IS DISTINCT FROM 'input_limit') THEN
          INSERT INTO terminal_reports VALUES(NEW.id);
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER terminal_report AFTER UPDATE OF state,failure_reason ON cr_jobs
        FOR EACH ROW EXECUTE FUNCTION audit_terminal_report();
    `);
    const db=new Ledger(pool);
    const m=await db.create('owner','Confirm approvals and possible waivers.','report',false);
    await db.receipt(m.owner,m.id,{name:'test.pdf',driveId:'receipt',sha256:'b'.repeat(64),size:10,mime:'application/pdf'});
    await db.finish(m.owner,m.id);
    const current=await db.owned(m.owner,m.id);
    const {rows:[file]}=await pool.query('UPDATE cr_files SET processed=true WHERE matter=$1 RETURNING id',[m.id]);
    await pool.query("UPDATE cr_jobs SET state='done' WHERE matter=$1 AND kind='extract'",[m.id]);
    const texts=new Map<string,string>(), verifiedRows:Finding[]=[];
    const count=mode==='covered batches'?2:mode==='oversized reconciliation'?3:1;
    const clause='Delivery is subject to the approval condition.';
    for(let n=1;n<=count;n++){
      const pageId=randomUUID();
      const text=mode==='indivisible finding'?'x'.repeat(48_001):
        clause+'\n'+'Supporting original contract context. '.repeat(710)+'End of the original page.';
      texts.set(pageId,text);
      const finding={...issue,title:'Approval finding '+n,sources:[{pageId,quote:text}]};
      verifiedRows.push(finding);
      await pool.query("INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) VALUES($1,$2,'test.pdf',$3,'pdf',$4,'{}')",
        [pageId,file.id,n,text]);
      await pool.query("INSERT INTO cr_jobs(id,matter,revision,kind,ref,state,result) VALUES($1,$2,$3,'verify',$4,'done',$5)",
        [randomUUID(),m.id,current.revision,'finding/'+n,finding]);
    }
    const jobId=randomUUID();
    await pool.query("INSERT INTO cr_jobs(id,matter,revision,kind,ref) VALUES($1,$2,$3,'report','preliminary')",
      [jobId,m.id,current.revision]);
    const ids=Array.from({length:count},(_,n)=>'F'+(n+1));
    const apiCalls:string[]=[], fullInput=new Map<string,string>();
    let sawGlobal=false,published=0;
    const reviews:{id:string;assessment:string;conflict:string|null;excerpts:Issue['citations']}[]=[];
    const fetchImpl:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body));
      const phase=body.response_format.json_schema.name;
      apiCalls.push(phase);
      const content=body.messages[1].content;
      assert.ok(Buffer.byteLength(content)<=48_000);
      assert.ok(Buffer.byteLength(body.messages[0].content)+Buffer.byteLength(content)<=48_000, 'composed request exceeds byte budget');
      const input=JSON.parse(content);
      if(phase==='counsel_finding_batch'){
        const found=(input.findings as Issue[]).map(f=>{
          assert.ok(!fullInput.has(f.id),'a completed batch must not be sent again');
          const citation=f.citations[0];
          fullInput.set(f.id,citation.quote);
          const review={id:f.id,assessment:'Delivery depends on resolution of linked approvals.',
            conflict:f.id==='F1'?'An operative waiver has not been confirmed.':null,
            excerpts:[{...citation,quote:mode==='covered batches'?clause:citation.quote}]};
          reviews.push(review);
          return review;
        });
        return completion({reviews:found});
      }
      assert.equal(mode,'covered batches','an oversized request must not reach the provider');
      assert.deepEqual(input.findings.map((f:Issue)=>f.id),ids);
      assert.deepEqual(input.reviews,reviews);
      sawGlobal=true;
      return response({...proposal,refs:ids,proposedClause:null},ids);
    };
    const unexpected=async()=>{throw Error('Unexpected work');};
    const runner=new Runner(db,{extract:async function*(){throw Error('Unexpected extraction');},review:unexpected,analyze:unexpected,
      verify:unexpected,notify:unexpected,publish:(m,checkpoint)=>publishReview(pool,env,m,
        (db,revision,settings)=>prepareBrief(db,revision,settings,fetchImpl,checkpoint),
        async(...args)=>{
          published++;
          assert.equal(args[2],m.owner);
          assert.equal(args[3],m.id);
          const amendments=args[5].find(d=>d.category==='draft')!;
          assert.match(await body(amendments.bytes),/RESERVED/);
        })});
    const queue:{id:string;lease:string}[]=[];
    const dispatch=new Dispatch(pool,runner,{TRIGGER_SECRET_KEY:'fixture',CLEO_TASK_SECRET:'s'.repeat(32)},async(_,init)=>{
      queue.push(JSON.parse(String(init?.body)).payload);
      return Response.json({id:'scheduled'});
    });
    let dispatches=0,lastLease='';
    for(let n=0;n<8;n++){
      await dispatch.tick();
      const next=queue.shift();
      if(!next)break;
      assert.equal(next.id,jobId);
      dispatches++;
      lastLease=next.lease;
      const before=apiCalls.length;
      await new Runner(db,runner.services).run(next.id,next.lease);
      assert.ok(apiCalls.length-before<=1,'one counsel model call per report lease');
    }
    const {rows:[report]}=await pool.query('SELECT state,failure_reason,result,checkpoint FROM cr_jobs WHERE id=$1',[jobId]);
    const {rows:originals}=await pool.query('SELECT id,content FROM cr_pages WHERE file_id=$1',[file.id]);
    assert.deepEqual(new Map(originals.map(p=>[p.id,p.content])),texts);
    assert.deepEqual((await pool.query("SELECT result FROM cr_jobs WHERE kind='verify' ORDER BY ref")).rows.map(r=>r.result),verifiedRows);
    if(mode==='indivisible finding'){
      assert.equal(dispatches,1);
      assert.deepEqual(apiCalls,[]);
      assert.equal(report.checkpoint,null);
    }else{
      assert.deepEqual([...fullInput.keys()],ids);
      assert.deepEqual([...fullInput.values()],[...texts.values()]);
      assert.equal(dispatches,3);
      assert.equal(apiCalls.length,3);
    }
    if(mode==='covered batches'){
      assert.equal(report.state,'done');
      assert.equal(report.failure_reason,null);
      assert.equal(published,1);
      assert.ok(sawGlobal);
      assert.equal((await pool.query('SELECT FROM cr_publications')).rowCount,1);
      assert.deepEqual((await pool.query('SELECT * FROM terminal_reports')).rows,[]);
    }else{
      if(mode==='oversized reconciliation')assert.equal(fitsRequest({reviews}),false);
      assert.equal(report.state,'blocked');
      assert.equal(report.failure_reason,'input_limit');
      assert.equal(report.result,null);
      assert.equal(published,0);
      assert.ok(!sawGlobal);
      assert.equal((await pool.query('SELECT FROM cr_publications')).rowCount,0);
      await pool.query("UPDATE cr_jobs SET due=now()-interval '1 hour' WHERE id=$1",[jobId]);
      await dispatch.tick();
      await runner.run(jobId,lastLease);
      await dispatch.tick();
      assert.deepEqual(queue,[]);
      assert.equal(apiCalls.length,mode==='indivisible finding'?0:3);
      assert.deepEqual((await pool.query('SELECT * FROM terminal_reports')).rows,[{job:jobId}]);
    }
  });
}
