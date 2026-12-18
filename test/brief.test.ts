import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import JSZip from 'jszip';
import { synthesize } from '../src/brief/synthesis.ts';
import { prepareBrief } from '../src/brief/index.ts';
import { inspectDocx } from '../src/docx.ts';
import { schema,type Matter } from '../src/review/ledger.ts';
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
function response(item=proposal){
  return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({items:[item]})}}]});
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
    return response(item);
  });
  assert.deepEqual(used,answers.slice(2));
  assert.match(result.scope,/5 of 7 client responses/);
  assert.match(result.scope,/only partially checked/);
  assert.equal(result.items[0].proposedClause,item.proposedClause);
  const held=await synthesize(matter,findings,env,async()=>response({...item,
    proposedClause:'Deliver thirty (30) shares within 30 calendar days.'}));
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
