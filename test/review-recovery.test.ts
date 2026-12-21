import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {clientContext,Investigator,VerificationProgress,type Finding,type Note} from '../src/investigation/index.ts';
import {IncompleteInvestigation,fitsRequest,record,request,sentence} from '../src/investigation/structured.ts';
import {schema as intakeSchema} from '../src/intake/access.ts';
import {Dispatch} from '../src/review/dispatch.ts';
import {Review} from '../src/review/index.ts';
import {Ledger,roles,schema} from '../src/review/ledger.ts';
import {Runner} from '../src/review/runner.ts';
import {reviewSections} from '../src/review/sections.ts';

const database=process.env.INTAKE_TEST_DATABASE_URL;

test('completed envelopes cannot promote length stops, partial text, tool calls or empty output',async()=>{
  const normal={role:'assistant',content:'{"value":"complete"}'};
  for(const [finish,message,reason] of [
    ['length',normal,'length'],
    ['length',{role:'assistant',content:'{"value":'},'length'],
    ['length',{role:'assistant',tool_calls:[{id:'unexpected'}]},'length'],
    ['stop',{role:'assistant',content:'',tool_calls:[{id:'unexpected'}]},'invalid'],
    ['stop',{role:'assistant',content:''},'invalid'],
    ['stop',{role:'assistant',content:'{"value":'},'invalid'],
  ] as const){
    const fetchImpl=async()=>Response.json({status:'completed',choices:[{finish_reason:finish,message}]});
    await assert.rejects(request(fetchImpl,'fixture','worker','recovery',record({value:sentence}),'',{}),
      (error:unknown)=>error instanceof IncompleteInvestigation&&error.reason===reason);
  }
  const fetchImpl=async()=>Response.json({status:'completed',choices:[{finish_reason:'stop',message:normal}]});
  assert.deepEqual(await request(fetchImpl,'fixture','worker','recovery',record({value:sentence}),'',{}),{value:'complete'});
});

test('boundaries preserve text, Unicode, and every source character',()=>{
  const raw='First clause\r\n'+('🙂'.repeat(2200)+'\n\nLater exception\n').repeat(3)+'\r\nLast qualifier';
  const sections=reviewSections(raw);
  assert.ok(sections.length>1);
  assert.equal(sections.map(s=>s.text).join(''),raw);
  assert.ok(sections.every(s=>s.text.isWellFormed()&&s.end-s.start<=4000));
});

test('complete length stops count only after exact page coverage and grounded evidence',async()=>{
  const text='The buyer must deliver the signed transfer.';
  let stops=0;
  for(const [pageId,quote,accepted] of [['one',text,true],['foreign',text,false],['one','Invented quote',false],
    ['one','The buyer must deliver',false]] as const){
    const worker=new Investigator({KEIKI_WORKER_KEY:'fixture',KEIKI_PAGE_AGENT:'worker'},async()=>Response.json({
      choices:[{finish_reason:'length',message:{role:'assistant',content:JSON.stringify({
        notes:[{pageId,summary:'Deliver signed transfer',quotes:[quote],issues:[]}],
      })}}],
    }));
    const job=worker.review({objective:'Check transfer',pages:[{id:'one',name:'draft',page:1,text}],
      acceptedLength:async()=>{stops++;}});
    if(accepted)assert.equal((await job)[0].quotes[0],text);
    else await assert.rejects(job,(e:unknown)=>e instanceof IncompleteInvestigation&&e.reason==='length');
  }
  assert.equal(stops,1);
});

