import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {draftGaps} from '../src/draft-readiness.ts';
import {inspectDocx} from '../src/docx.ts';
import {hash,schema as intakeSchema} from '../src/intake/access.ts';
import {createDraftDocx} from '../src/draft-docx.ts';
import {digest} from '../src/handoff/history.ts';
import {Intake} from '../src/intake/index.ts';
import {Ledger,schema} from '../src/review/ledger.ts';
import {Review} from '../src/review/index.ts';
import {matterDraft} from '../src/review/matter-draft.ts';

test('Northstar: return unfinished commercial terms for repair, not signature blanks',()=>{
  const texts=['By: ___________________________', 'Name: [Signatory Name]', 'Date: [Date]',
    'All payments are due within [Number] days of the invoice date.',
    '[Insert Governing Law and Jurisdiction]', '[Insert Limitations of Liability]', '[Insert Warranties and Disclaimers]',
    'SECTION 3. [TBD]', 'The Customer may terminate on thirty days’ written notice.'];
  assert.deepEqual(draftGaps({title:'SaaS',blocks:texts.map(text=>({kind:'paragraph',text}))}),[4,5,6,7,8]);
});

test('private Drive draft requires a fresh turn, current review and active exact source, never a public download',
 {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const ns='draft_'+randomUUID().replaceAll('-','');
  const connectionString=process.env.INTAKE_TEST_DATABASE_URL;
  const root=new Pool({connectionString});
  await root.query('CREATE SCHEMA '+ns);
  const pool=new Pool({connectionString,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);await pool.query(schema);
  const db=new Ledger(pool,true),owner='client',room=randomUUID(),page=randomUUID();
  const intake=new Intake(db,{INTAKE_SECRET:randomUUID()});
  const review=Object.assign(Object.create(Review.prototype),{db,intake}) as Review;
  const {id}=await db.create(owner,'Compare consideration','start',false);
  const sha='a'.repeat(64);
  await db.receipt(owner,id,{name:'packet.zip',driveId:randomUUID(),mime:'application/zip',size:10,sha256:sha});
  await db.finish(owner,id);
  const m=await db.owned(owner,id);
  const quote='Available for grants, excluding P24';
  await pool.query("INSERT INTO intake_rooms(id,owner,matter,folder,provisioned,client_email) VALUES ($1,$2,$3,'folder',true,'client@example.com')",[room,owner,id]);
  await pool.query("INSERT INTO intake_receipts(id,room,name,mime,size,stage,sha256) VALUES(gen_random_uuid(),$1,'packet.zip','application/zip',10,'received',$2)",[room,sha]);
  await pool.query("INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) SELECT $1,id,'Exhibit 30',1,'word-text',$2,'{}' FROM cr_files WHERE matter=$3",[page,quote,id]);
  const context={channel:{channel:'imessage',isDirect:true,messageId:'request-1'}};
  const getToken=async()=>((await review.tool(owner,'review_evidence',{matter_id:id,recall_context:true,page_id:page},context)) as any).draft_token;
  const draft={title:'Schedule',blocks:[{kind:'paragraph',text:'Proposed total including entire allocation: 11,000,000.'}]};
  const input={draft,draft_token:await getToken(),sources:[{page_id:page,quote}]};
  let message='request-1',text='Draft the correction',writes=0;
  const names:string[]=[];
  intake.refresh=async()=>({files:1,added:0,unsupported:0});
  const history={latest:async()=>({id:message,text,direction:'inbound' as const,createdAt:new Date().toISOString()})};
  const run=(i:Record<string,unknown>=input,proof=context)=>matterDraft(intake,history,m,i,proof,async(_,__,who,matter,revision,files,guard,check)=>{
    assert.equal(who,owner);assert.equal(matter,id);assert.equal(revision,m.revision);assert.ok(guard&&check);
    const q=await pool.connect();try{assert.ok(await check(q));}finally{q.release();}
    assert.equal(files[0].category,'draft');
    const expected=(i.draft as typeof draft).blocks[0].text;
    assert.equal((await inspectDocx(files[0].bytes)).paragraphs.at(-1)?.text,expected);
    names.push(files[0].name);
    writes++;
  });
  assert.equal((await run()).status,'refresh_draft');
  await pool.query("INSERT INTO cr_jobs(id,matter,revision,kind,ref,state) VALUES(gen_random_uuid(),$1,$2,'report','preliminary','done')",[id,m.revision]);
  // A stale or migrated report row alone does not establish source coverage.
  assert.equal((await run()).status,'refresh_draft');
  await pool.query('UPDATE cr_files SET processed=true WHERE matter=$1',[id]);
  await pool.query("UPDATE cr_jobs SET state='done' WHERE matter=$1 AND kind='extract'",[id]);
  await assert.rejects(review.tool('other','review_evidence',{matter_id:id,recall_context:true},context));
  assert.equal((await run(input,{channel:{...context.channel,isDirect:false}})).status,'refresh_draft');
  assert.equal((await run({...input,sources:[{page_id:page,quote:'This is a different quote'}]})).status,'refresh_draft');
  assert.equal((await run({...input,draft:{...draft,blocks:[{kind:'paragraph',text:'[Insert liability cap]'}]}})).status,'revise_draft');
  await db.finish(owner,id,'Use the proposed replacement only','turn-b',undefined,true,'draft');
  assert.equal((await run()).status,'refresh_draft');
  input.draft_token=await getToken();
  message='cancel';
  assert.equal((await run()).status,'refresh_draft');
  message='request-1';
  await pool.query("UPDATE intake_receipts SET stage='discarded'");
  assert.equal((await run()).status,'refresh_draft');
  await pool.query("UPDATE intake_receipts SET stage='received'");
  const refresh=intake.refresh;
  intake.refresh=async()=>{
    await pool.query("UPDATE intake_receipts SET stage='missing'");
    return {files:1,added:0,unsupported:0};
  };
  assert.equal((await run()).status,'refresh_draft');
  intake.refresh=refresh;
  await pool.query("UPDATE intake_receipts SET stage='received'");
  assert.equal(writes,0);
  assert.equal((await run({...input,skip_drive:true})).status,'drive_destination_conflict');
  assert.equal((await run(input,{channel:{...context.channel,inboundText:"Don't save this to Drive."}} as typeof context)).status,'drive_destination_conflict');
  text='Please keep this out of Drive.';
  assert.equal((await run()).status,'drive_destination_conflict');
  text='';
  assert.equal((await run()).status,'refresh_draft');
  text='Draft the correction';
  assert.equal(writes,0);
  const result=await run();
  assert.equal(result.status,'published_draft');assert.ok(!('download_url' in result));
  assert.equal(writes,1);
  assert.equal((await run()).status,'published_draft');
  const revised={...draft,blocks:[{kind:'paragraph',text:'Proposed total including entire allocation: 12,000,000.'}]};
  assert.equal((await run({...input,draft:revised})).status,'published_draft');
  assert.equal(names[0],names[1]);
  assert.notEqual(names[1],names[2]);
  const {bytes}=await createDraftDocx(draft);
  const legacy='Requested draft v'+m.revision+' - '+digest(message).slice(0,16)+'.docx';
  await pool.query("INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'draft','drafts',true)",[room]);
  await pool.query(`INSERT INTO intake_outputs(id,room,version,name,size,folder,drive_id,sha256)
    VALUES(gen_random_uuid(),$1,$2,$3,$4,'drafts','legacy',$5)`,[room,m.revision,legacy,bytes.length,hash(bytes)]);
  assert.equal((await run()).status,'published_draft');
  assert.equal(names[3],legacy);
  await pool.query("INSERT INTO drive_grants(id,room,email,expires) VALUES(gen_random_uuid(),$1,'another@example.com',NULL)",[room]);
  assert.equal((await run()).status,'refresh_draft');
  assert.equal(writes,4);
});
