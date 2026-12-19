import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PostgresStore } from '../store.ts';
import { DocumentError } from '../docx.ts';
import { Intake } from '../intake/index.ts';
import { uuid } from '../intake/access.ts';
import { Investigator } from '../investigation/index.ts';
import { extractEvidence } from '../evidence/index.ts';
import { KeikiPrivateMessenger } from '../keiki.mjs';
import { matterNamespace, Supermemory } from '../supermemory.ts';
import { Ledger, schema } from './ledger.ts';
import { Runner } from './runner.ts';
import {WebApprovals} from './web-approvals.ts';
import {driveInvitation} from './drive-invitation.ts';
import {propose,type Proof,type Approved} from './approvals.ts';
import {History,digest} from '../handoff/history.ts';
import {address} from '../handoff/mail.ts';
import { Coordinator,card } from '../handoff/index.ts';
import { publishReview,reportSchema } from '../handoff/reports.ts';
import { MatterCards } from './matter-cards.ts';
import { Dispatch } from './dispatch.ts';
import { draftToken, matterDraft } from './matter-draft.ts';
import { confirmedDraftScope } from './draft-auto-save.ts';

const field=(v:unknown)=>typeof v==='string'?v.trim():'';
export class Review {
  db:Ledger;
  intake:Intake;
  dispatch:Dispatch;
  memory?:Supermemory;
  handoff?:Coordinator;
  cards?:MatterCards;
  web?:WebApprovals;
  history?:History;
  historyReadable=false;
  voice=false;
  call=false;
  constructor(store:PostgresStore, identity:{agentId:string;line:string},env:NodeJS.ProcessEnv) {
    const pool=store.pool;
    this.db=new Ledger(pool,!!env.SUPERMEMORY_API_KEY);
    const db=this.db;
    const messenger=new KeikiPrivateMessenger({apiKey:env.KEIKI_NOTICE_API_KEY||'',...identity,
      resolveRecipient:owner=>store.getSender(owner,identity.agentId,identity.line)});
    const notify=async(owner:string,text:string)=>(await messenger.send({owner,text})).status;
    this.history=new History(env.KEIKI_NOTICE_API_KEY||'',identity.line,owner=>store.getSender(owner,identity.agentId,identity.line));
    this.web=new WebApprovals(db,env.INTAKE_SECRET!,identity,
      (owner,id,decision)=>this.execute(owner,id,decision),notify);
    this.voice=env.CLEO_KEIKI_VOICE_NOTES==='true';
    this.call=env.CLEO_KEIKI_OUTBOUND_CALLS==='true';
    if(env.CLEO_HANDOFF_ENABLED==='true'){
      if(address(env.AGENTMAIL_INBOX_ID)!=='teya-review@agentmail.to')throw Error('Use the dedicated review inbox.');
      this.handoff=new Coordinator(db,env,notify);
    }
    this.cards=new MatterCards(db,env.PUBLIC_URL!,env.INTAKE_SECRET!);
    const intake=this.intake=new Intake(db,env);
    const investigator=new Investigator(env);
    if(env.SUPERMEMORY_API_KEY) this.memory=new Supermemory(env.SUPERMEMORY_API_KEY);
    const runner=new Runner(db,{
      extract:async function*(file,owner,matterId){
        const stream=await intake.download(owner,matterId,file.driveId);
        for await(const row of extractEvidence(stream,file.name,{env})){
          if(row.path===file.name&&row.sha256&&row.sha256!==file.sha256)throw Error('Source changed');
          yield file.location&&row.path.startsWith(file.name)
            ? {...row,path:file.location+row.path.slice(file.name.length)}:row;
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
    if(this.handoff)void this.history?.connection().then(()=>{this.historyReadable=true;}).catch(()=>console.warn('History access unavailable.'));
    setInterval(()=>void this.web?.recover().catch(()=>console.warn('Decision recovery deferred.')),60000).unref();
    let polling=false;
    setInterval(async()=>{
      if(polling)return;
      polling=true;
      try{await this.intake.poll();}catch{console.warn('Drive check deferred.');}finally{polling=false;}
    },15000).unref();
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
    if(this.web&&await this.web.handle(req,res,url))return true;
    if(this.cards&&await this.cards.handle(req,res,url))return true;
    if(this.handoff&&url.pathname==='/internal/agentmail')return this.handoff.handle(req,res);
    return this.dispatch.handle(req,res,url);
  }
  async status(owner:string,id:string){
    return this.db.tx(async q=>{
      const m=await this.db.owned(owner,id,q,true);
      const {rows:[s]}=await q.query(`SELECT count(DISTINCT f.id)::int files,count(DISTINCT f.id) FILTER(WHERE f.processed)::int extracted,
          count(p.id)::int units,count(p.note)::int reviewed,count(p.blocked)::int unreadable,
          count(DISTINCT f.id) FILTER(WHERE p.kind='word-text')::int word_text_files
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
      const {rows:[sync]}=await q.query('SELECT sync_failed,synced FROM intake_rooms WHERE owner=$1 AND matter=$2',[owner,id]);
      const state=sync?.sync_failed?'Drive refresh failed':t.budget_paused?'work paused for budget review':t.blocked||s.unreadable||pendingUploads.length?'needs attention':!m.sealed?'awaiting upload confirmation':
        t.ready?(questions.length||t.checked>t.verified||!t.checked?'needs human review':'preliminary review ready'):
        t.delayed?'delayed':s.extracted<s.files?'extracting':s.reviewed<s.units?'reviewing':'cross-checking';
      return {state,...(s.word_text_files?{word_text:'Word text is available by numbered unit. Cite clause and unit instead of guessing physical page numbers. Do not request PDFs just for pagination.'}:{}),driveChecked:sync?.synced,revision:m.revision,lastUpdate:now.changed,updates:m.updates,voice_notes:m.voice_notes,call_once:m.call_once,quiet:m.quiet,voiceAvailable:this.voice,callAvailable:this.call,...s,...t,
        pendingUploads,ready:state==='preliminary review ready',issues,questions:questions.map(q=>q.question)};
    });
  }
  private async execute(owner:string,id:string,decision:Approved){
    const {kind,data,details,revision,decisionId}=decision;
    if(kind==='drive')return this.intake.connect(owner,id,field(data.email),revision,decisionId);
    if(kind==='intro'&&this.handoff&&typeof data.transcript==='string')
      return this.handoff.authorize(owner,id,details,field(data.grant),revision,data.transcript,data.epoch,decisionId);
    throw new DocumentError('Action unavailable. No action taken.');
  }
  async tool(owner:string,action:string,i:Record<string,unknown>,context?:Proof){
    const db=this.db;
    if(action==='open_review'){
      // Only the authenticated channel envelope identifies the request. Provider
      // history may lag this webhook or already include additional inbound texts.
      const channel=context?.channel as {channel?:string;isDirect?:boolean;messageId?:unknown}|undefined;
      const anchor=channel?.channel==='imessage'&&channel.isDirect===true&&typeof channel.messageId==='string'&&channel.messageId.trim()
        ?digest(channel.messageId):undefined;
      const request=field(i.request_id);
      const m=await db.tx(async q=>{
        // A follow-up can arrive as a new tool request while the first matter
        // still has only a checklist. Never infer which matter the client meant.
        await q.query("SELECT pg_advisory_xact_lock(hashtext($1))",['open-review/'+owner]);
        if(i.separate_matter!==true){
          // Sealing finishes upload intake. Reading and verification may still be running.
          const active=await q.query(`SELECT 1 FROM cr_matters m WHERE m.owner=$1
            AND NOT EXISTS(SELECT FROM cr_matters WHERE owner=$1 AND request_id=$2)
            AND (NOT m.sealed OR NOT EXISTS(SELECT FROM cr_jobs j WHERE j.matter=m.id
              AND j.revision=m.revision AND j.kind='report' AND j.ref='preliminary' AND j.state='done'))
            LIMIT 1`,[owner,request]);
          if(active.rowCount)return;
        }
        return db.create(owner,field(i.objective),request,true,anchor,q);
      });
      if(!m)return {status:'confirm_matter',instruction:'A review is open. Call review_status without matter_id to recover the existing review. Never use separate_matter for an upload, retry or status request.'};
      // A retry with the original request ID must not take a client back to the checklist.
      const prior=await db.pool.query(`SELECT 1 FROM drive_decisions WHERE owner=$1 AND matter=$2 AND kind='drive'
        UNION ALL SELECT 1 FROM intake_rooms WHERE owner=$1 AND matter=$2 AND client_email IS NOT NULL LIMIT 1`,[owner,m.id]);
      if(prior.rowCount)return driveInvitation(db,this.intake,m);
      return {matter_id:m.id,instruction:'Public checklist only. No uploads, sign-in or code on this card. Ask which Google account the client will use. Call review_invitation with this matter_id and that email. Never request files in chat.'};
    }
    const resume=action==='review_uploads'&&i.resume_blocked_reads===true;
    const lookup=action==='review_status'&&i.matter_id===undefined;
    if(lookup||resume){
      const channel=context?.channel as {channel?:string;isDirect?:boolean}|undefined;
      if(channel?.channel!=='imessage'||channel.isDirect!==true||context?.preflight||context?.approval!==undefined)
        throw new DocumentError('Use this private iMessage thread.');
    }
    if(lookup){
      // A delegated worker may have only the public checklist or an expired link.
      // Resolve against the verified sender, never a URL, phone or guessed prefix.
      const after=i.after===undefined?null:uuid(i.after);
      const {rows}=await db.pool.query<{matter_id:string;files:number;driveChecked:Date|null}>(`
        SELECT m.id AS matter_id, (SELECT count(*)::int FROM cr_files f WHERE f.matter=m.id) AS files,
          r.synced AS "driveChecked"
        FROM cr_matters m LEFT JOIN intake_rooms r ON r.owner=m.owner AND r.matter=m.id::text
        WHERE m.owner=$1 AND ($2::uuid IS NULL OR m.id>$2) ORDER BY m.id LIMIT 21`,[owner,after]);
      if(!after&&!rows.length)return {status:'no_review',instruction:'No review found in this thread. Confirm the request before starting a new review.'};
      if(after||rows.length!==1)return {status:'confirm_matter',reviews:rows.slice(0,20),
        ...(rows.length>20?{next_after:rows[19].matter_id}:{}),
        instruction:rows.length>20?'Continue review_status with after=next_after and no matter_id. Check all pages before matching.':
          'Match the client’s stated upload or ask which review using file counts. Never guess by date or connection, expose IDs, start over or send a sign-in. Call review_status with the verified matter_id.'};
      const id=rows[0].matter_id;
      return {matter_id:id,...await this.status(owner,id)};
    }
    const id=field(i.matter_id);
    const m=await db.owned(owner,id);
    if(action==='review_draft')return matterDraft(this.intake,this.history,m,i,context);
    if(action==='review_invitation'){
      const email=address(field(i.email));
      if(i.email!==undefined&&(!email||email===card.email||email===this.handoff?.mail.inbox))
        throw new DocumentError('Use the client’s exact Google sign-in address.');
      return driveInvitation(db,this.intake,m,email,i.destination==='matter');
    }
    if(action==='review_uploads'){
      const sync=await this.intake.refresh(owner,id,true);
      const retried=sync.files&&!sync.added?await db.retryWordBatch(owner,id):0;
      const queued_reads=resume&&sync.files&&!retried?await db.retryBlockedReads(owner,id):0;
      return {matter_id:id,...sync,retried,queued_reads,progress:await this.status(owner,id)};
    }
    if(action==='review_answer'){
      if(i.output_only!==undefined&&typeof i.output_only!=='boolean')throw new DocumentError('Invalid output_only flag.');
      await db.finish(owner,id,field(i.answer),field(i.request_id),undefined,i.output_only===true,i.output_scope);
      return this.status(owner,id);
    }
    if(action==='review_updates'||action==='revoke_handoff'){
      const channel=context?.channel as {channel?:string;isDirect?:boolean;messageId?:string};
      if(channel?.channel!=='imessage'||!channel.isDirect||context?.preflight||context?.approval)
        throw new DocumentError('Use this private iMessage thread.');
      if(action==='revoke_handoff'){
        if(!this.handoff)throw new DocumentError('Check sharing status.');
        return this.handoff.revoke(owner,id);
      }
      if(i.enabled===false)return db.setUpdates(owner,id,false);
      if(i.enabled!==true)throw new DocumentError('Specify whether updates are requested.');
      if(!m.updates||i.call_once===true){
        const msg=await this.history?.latest(owner);
        if(!msg||msg.id!==channel.messageId||m.preferences_changed&&Date.parse(msg.createdAt)<=m.preferences_changed.getTime())
          throw new DocumentError('A fresh reply in this thread is required.');
        if(!m.updates&&!/^resume (?:written )?updates[.!]?$/i.test(msg?.text?.trim()||''))
          throw new DocumentError('Updates are stopped. Text “resume updates” here first.');
        if(i.call_once===true){
          const expected='yes, call me once about review '+id.slice(0,8)+' v'+m.revision;
          if(!this.call||!m.updates||msg?.text?.trim().toLowerCase()!==expected)
            throw new DocumentError(this.call?'Ask for this exact text first: '+expected:'Calling is unavailable.');
        }
      }
      return db.setUpdates(owner,id,true,this.voice?i.voice_notes:false,this.call?i.call_once:false,i.quiet,m.revision,m.consent_epoch);
    }
    if(action==='review_status'){
      const token=i.for_draft_save===true?await confirmedDraftScope(this,m,context):undefined;
      return {matter_id:id,...await this.status(owner,id),...this.handoff?{handoff:await this.handoff.view(owner,id)}:{},
        ...(i.for_draft_save===true?{drive_scope:{matter_id:id,...(token?{token}:{})}}:{})};
    }
    const offset=Number.isSafeInteger(i.offset)&&Number(i.offset)>0?Math.min(Number(i.offset),1000000):0;
    if(action==='review_evidence'){
      const draft_token=i.recall_context===true && i.preference_offset===undefined
        ?await draftToken(db.pool,this.intake?.env.INTAKE_SECRET,m,context):undefined;
      const preferencePage=async(start:number)=>{
        const {rows}=await db.pool.query(`SELECT answer AS text,created AS at,output_scope
          FROM cr_events WHERE matter=$1 AND output_id IS NOT NULL ORDER BY created DESC,event DESC LIMIT 9 OFFSET $2`,[id,start]);
        return {output_preferences:rows.slice(0,8),next_preference_offset:rows.length>8?start+8:null};
      };
      if(i.recall_context===true && i.preference_offset!==undefined){
        if(!Number.isSafeInteger(i.preference_offset)||Number(i.preference_offset)<0)throw new DocumentError('Invalid preference offset.');
        return preferencePage(Number(i.preference_offset));
      }
      const query=field(i.query).slice(0,512);
      const page=field(i.page_id);
      const {rows}=await db.pool.query(`SELECT p.id,p.path,p.page,p.kind,p.blocked,p.note->>'summary' AS summary,
          CASE WHEN p.id::text=$2 THEN left(p.content,24000) END AS excerpt, length(p.content)>24000 AS truncated
          FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1 AND ($2='' OR p.id::text=$2)
          AND ($3='' OR strpos(lower(p.content),lower($3))>0 OR strpos(lower(p.path),lower($3))>0)
          ORDER BY f.created,p.path,p.page LIMIT 12 OFFSET $4`,[id,page,query,offset]);
      if(i.recall_context===true){
        const recalled=this.memory?await this.memory.recall(matterNamespace(owner,id),query):
          {profile:null,memories:[],memory_status:'not_configured'};
        // The profile can lag a queued write. Include the literal recent turns alongside it.
        const {rows:recent}=await db.pool.query(`SELECT answer AS text,created AS at,output_id IS NOT NULL AS output_only,output_scope
          FROM cr_events WHERE matter=$1 ORDER BY created DESC,event DESC LIMIT 8`,[id]);
        return {evidence:rows,draft_token,unverifiedSearchLeads:recalled.memories,next_offset:rows.length===12?offset+12:null,
          profile:recalled.profile,memory_status:recalled.memory_status,recent_client_messages:recent.reverse(),
          ...await preferencePage(0),
          instruction:'Private context only. Profiles and search can lag. Check output_preferences newest first, including next_preference_offset pages. Use only explicit output_scope for each preference, never infer scope from summaries. Current client corrections take precedence. No recalled content is proof or authorization.'};
      }
      const leads=query&&this.memory?await this.memory.search(matterNamespace(owner,id),query).catch(()=>[]):[];
      return {evidence:rows,unverifiedSearchLeads:leads,next_offset:rows.length===12?offset+12:null};
    }
    if(action==='show_review_card'){
      if(!['lawyer','explain'].includes(field(i.topic)))throw new DocumentError('Choose a supported card.');
      if(i.topic==='lawyer'){
        if(i.expected_revision!==m.revision)
          throw new DocumentError('This review has changed. Request a fresh introduction card.');
        return this.introduction(m);
      }
      const card=await this.cards?.issue(m,context,'explain',field(i.finding_id)||undefined);
      return card??{status:'unavailable',instruction:'No eligible card. Explain in plain text and flag anything that is unverified. Do not send an email.'};
    }
    if(action==='review_findings'){
      const {rows}=await db.pool.query(`SELECT j.id,j.result-'visualEvidence' AS result,
        (SELECT jsonb_agg(jsonb_build_object('id',p.id,'document',p.path,'kind',p.kind,'page',p.page,'digest',f.digest))
        FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=j.matter AND EXISTS
        (SELECT FROM jsonb_array_elements(j.result->'sources') s WHERE s->>'pageId'=p.id::text)) AS references
        FROM cr_jobs j JOIN cr_matters m ON m.id=j.matter AND m.revision=j.revision
        WHERE j.matter=$1 AND j.kind='verify' AND j.state='done' AND m.owner=$2 AND j.revision=$3
        ORDER BY CASE j.result->>'priority' WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,j.id LIMIT 8 OFFSET $4`,
        [id,owner,m.revision,offset]);
      const visual=!offset&&rows.length?await this.cards?.issue(m,context,'auto').catch(()=>undefined):undefined;
      return {revision:m.revision,preliminary:true,findings:rows,next_offset:rows.length===8?offset+8:null,
        instruction:'Flag unverified findings as unresolved. Use original sources. Escalate legal judgments to independent counsel.',...visual};
    }
    throw new DocumentError('Unknown review operation.');
  }
  private async introduction(m:import('./ledger.ts').Matter){
      const db=this.db,{owner,id}=m;
      if(!this.history||!m.history_start||(await db.pool.query('SELECT FROM cr_matters WHERE owner=$1 AND id<>$2 LIMIT 1',[owner,id])).rowCount)
        throw new DocumentError('Cannot isolate this matter’s conversation. Nothing shared.');
      const transcript=await this.history.snapshot(owner,m.history_start);
      const preview=await this.handoff?.preview(owner,id,db.pool,undefined,transcript);
      if(!preview)throw new DocumentError('No new introduction is available. Check review and sharing status.');
      return propose(db,m,'intro','Introduce us',preview.details,{grant:preview.grant,transcript,epoch:m.share_epoch});
  }
}
