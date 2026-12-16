import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PostgresStore } from '../store.ts';
import { DocumentError } from '../docx.ts';
import { Intake } from '../intake/index.ts';
import { Investigator } from '../investigation/index.ts';
import { extractEvidence } from '../evidence/index.ts';
import { KeikiPrivateMessenger } from '../keiki.mjs';
import { matterNamespace, Supermemory } from '../supermemory.ts';
import { Ledger, schema } from './ledger.ts';
import { Runner } from './runner.ts';
import { Coordinator,profile,card } from '../handoff/index.ts';
import { publishReview,reportSchema } from '../handoff/reports.ts';
import { Dispatch } from './dispatch.ts';

const field=(v:unknown)=>typeof v==='string'?v.trim():'';
export class Review {
  db:Ledger;
  intake:Intake;
  dispatch:Dispatch;
  memory?:Supermemory;
  handoff?:Coordinator;
  voice=false;
  call=false;
  constructor(store:PostgresStore, identity:{agentId:string;line:string},env:NodeJS.ProcessEnv) {
    const pool=store.pool;
    this.db=new Ledger(pool);
    const db=this.db;
    const messenger=new KeikiPrivateMessenger({apiKey:env.KEIKI_NOTICE_API_KEY||'',...identity,
      resolveRecipient:owner=>store.getSender(owner,identity.agentId,identity.line)});
    const notify=async(owner:string,text:string)=>(await messenger.send({owner,text})).status;
    this.voice=env.CLEO_KEIKI_VOICE_NOTES==='true';
    this.call=env.CLEO_KEIKI_OUTBOUND_CALLS==='true';
    if(env.CLEO_HANDOFF_ENABLED==='true'){
      env={...env,INTAKE_VERIFIED_LAWYERS_JSON:JSON.stringify([profile])};
      this.handoff=new Coordinator(db,env,notify);
    }
    const intake=this.intake=new Intake(pool,{
      sendCode:async(owner,code,lawyer)=>{
        if(this.handoff&&lawyer===profile.id&&owner===profile.owner)return this.handoff.code(card.email,code);
        const result=await notify(owner,'Private upload verification code: '+code+'. Enter it on the secure page. Do not share it.');
        if(!['queued','accepted_for_agent'].includes(result)) throw Error('Delivery unavailable');
      },
      received:(owner,id,receipt)=>db.receipt(owner,id,receipt),
      done:(owner,id,q)=>db.finish(owner,id,undefined,undefined,q),
      status:(owner,id)=>this.status(owner,id)
    },env,this.handoff,(s,b)=>db.setUpdates(s.owner,s.matter,b.enabled,this.voice&&b.voice_notes===true,this.call&&b.call_once===true,b.quiet));
    const investigator=new Investigator(env);
    if(env.SUPERMEMORY_API_KEY) this.memory=new Supermemory(env.SUPERMEMORY_API_KEY);
    const runner=new Runner(db,{
      extract:async function*(file,owner,matterId){
        const stream=await intake.download(owner,matterId,file.driveId);
        for await(const row of extractEvidence(stream,file.name,{env})){
          if(row.path===file.name&&row.sha256&&row.sha256!==file.sha256)throw Error('Source changed');
          yield row;
        }
      },
      review:x=>investigator.review(x),analyze:x=>investigator.analyze(x),verify:x=>investigator.verify(x),
      memory:this.memory,notify,voiceAvailable:this.voice,callAvailable:this.call,
      publish:m=>publishReview(pool,env,m),
      handoff:this.handoff?(id,m)=>this.handoff!.deliver(id,m):undefined
    });
    this.dispatch=new Dispatch(pool,runner,env);
  }
  async start(){
    await this.db.pool.query(schema);
    await this.intake.migrate();
    await this.db.pool.query(reportSchema);
    if(this.handoff){
      await this.handoff.migrate();
      const worker=this.handoff;
      let busy=false;
      setInterval(async()=>{
        if(busy)return;
        busy=true;
        try{await worker.poll();}catch{console.warn('Private inbox check deferred.');}finally{busy=false;}
      },15000).unref();
    }
    this.dispatch.start();
  }
  async handle(req:IncomingMessage,res:ServerResponse,url:URL){
    if(this.handoff&&url.pathname==='/internal/agentmail')return this.handoff.handle(req,res);
    return await this.dispatch.handle(req,res,url)||await this.intake.handle(req,res,url);
  }
  async status(owner:string,id:string){
    return this.db.tx(async q=>{
      const m=await this.db.owned(owner,id,q,true);
      const {rows:[s]}=await q.query(`SELECT count(DISTINCT f.id)::int files,count(DISTINCT f.id) FILTER(WHERE f.processed)::int extracted,
          count(p.id)::int units,count(p.note)::int reviewed,count(p.blocked)::int unreadable
          FROM cr_files f LEFT JOIN cr_pages p ON p.file_id=f.id WHERE f.matter=$1`,[id]);
      const {rows:[t]}=await q.query(`SELECT count(*) FILTER(WHERE state='blocked' AND kind NOT IN ('memory','handoff','notice'))::int AS blocked,
        count(*) FILTER(WHERE state='done' AND kind='verify')::int checked,
        count(*) FILTER(WHERE state='done' AND kind='verify' AND result->>'verified'='true')::int verified,
        bool_or(kind='report' AND state='done') AS ready,
        max(result->>'summary') FILTER(WHERE kind='report' AND state='done') AS summary,
        bool_or(state='budget') AS budget_paused,
        bool_or(kind='notice' AND (state IN ('unknown','blocked') OR result->>'delivery' IN ('unknown','unavailable','not_configured'))) AS delivery_issue,
        bool_or(kind='memory' AND state='blocked') AS memory_issue,
        max(now()-due) FILTER(WHERE state='pending' AND due<now()-interval '10 minutes') IS NOT NULL AS delayed
        FROM cr_jobs WHERE matter=$1 AND (revision=$2 OR (revision=0 AND kind IN ('extract','read','memory','handoff')))`,[id,m.revision]);
      const {rows:issues}=await q.query(`SELECT p.path,p.page,p.blocked FROM cr_pages p JOIN cr_files f ON f.id=p.file_id
          WHERE f.matter=$1 AND p.blocked IS NOT NULL ORDER BY p.path,p.page LIMIT 50`,[id]);
      const {rows:[now]}=await q.query('SELECT changed FROM cr_matters WHERE id=$1',[id]);
      const {rows:questions}=await q.query(`SELECT DISTINCT result->>'question' AS question
          FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='verify' AND state='done' AND length(result->>'question')>0
          ORDER BY 1 LIMIT 10`,[id,m.revision]);
      const {rows:pendingUploads}=await q.query(`SELECT r.name,r.stage FROM intake_rooms i
        JOIN intake_receipts r ON r.room=i.id WHERE i.owner=$1 AND i.matter=$2 AND r.stage NOT IN ('discarded','received')
        ORDER BY r.created`,[owner,id]);
      const state=t.budget_paused?'work paused for budget review':t.blocked||s.unreadable||pendingUploads.length?'needs attention':!m.sealed?'awaiting upload confirmation':
        t.ready?(questions.length||t.checked>t.verified||!t.checked?'needs human review':'preliminary review ready'):
        t.delayed?'delayed':s.extracted<s.files?'extracting':s.reviewed<s.units?'reviewing':'cross-checking';
      return {state,revision:m.revision,lastUpdate:now.changed,updates:m.updates,voice_notes:m.voice_notes,call_once:m.call_once,quiet:m.quiet,voiceAvailable:this.voice,callAvailable:this.call,...s,...t,
        pendingUploads,ready:state==='preliminary review ready',issues,questions:questions.map(q=>q.question)};
    });
  }
  async tool(owner:string,action:string,i:Record<string,unknown>){
    const db=this.db;
    if(action==='open_review'){
      const m=await db.create(owner,field(i.objective),field(i.request_id),false);
      return {matter_id:m.id,upload:await this.intake.invite(owner,m.id),instruction:'Use the private link for all confidential files. Re-uploading does not erase the chat copy.'};
    }
    const id=field(i.matter_id);
    const m=await db.owned(owner,id);
    if(action==='review_invitation')return {upload:await this.intake.invite(owner,id)};
    if(action==='review_answer'){
      await db.finish(owner,id,field(i.answer),field(i.request_id));
      return this.status(owner,id);
    }
    if(action==='review_updates'){
      if(typeof i.enabled!=='boolean') throw new DocumentError('Specify whether updates are requested.');
      return db.setUpdates(owner,id,i.enabled);
    }
    if(action==='rebuild_review_memory'&&this.memory)return {scheduled:await db.rebuildMemory(owner,id)};
    if(action==='lawyer_questions'&&this.handoff)return {questions:await this.handoff.questions(owner,id)};
    if(action==='draft_lawyer_reply'&&this.handoff)return {...await this.handoff.answer(owner,id,i),instruction:'Review and approve the exact reply on your private page. Nothing has been sent.'};
    if(action==='review_status')return this.status(owner,id);
    const offset=Number.isSafeInteger(i.offset)&&Number(i.offset)>0?Math.min(Number(i.offset),1000000):0;
    if(action==='review_evidence'){
      const query=field(i.query).slice(0,512);
      const page=field(i.page_id);
      const {rows}=await db.pool.query(`SELECT p.id,p.path,p.page,p.kind,p.blocked,p.note->>'summary' AS summary,
          CASE WHEN p.id::text=$2 THEN left(p.content,24000) END AS excerpt, length(p.content)>24000 AS truncated
          FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1 AND ($2='' OR p.id::text=$2)
          AND ($3='' OR strpos(lower(p.content),lower($3))>0 OR strpos(lower(p.path),lower($3))>0)
          ORDER BY f.created,p.path,p.page LIMIT 12 OFFSET $4`,[id,page,query,offset]);
      const leads=query&&this.memory?await this.memory.search(matterNamespace(owner,id),query).catch(()=>[]):[];
      return {evidence:rows,unverifiedSearchLeads:leads,next_offset:rows.length===12?offset+12:null};
    }
    if(action==='review_findings'){
      const {rows}=await db.pool.query(`SELECT j.id,j.result,
        (SELECT jsonb_agg(jsonb_build_object('id',p.id,'document',p.path,'page',p.page,'digest',f.digest))
        FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=j.matter AND EXISTS
        (SELECT FROM jsonb_array_elements(j.result->'sources') s WHERE s->>'pageId'=p.id::text)) AS references
        FROM cr_jobs j JOIN cr_matters m ON m.id=j.matter AND m.revision=j.revision
        WHERE j.matter=$1 AND j.kind='verify' AND j.state='done' AND m.owner=$2 AND j.revision=$3
        ORDER BY CASE j.result->>'priority' WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,j.id LIMIT 8 OFFSET $4`,
        [id,owner,m.revision,offset]);
      return {revision:m.revision,preliminary:true,findings:rows,next_offset:rows.length===8?offset+8:null,
        instruction:'Flag unverified findings as unresolved. Use original sources. Escalate legal judgments to independent counsel.'};
    }
    if(action==='prepare_handoff'){
      const {rows}=await db.pool.query(`SELECT receipt->>'name' AS name,digest FROM cr_files WHERE matter=$1 ORDER BY created`,[id]);
      if(this.handoff)return {card,objective:m.objective,files:rows,status:await this.status(owner,id),
        instruction:'Show Jesse’s card. Ask whether to introduce by email and share this entire matter, including future uploads for 24 hours. Only the authenticated client can approve on the private page.'};
      return {objective:m.objective,files:rows,status:await this.status(owner,id),
        instruction:'Use review_findings to build the cited preliminary handoff. Client selects recipient and exact file versions in the authenticated portal. No permission granted by this call.'};
    }
    throw new DocumentError('Unknown review operation.');
  }
}