test('oversized verification resumes exact UTF-8 evidence slices and cannot overlook a contrary batch',async()=>{
  const quote='Written acceptance is required for delivery.';
  const later='The later amendment removes the acceptance requirement.';
  const pages=[
    {id:'base',name:'Agreement',page:1,text:'🧾'.repeat(1999)+quote+'🧾'.repeat(10300)},
    {id:'later',name:'Amendment',page:1,text:'Ω'.repeat(18500)+later},
  ];
  const candidate:Finding={title:'Acceptance is required',priority:'high',consequence:'Acceptance controls delivery.',
    counterpoint:'An amendment might supersede this term.',action:'Check delivery.',sources:[{pageId:'base',quote}]};
  let state:unknown,accepted=0,attemptCalls=0,recovered:Finding|undefined;
  const history=new Set<string>(),literal=new Map<string,string>();
  const response=(value:unknown,length=false)=>Response.json({choices:[{finish_reason:length?'length':'stop',
    message:{role:'assistant',content:JSON.stringify(value)}}]});
  const worker=new Investigator({KEIKI_WORKER_KEY:'fixture',KEIKI_REVIEW_AGENT:'worker'},async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    const content=body.messages[1].content;
    assert.ok(Buffer.byteLength(content)<=48000);
    attemptCalls++;
    const input=JSON.parse(content),name=body.response_format.json_schema.name;
    const key=name+':'+JSON.stringify(input.pages?.map((p:{sliceId:string})=>p.sliceId));
    assert.ok(!history.has(key),'checkpointed calls may not repeat');
    history.add(key);
    const checked=(citations:Finding['sources'])=>citations.map(c=>({...c,verdict:'accurate'}));
    if(name==='independent_verification_batch'){
      const observed=[];
      for(const p of input.pages){
        literal.set(p.id,(literal.get(p.id)??'')+p.text);
        if(p.id==='base'&&p.text.includes(quote))observed.push({conclusion:'Acceptance required',limitation:'Unless amended',
          sources:candidate.sources,calculations:[]});
      }
      return response({observations:observed,gaps:observed.length?[]:['No independent observation in this batch.'],
        covered:input.pages.map((p:{sliceId:string})=>p.sliceId)},true);
    }
    if(name==='challenge_verification_batch'){
      const conflict=input.pages.some((p:{text:string})=>p.text.includes(later));
      return response({covered:input.pages.map((p:{sliceId:string})=>p.sliceId),citations:checked(input.candidate.sources),
        concern:conflict?later:null,question:null});
    }
    assert.equal(name,'reconcile_verification_batches');
    assert.ok(input.reviews.some((r:{concern:string})=>r.concern===later));
    return response({citations:checked(candidate.sources),agreement:'supported',assumptions:'explicit',arithmetic:'none',
      concern:null,question:null});
  });
  let resumed=0;
  for(let i=0;i<20&&!recovered;i++){
    attemptCalls=0;
    try{
      recovered=await worker.verify({objective:'Check delivery',finding:candidate,pages,
        acceptedLength:async()=>{accepted++;},checkpoint:{load:()=>state,save:async value=>{state=structuredClone(value);}}});
    }catch(error){if(!(error instanceof VerificationProgress))throw error;resumed++;}
    assert.ok(attemptCalls<=2);
  }
  assert.ok(recovered&&resumed>0&&accepted>1);
  assert.equal(recovered.verified,false);
  assert.ok(recovered.counterpoint.includes(later));
  assert.deepEqual(recovered.sources,candidate.sources);
  assert.deepEqual([...literal.values()],pages.map(p=>p.text));
});

test('specialist checks reject missing, duplicate and foreign coverage IDs even with stop',async()=>{
  for(const covered of [[],['one','one'],['one','other'],['two','one']]){
    const worker=new Investigator({KEIKI_WORKER_KEY:'fixture',KEIKI_REVIEW_AGENT:'worker'},async()=>Response.json({
      choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({findings:[],covered})}}],
    }));
    const result=worker.analyze({objective:'Check conditions',role:'finance',requiredPageIds:['one','two'],answers:[],
      notes:['one','two'].map(pageId=>({pageId,summary:'One condition',quotes:['Supply receipt'],issues:[]}))});
    if(covered[0]==='two')assert.deepEqual(await result,[]);
    else await assert.rejects(result,IncompleteInvestigation);
  }
});

test('checkpoints survive runner reload and length stops without duplicate publication', {skip:!database},async t=>{
  const root=new pg.Pool({connectionString:database});
  const ns='pipeline_'+randomUUID().replaceAll('-','');
  await root.query('CREATE SCHEMA '+ns);
  const pool=new pg.Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);
  await pool.query(schema);
  const db=new Ledger(pool);
  const m=await db.create('owner','Check the packet','original',false);
  await db.receipt(m.owner,m.id,{name:'test.pdf',driveId:'receipt',sha256:'a'.repeat(64),size:10,mime:'application/pdf'});
  await db.finish(m.owner,m.id);
  const long='A long but ordinary provision. '.repeat(350)+'End qualifier';
  const attempts:string[]=[];
  let published=0,verificationCalls=0;
  const services:Runner['services']={
    extract:async function*(){
      for(const [page,text] of [long,'Payment due on signature.','Amendment changes payment.'].entries())
        yield {page:page+1,text,kind:'pdf',path:'test.pdf'};
    },
    review:async({pages})=>pages.map(p=>{
      attempts.push(p.text);
      return {pageId:p.id,summary:'Read source',quotes:[p.text.slice(0,30)],issues:[]};
    }),
    analyze:async({role,notes,requiredPageIds})=>{
      if(role==='finance'&&requiredPageIds!.length>1)throw new IncompleteInvestigation('length');
      const last=notes.find(n=>n.quotes[0]==='Amendment changes payment.');
      return role==='finance'&&requiredPageIds!.includes(last?.pageId??'')?[{
        title:'Changed payment',consequence:'conditional',counterpoint:'possible change',action:'confirm',priority:'high',
        sources:[{pageId:last!.pageId,quote:last!.quotes[0]}],
      }]:[];
    },
    verify:async({finding,checkpoint,pages})=>{
      verificationCalls++;
      assert.ok(pages.some(p=>p.text==='Amendment changes payment.'));
      if(verificationCalls===1){
        assert.equal(checkpoint?.load(),undefined);
        await checkpoint!.save({validated:true});
        throw new VerificationProgress();
      }
      assert.deepEqual(checkpoint?.load(),{validated:true});
      if(verificationCalls===2)throw new IncompleteInvestigation('length');
      return {...finding,verified:true};
    },
    notify:async()=>{throw Error('Live sends disabled');},
    publish:async()=>{published++;return {summary:'summary',lawyerBrief:'brief'};},
  };
  for(let i=0;i<60;i++){
    const {rows:[job]}=await pool.query(`UPDATE cr_jobs SET lease=gen_random_uuid(),due=now()
      WHERE id=(SELECT id FROM cr_jobs WHERE state='pending' ORDER BY created,id LIMIT 1) RETURNING id,lease`);
    if(!job)break;
    await new Runner(db,services).run(job.id,job.lease);
    await new Runner(db,services).run(job.id,job.lease);
  }
  assert.deepEqual(attempts.filter(x=>x.length>40).sort(),reviewSections(long).map(s=>s.text).sort());
  assert.equal(published,1);
  assert.equal(verificationCalls,3);
  assert.equal((await pool.query('SELECT count(note)::int AS n FROM cr_pages')).rows[0].n,3);
  const {rows:[audit]}=await pool.query(`SELECT sum(length_stops)::int AS stops,
    sum(jsonb_array_length(coalesce(result->'covered','[]')))::int AS covered FROM cr_jobs`);
  assert.equal(audit.stops,3);
  assert.equal(audit.covered,roles.length*3);
});

test('persisted identifying quotes route both windows and recovered split jobs within the same matter', {skip:!database},async t=>{
  const root=new pg.Pool({connectionString:database});
  const ns='routes_'+randomUUID().replaceAll('-','');
  await root.query('CREATE SCHEMA '+ns);
  const pool=new pg.Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);
  await pool.query(schema);
  const db=new Ledger(pool);
  async function seed(owner:string, quotes:string[]) {
    const m=await db.create(owner,'Anything worrying here?',randomUUID(),false);
    await pool.query('UPDATE cr_matters SET sealed=true,revision=1 WHERE id=$1',[m.id]);
    const file=randomUUID();
    await pool.query('INSERT INTO cr_files(id,matter,receipt,digest,processed) VALUES($1,$2,$3,$4,true)',[file,m.id,{},'a'.repeat(64)]);
    for (const [index,quote] of quotes.entries()) {
      const id=randomUUID();
      await pool.query(`INSERT INTO cr_pages(id,file_id,path,page,kind,content,note)
        VALUES($1,$2,'test.pdf',$3,'pdf',$4,$5)`,[id,file,index+1,quote,{pageId:id,summary:'Read',quotes:[quote],issues:[]}]);
    }
    return {...m,sealed:true,revision:1};
  }
  // The final eight-page window has seven required pages. Its three supplemental
  // slots (and the split jobs' two each) must not reach the first-page title.
  const packet=['Mutual NDA',...Array.from({length:14},(_,i)=>'Confidentiality provision '+(i+2)+'.')];
  const secondHeading='Simple Agreement for Future Equity';
  const competingPacket=[...packet.slice(0,8),secondHeading,...packet.slice(9)];
  const single=await seed('owner',packet);
  const competing=await seed('owner',competingPacket);
  await seed('other owner',['Simple Agreement for Future Tokens','PRIVATE OTHER MATTER']);
  const calls:Parameters<Runner['services']['analyze']>[0][]=[];
  const unexpected=async()=>{throw Error('Unexpected non-fixture operation');};
  const services:Runner['services']={
    extract:async function*(){throw Error('Unexpected extraction');},review:unexpected,notify:unexpected,verify:unexpected,
    analyze:async input=>{
      calls.push(input);
      if(input.requiredPageIds!.length===7)throw new IncompleteInvestigation('length');
      return [];
    },
  };
  const job=(m:typeof single,ref:string)=>({id:randomUUID(),matter:m.id,revision:m.revision,
    kind:'analyze',ref,attempts:1,lease:randomUUID()});
  for (const m of [single,competing]) {
    const earlier=calls.length;
    await new Runner(db,services).prepare(job(m,'transaction/0/8'),m);
    const later=await new Runner(db,services).prepare(job(m,'transaction/8/8'),m);
    await db.tx(q=>later(q,m));
    const {rows}=await pool.query("SELECT * FROM cr_jobs WHERE matter=$1 AND kind='analyze' ORDER BY ref",[m.id]);
    assert.deepEqual(rows.map(row=>row.ref),['transaction/11/4','transaction/8/3']);
    for (const child of rows) await new Runner(db,services).prepare(child,m);
    const scoped=calls.slice(earlier);
    assert.equal(scoped.length,4);
    assert.equal(new Set(scoped.map(call=>call.preparedGuidance)).size,1);
    assert.match(scoped[0].preparedGuidance!, m===single ? /Workflow reference \(mike-nda-review\)/ : /intended instrument is ambiguous/);
    assert.ok(scoped.every(call=>!JSON.stringify(call).includes('PRIVATE OTHER MATTER')));
    assert.ok(!scoped[0].notes.some(note=>note.quotes.includes(secondHeading)), 'second-window title is outside the first payload');
    const requiredQuotes=(call:typeof scoped[number])=>call.notes
      .filter(note=>call.requiredPageIds!.includes(note.pageId)).flatMap(note=>note.quotes);
    const expected=(m===single ? packet : competingPacket).slice(8).sort();
    assert.deepEqual(requiredQuotes(scoped[1]).sort(),expected);
    assert.deepEqual(scoped.slice(2).flatMap(requiredQuotes).sort(),expected);
    for (const call of scoped.slice(1)) {
      assert.ok(!call.notes.some(note=>note.quotes.includes('Mutual NDA')), 'first-window title is outside this payload');
    }
  }
});

test('evidence and context continuations stay inside the owned matter and expose revisions', {skip:!database},async t=>{
  const root=new pg.Pool({connectionString:database});
  const ns='recall_'+randomUUID().replaceAll('-','');
  await root.query('CREATE SCHEMA '+ns);
  const pool=new pg.Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);
  await pool.query(schema);
  const db=new Ledger(pool,true);
  const a=await db.create('one','Original request','a',false);
  const b=await db.create('two','Other request','b',false);
  const review=Object.assign(Object.create(Review.prototype) as Review,{db});
  const call=(i:Record<string,unknown>,owner=a.owner)=>review.tool(owner,'review_evidence',{matter_id:a.id,...i});
  const page=randomUUID(),file=randomUUID();
  const original='🙂'.repeat(8010)+'\nPreserve this unchanged clause.';
  await pool.query('INSERT INTO cr_files(id,matter,receipt,digest,processed) VALUES($1,$2,$3,$4,true)',[file,a.id,{},'a'.repeat(64)]);
  await pool.query(`INSERT INTO cr_pages(id,file_id,path,page,kind,content)
    VALUES($1,$2,'amendment.docx',1,'word-text',$3)`,[page,file,original]);
  const first=await call({page_id:page});
  const pages=[first];
  let pageCursor=first.next_offset;
  while(pageCursor!==null){
    pages.push(await call({page_id:page,offset:pageCursor}));
    assert.ok(pages.length<10,'pagination must make bounded progress');
    pageCursor=pages.at(-1)!.next_offset;
  }
  assert.equal(first.next_offset,8000);
  assert.equal(pages.at(-1)!.next_offset,null);
  assert.equal(pages.map(page=>page.evidence[0].excerpt).join(''),original);
  assert.equal(pages.at(-1)!.evidence[0].digest,'a'.repeat(64));
  await pool.query('UPDATE cr_pages SET content=$2 WHERE id=$1',[page,'x'.repeat(1_008_000)+'Tail clause.']);
  const near=await call({page_id:page,offset:1_000_000});
  assert.equal(near.next_offset,1_008_000);
  assert.equal((await call({page_id:page,offset:near.next_offset})).evidence[0].excerpt,'Tail clause.');
  assert.equal((await call({matter_id:b.id,page_id:page},b.owner)).source_status,'unavailable');
  await assert.rejects(call({page_id:page},b.owner));
  await assert.rejects(call({page_id:page,offset:-1}));
  for(const cursor of [{decision_offset:-1},{draft_offset:0.1},{preference_offset:'1'},
    {decision_offset:0,preference_offset:0},{page_id:page,draft_offset:0},{offset:0,decision_offset:0}]){
    await assert.rejects(call({recall_context:true,...cursor}));
  }
  const room=randomUUID();
  await pool.query(`INSERT INTO intake_rooms(id,owner,matter,folder) VALUES($1,$2,$3,'room')`,[room,a.owner,a.id]);
  await pool.query(`INSERT INTO intake_sections(room,category,folder,ready) VALUES($1,'draft','drafts',true)`,[room]);
  const publishVersion=async (v:number)=>{
    await pool.query(`INSERT INTO intake_outputs(id,room,version,name,size,folder,drive_id,sha256,revision,published,created)
      VALUES($1,$2,$3,$4,10,'drafts',$5,'digest','pin',true,make_timestamp(2026,1,$3,0,0,0))`,
      [randomUUID(),room,v,'draft v'+v+'.docx','drive-'+v]);
  };
  for(let v=1;v<=9;v++)await publishVersion(v);
  for(let n=1;n<=5;n++)await db.finish(a.owner,a.id,'Decision '+n,'d'+n);
  const context=await call({recall_context:true});
  assert.deepEqual(context.client_decisions,['Decision 1','Decision 2','Decision 3','Decision 4']);
  const cursor={recall_context:true,context_snapshot:context.context_snapshot};
  await assert.rejects(call({recall_context:true,decision_offset:0}));
  await assert.rejects(call({...cursor,decision_offset:0,context_snapshot:'bad'}));
  const remaining=await call({...cursor,decision_offset:context.next_decision_offset});
  assert.deepEqual(remaining.client_decisions,['Decision 5']);
  const older=await call({...cursor,draft_offset:context.next_draft_offset});
  assert.deepEqual([...context.draft_versions,...older.draft_versions].map(d=>d.version),[9,8,7,6,5,4,3,2,1]);
  assert.equal(older.revision,context.revision);
  await db.finish(a.owner,a.id,'A later correction','later');
  assert.equal((await call({...cursor,decision_offset:4})).context_status,'restart');
  const refreshed=await call({recall_context:true});
  assert.equal(refreshed.revision,context.revision+1);
  assert.deepEqual((await call({...cursor,context_snapshot:refreshed.context_snapshot,decision_offset:4})).client_decisions,
    ['Decision 5','A later correction']);
  assert.equal((await call({...cursor,matter_id:b.id,draft_offset:0},b.owner)).context_status,'restart');
  assert.deepEqual((await call({matter_id:b.id,recall_context:true},b.owner)).draft_versions,[]);

  const rememberStyle=(id:string)=>db.finish(a.owner,a.id,id,id,undefined,true,'draft');
  for(let n=0;n<9;n++)await rememberStyle('Style '+n);
  const styles=await call({recall_context:true});
  await rememberStyle('Newer style');
  const moved=await call({recall_context:true,preference_offset:styles.next_preference_offset,context_snapshot:styles.context_snapshot});
  assert.equal(moved.context_status,'restart');
  assert.equal(moved.revision,styles.revision);
  const beforeDraft=await call({recall_context:true});
  await publishVersion(10);
  const draftMoved=await call({recall_context:true,draft_offset:beforeDraft.next_draft_offset,context_snapshot:beforeDraft.context_snapshot});
  assert.equal(draftMoved.context_status,'restart');
  assert.equal(draftMoved.revision,beforeDraft.revision);

  // Commit a new factual answer, preference, file version and source change
  // after the transaction first reads the owned matter, but before its other reads.
  const reader=new Ledger(pool);
  const originalOwned=reader.owned.bind(reader);
  let race=true;
  reader.owned=async(...args)=>{
    const old=await originalOwned(...args);
    if(race){
      race=false;
      await db.finish(a.owner,a.id,'Concurrent decision','decision/parallel');
      await rememberStyle('Concurrent style');
      await publishVersion(11);
      await pool.query('UPDATE cr_pages SET content=$2 WHERE id=$1',[page,'Replacement in concurrent transaction']);
    }
    return old;
  };
  review.db=reader;
  const consistent=await call({recall_context:true,page_id:page,offset:1_008_000});
  assert.equal(consistent.revision,beforeDraft.revision);
  assert.equal(consistent.evidence[0].excerpt,'Tail clause.');
  assert.equal(consistent.output_preferences[0].text,'Newer style');
  assert.ok(!consistent.recent_client_messages.some((row:{text:string})=>row.text==='Concurrent decision'));
  assert.equal(consistent.draft_versions[0].version,10);
  const latest=await call({recall_context:true,page_id:page});
  assert.equal(latest.revision,consistent.revision+1);
  assert.equal(latest.evidence[0].excerpt,'Replacement in concurrent transaction');
  assert.equal(latest.output_preferences[0].text,'Concurrent style');
  assert.equal(latest.draft_versions[0].version,11);
  assert.notEqual(latest.context_snapshot,consistent.context_snapshot);
});

for(const mode of ['indivisible citation','oversized reconciliation'] as const){
  test(`${mode} blocks once without losing or publishing required evidence`,{skip:!database},async t=>{
    const root=new pg.Pool({connectionString:database});
    const ns='overflow_'+randomUUID().replaceAll('-','');
    await root.query('CREATE SCHEMA '+ns);
    const pool=new pg.Pool({connectionString:database,options:'-c search_path='+ns});
    t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
    await pool.query(schema);
    await pool.query(`
      CREATE TABLE terminal_inputs(job uuid NOT NULL);
      CREATE FUNCTION audit_terminal_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.state='blocked' AND NEW.failure_reason='input_limit' AND
          (OLD.state<>'blocked' OR OLD.failure_reason IS DISTINCT FROM 'input_limit') THEN
          INSERT INTO terminal_inputs VALUES(NEW.id);
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER terminal_input AFTER UPDATE OF state,failure_reason ON cr_jobs
        FOR EACH ROW EXECUTE FUNCTION audit_terminal_inputs();
    `);
    const db=new Ledger(pool);
    const m=await db.create('owner','Check when delivery becomes due.','start',false);
    await db.receipt(m.owner,m.id,{name:'test.pdf',driveId:'receipt',sha256:'b'.repeat(64),size:10,mime:'application/pdf'});
    await db.finish(m.owner,m.id);
    const current=await db.owned(m.owner,m.id);
    const {rows:[file]}=await pool.query('UPDATE cr_files SET processed=true WHERE matter=$1 RETURNING id',[m.id]);
    await pool.query("UPDATE cr_jobs SET state='done' WHERE matter=$1 AND kind='extract'",[m.id]);
    const pages=new Map<string,string>(), citations:Finding['sources']=[];
    for(let n=1;n<=(mode==='indivisible citation'?1:3);n++){
      const pageId=randomUUID();
      const term=`Approval ${n} is required before delivery.`;
      const text=mode==='indivisible citation'?'Indivisible obligation: '+'x'.repeat(48_001)+'.':
        term+'\n'+'Supporting contract context. '.repeat(880)+'End of the original page.';
      pages.set(pageId,text);
      citations.push({pageId,quote:mode==='indivisible citation'?text:term});
      await pool.query("INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) VALUES($1,$2,'test.pdf',$3,'pdf',$4,$5)",
        [pageId,file.id,n,text,{pageId,summary:term,quotes:[citations.at(-1)!.quote],issues:[]}]);
    }
    const candidate:Finding={title:'Delivery approval',priority:'high',consequence:'Approval controls delivery.',
      counterpoint:'Confirm approvals are in force.',action:'Check delivery.',sources:citations,verified:false};
    assert.equal(fitsRequest(candidate),mode==='oversized reconciliation');
    const jobId=randomUUID();
    await pool.query("INSERT INTO cr_jobs(id,matter,revision,kind,ref,result) VALUES($1,$2,$3,'verify','overflow-case',$4)",
      [jobId,m.id,current.revision,candidate]);

    const blindPages=new Map<string,string>(),challenged:Finding['sources']=[];
    const observations:{conclusion:string;limitation:string;sources:Finding['sources']}[]=[];
    const networkCalls:string[]=[];
    const worker=new Investigator({KEIKI_WORKER_KEY:'fixture',KEIKI_REVIEW_AGENT:'worker'},async(_,init)=>{
      const body=JSON.parse(String(init?.body));
      const phase=body.response_format.json_schema.name;
      networkCalls.push(phase);
      const content=body.messages[1].content;
      assert.ok(Buffer.byteLength(content)<=48000);
      const input=JSON.parse(content);
      const batch=input.pages as {id:string;text:string;sliceId:string}[];
      let output:unknown;
      if(phase==='independent_verification_batch'){
        const found=batch.map(p=>{
          assert.ok(!blindPages.has(p.id),'do not reread a completed independent batch');
          blindPages.set(p.id,p.text);
          const observation={conclusion:'Delivery is conditional.',limitation:'Check the remaining approvals.',
            sources:[{pageId:p.id,quote:p.text}]};
          observations.push(observation);
          return {...observation,calculations:[]};
        });
        output={covered:batch.map(p=>p.sliceId),observations:found,gaps:[]};
      }else{
        assert.equal(phase,'challenge_verification_batch','oversized final reconciliation must never reach Keiki');
        const sources=input.candidate.sources as Finding['sources'];
        challenged.push(...sources);
        output={covered:batch.map(p=>p.sliceId),citations:sources.map(s=>({...s,verdict:'accurate'})),concern:null,question:null};
      }
      return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(output)}}]});
    });
    const unexpected=async()=>{throw Error('Unexpected nonverification work');};
    let published=0,notified=0;
    const runner=new Runner(db,{extract:async function*(){throw Error('Unexpected extraction');},review:unexpected,analyze:unexpected,
      verify:input=>worker.verify(input),publish:async()=>{published++;return {summary:'unexpected',lawyerBrief:'unexpected'};},
      notify:async()=>{notified++;return 'queued';}});
    const scheduled:{id:string;lease:string}[]=[];
    const dispatch=new Dispatch(pool,runner,{TRIGGER_SECRET_KEY:'fixture',CLEO_TASK_SECRET:'s'.repeat(32)},async(_,init)=>{
      scheduled.push(JSON.parse(String(init?.body)).payload);
      return Response.json({id:'scheduled'});
    });
    let dispatched=0,lastLease='';
    for(let pass=0;pass<8;pass++){
      await dispatch.tick();
      const next=scheduled.shift();
      if(!next)break;
      assert.equal(next.id,jobId);
      dispatched++;
      lastLease=next.lease;
      const before=networkCalls.length;
      await runner.run(next.id,next.lease);
      assert.ok(networkCalls.length-before<=2);
    }
    assert.ok(lastLease);
    const {rows:[terminal]}=await pool.query('SELECT state,failure_reason,result,checkpoint,length_stops FROM cr_jobs WHERE id=$1',[jobId]);
    assert.equal(terminal.state,'blocked');
    assert.equal(terminal.failure_reason,'input_limit');
    assert.deepEqual(terminal.result,candidate,'keep the original unverified candidate and every required citation');
    assert.equal(terminal.length_stops,0);
    const {rows:stored}=await pool.query('SELECT id,content FROM cr_pages WHERE file_id=$1',[file.id]);
    assert.deepEqual(new Map(stored.map(p=>[p.id,p.content])),pages);
    if(mode==='indivisible citation'){
      assert.equal(dispatched,1);
      assert.deepEqual(networkCalls,[]);
      assert.equal(terminal.checkpoint,null);
    }else{
      assert.equal(dispatched,3);
      assert.equal(networkCalls.length,6);
      assert.deepEqual(blindPages,pages);
      assert.deepEqual(challenged,citations);
      assert.equal(fitsRequest({observations}),false,'grounded observations alone exceed the final request limit');
      assert.deepEqual(Object.keys(terminal.checkpoint.blind.steps).sort(),
        ['challenge/0','challenge/1','challenge/2','read/0','read/1','read/2']);
    }
    const completedCalls=networkCalls.length;
    // Let the same job age past its normal next due time and also replay the
    // last callback. Neither route may reserve, execute or publish it again.
    await pool.query("UPDATE cr_jobs SET due=now()-interval '1 hour' WHERE id=$1",[jobId]);
    await dispatch.tick();
    await runner.run(jobId,lastLease);
    await dispatch.tick();
    assert.deepEqual(scheduled,[]);
    assert.equal(networkCalls.length,completedCalls);
    assert.deepEqual((await pool.query('SELECT * FROM terminal_inputs')).rows,[{job:jobId}]);
    assert.deepEqual((await pool.query("SELECT kind FROM cr_jobs WHERE kind IN ('verify','report','notice') AND state='done'")).rows,[]);
    assert.deepEqual((await pool.query("SELECT id FROM cr_jobs WHERE kind IN ('report','notice')")).rows,[]);
    assert.equal(published,0);
    assert.equal(notified,0);
  });
}

test('singleton analysis notes partition losslessly and terminal input_limit does not retry', {skip:!database},async t=>{
  for(const mode of ['splittable note','terminal input_limit'] as const){
    const root=new pg.Pool({connectionString:database});
    const ns='analysis_'+randomUUID().replaceAll('-','');
    await root.query('CREATE SCHEMA '+ns);
    const pool=new pg.Pool({connectionString:database,options:'-c search_path='+ns});
    t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
    await pool.query(intakeSchema);await pool.query(schema);
    const db=new Ledger(pool);
    const owner='owner',objective='Check every payment condition';
    const m=await db.create(owner,objective,mode,false);
    const file={driveId:randomUUID(),name:'agreement.pdf',size:10,mime:'application/pdf',sha256:'a'.repeat(64)};
    await db.receipt(owner,m.id,file);await db.finish(owner,m.id);
    const matter=await db.owned(owner,m.id);
    const pageId=randomUUID();
    const note=mode==='splittable note'?{pageId,summary:'Summary: '+('S'.repeat(24_000))+' final qualifier.',
      quotes:['Payment condition: '+('Q'.repeat(24_000))+' signed approval required.'],
      issues:['Issue: '+('I'.repeat(24_000))+' exception remains unresolved.']}
      :{pageId,summary:'A concise payment summary.',quotes:['Payment condition applies.'],issues:[]};
    const {rows:[source]}=await pool.query('SELECT id FROM cr_files WHERE matter=$1',[m.id]);
    await pool.query('INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) VALUES($1,$2,$3,1,$4,$5,$6)',
      [pageId,source.id,file.name,'pdf',note.quotes[0],note]);
    const jobId=randomUUID(),dispatchLease=randomUUID();
    await pool.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,state,lease,due)
      VALUES($1,$2,$3,'analyze','finance/0/8','pending',$4,now())`,[jobId,m.id,matter.revision,dispatchLease]);
    let calls=0;const received:Note[][]=[];
    const runner=new Runner(db,{
      extract:async function*(){throw Error('Unexpected extraction');},
      review:async()=>[],verify:async({finding})=>finding,
      analyze:async input=>{
        calls++;
        if(mode==='terminal input_limit')throw new IncompleteInvestigation('input_limit');
        assert.ok(fitsRequest({objective:input.objective,notes:input.notes,...clientContext(input.answers),requiredPageIds:input.requiredPageIds}));
        received.push(structuredClone(input.notes));
        return [{title:'Reviewed fragment',consequence:'Condition noted',counterpoint:'Other fragments may qualify it.',
          action:'Check the full instrument.',priority:'medium',sources:[{pageId,quote:input.notes[0].quotes[0]}]}];
      },notify:async()=>{throw Error('Live sends disabled');},
    });
    if(mode==='splittable note'){
      await runner.run(jobId,dispatchLease);
      assert.ok(calls>1);
      const observed=received.flat();
      assert.equal(observed.filter(part=>part.summary).map(part=>part.summary).join(''),note.summary);
      assert.equal(observed.filter(part=>!part.summary&&!part.issues.length).flatMap(part=>part.quotes).join(''),note.quotes[0]);
      assert.equal(observed.flatMap(part=>part.issues).join(''),note.issues[0]);
      const {rows:[done]}=await pool.query('SELECT state,result FROM cr_jobs WHERE id=$1',[jobId]);
      assert.equal(done.state,'done');assert.ok(done.result.candidates>1);
    }else{
      await runner.run(jobId,dispatchLease);
      await runner.run(jobId,dispatchLease);
      const {rows:[blocked]}=await pool.query('SELECT state,attempts,failure_reason FROM cr_jobs WHERE id=$1',[jobId]);
      assert.equal(blocked.state,'blocked');assert.equal(blocked.attempts,1);assert.equal(blocked.failure_reason,'input_limit');
      assert.equal(calls,1);
    }
  }
});

test('a small singleton analysis length stop retries once and records the stop', {skip:!database},async t=>{
  const root=new pg.Pool({connectionString:database});
  const ns='singleton_retry_'+randomUUID().replaceAll('-','');
  await root.query('CREATE SCHEMA '+ns);
  const pool=new pg.Pool({connectionString:database,options:'-c search_path='+ns});
  t.after(async()=>{await pool.end();await root.query('DROP SCHEMA '+ns+' CASCADE');await root.end();});
  await pool.query(intakeSchema);await pool.query(schema);
  const db=new Ledger(pool);
  const owner='owner',objective='Check the payment deadline';
  const m=await db.create(owner,objective,'small singleton retry',false);
  const file={driveId:randomUUID(),name:'agreement.pdf',size:10,mime:'application/pdf',sha256:'c'.repeat(64)};
  await db.receipt(owner,m.id,file);await db.finish(owner,m.id);
  const matter=await db.owned(owner,m.id),pageId=randomUUID();
  const note:Note={pageId,summary:'Payment is due on signature.',quotes:['Payment is due on signature.'],issues:[]};
  const {rows:[source]}=await pool.query('SELECT id FROM cr_files WHERE matter=$1',[m.id]);
  await pool.query('INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) VALUES($1,$2,$3,1,$4,$5,$6)',
    [pageId,source.id,file.name,'pdf',note.quotes[0],note]);
  const jobId=randomUUID(),firstLease=randomUUID();
  await pool.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,state,lease,due)
    VALUES($1,$2,$3,'analyze','finance/0/8','pending',$4,now())`,[jobId,m.id,matter.revision,firstLease]);
  let calls=0;
  const runner=new Runner(db,{
    extract:async function*(){throw Error('Unexpected extraction');},review:async()=>[],verify:async({finding})=>finding,
    analyze:async()=>{
      calls++;
      if(calls===1)throw new IncompleteInvestigation('length');
      return [{title:'Payment deadline',consequence:'Payment is due on signature.',counterpoint:'Check for an amendment.',
        action:'Confirm the signed agreement.',priority:'medium',sources:[{pageId,quote:note.quotes[0]}]}];
    },notify:async()=>{throw Error('Live sends disabled');},
  });
  await runner.run(jobId,firstLease);
  let {rows:[retried]}=await pool.query('SELECT state,attempts,length_stops,failure_reason FROM cr_jobs WHERE id=$1',[jobId]);
  assert.equal(retried.state,'pending');assert.equal(retried.attempts,1);
  assert.equal(retried.length_stops,1);assert.equal(retried.failure_reason,'length');
  const {rows:[reservation]}=await pool.query('UPDATE cr_jobs SET lease=$2,due=now() WHERE id=$1 RETURNING lease',[jobId,randomUUID()]);
  await runner.run(jobId,reservation.lease);
  ({rows:[retried]}=await pool.query('SELECT state,attempts,length_stops,failure_reason FROM cr_jobs WHERE id=$1',[jobId]));
  assert.equal(retried.state,'done');assert.equal(retried.attempts,2);
  assert.equal(retried.length_stops,1);assert.equal(retried.failure_reason,null);
  assert.equal(calls,2);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM cr_jobs WHERE matter=$1 AND kind='verify'",[m.id])).rows[0].n,1);
});
