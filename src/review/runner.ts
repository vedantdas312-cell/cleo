import { pageStamp } from './scene.ts';
import { prepareNotice, type Outreach } from './outreach.ts';
import { randomUUID, createHash } from 'node:crypto';
import {postpone} from './quiet.ts';
import type { PoolClient } from 'pg';
import { type FileReceipt, type Job, type Matter, Ledger, turnOrder } from './ledger.ts';
import { VerificationProgress, type Page, type Note, type IdentifyingNote, type Finding, type VerificationCheckpoint, clientContext, prepareAnalysisGuidance, specialistAnalysisInstructions } from '../investigation/index.ts';
import { conversationId, matterNamespace, sessionSize, type Supermemory } from '../supermemory.ts';
import { fitsComposedRequest, fitsRequest, IncompleteInvestigation } from '../investigation/structured.ts';
import { SynthesisProgress, type SynthesisCheckpoint } from '../brief/synthesis.ts';
import { analysisWindow, coversExactly, legacyAnalysisWindow, reviewSections } from './sections.ts';

type Unit = {path:string;page:number;text:string;kind:string;blocked?:string};
type Services = Outreach & {
  extract:(receipt:FileReceipt,owner:string,matterId:string)=>AsyncIterable<Unit>;
  review:(input:{objective:string;pages:Page[];selectPassages?:boolean;acceptedLength?:()=>Promise<void>})=>Promise<Note[]>;
  analyze:(input:{objective:string;role:string;notes:Note[];answers:string[];requiredPageIds?:string[];acceptedLength?:()=>Promise<void>;preparedGuidance?:string;identifyingNotes?:readonly IdentifyingNote[]})=>Promise<Finding[]>;
  verify:(input:{objective:string;answers:string[];finding:Finding;pages:Page[];checkpoint?:VerificationCheckpoint;acceptedLength?:()=>Promise<void>})=>Promise<Finding>;
  memory?: Pick<Supermemory,'add'>;
  publish?:(m:Matter,checkpoint:SynthesisCheckpoint)=>Promise<{summary:string,lawyerBrief:string}>;
  handoff?:(id:string,m:Matter,acceptedLength:()=>Promise<void>)=>Promise<void|Date>;
};
type Apply = (q:PoolClient,m:Matter)=>Promise<unknown>;

function noteParts(note:Note):Note[]{
  const parts:Note[]=[];
  const anchor=reviewSections(note.quotes[0]??'').map(section=>section.text).find(text=>text.trim())??'';
  if(!anchor)throw new IncompleteInvestigation('input_limit');
  for(const section of reviewSections(note.summary))
    parts.push({pageId:note.pageId,summary:section.text,quotes:[anchor],issues:[]});
  for(const quote of note.quotes)for(const section of reviewSections(quote))
    parts.push({pageId:note.pageId,summary:'',quotes:[section.text],issues:[]});
  for(const issue of note.issues)for(const section of reviewSections(issue))
    parts.push({pageId:note.pageId,summary:'',quotes:[anchor],issues:[section.text]});
  return parts;
}

export class Runner {
  ledger:Ledger; services:Services;
  constructor(ledger:Ledger,services:Services){this.ledger=ledger;this.services=services;}
  async run(id:string,dispatchLease:string) {
    const pool=this.ledger.pool;
    const {rows:[job]}=await pool.query<Job>(`UPDATE cr_jobs j SET lease=$2, until_at=now()+interval '6 minutes',
      attempts=attempts+1,state='running' WHERE id=$1 AND lease=$3 AND state='pending' AND due<=now() AND EXISTS
      (SELECT FROM cr_matters m WHERE m.id=j.matter AND j.revision IN (0,m.revision)) RETURNING *`,[id,randomUUID(),dispatchLease]);
    if(!job) return;
    const heartbeat=setInterval(()=>void pool.query("UPDATE cr_jobs SET until_at=now()+interval '6 minutes' WHERE id=$1 AND lease=$2 AND state='running'",[id,job.lease]).catch(()=>{}),45000);
    try {
      const {rows:[m]}=await pool.query<Matter>('SELECT * FROM cr_matters WHERE id=$1',[job.matter]);
      const apply=await this.prepare(job,m);
      await this.ledger.tx(async q=>{
        const current=await this.ledger.owned(m.owner,m.id,q,job.kind==='notice'?'notice':true);
        const accepted=await q.query(`UPDATE cr_jobs SET state='done',until_at=NULL WHERE id=$1 AND lease=$2 AND state='running'
          AND revision IN (0,$3)`,[id,job.lease,current.revision]);
        if(!accepted.rowCount) {
          // This worker did not call apply. Only release a superseded reservation
          // from this exact lease. A timeout or another worker may have sent.
          if(job.kind==='notice') await q.query(`DELETE FROM cr_contact_slots s USING cr_jobs j
            WHERE s.job=j.id AND j.id=$1 AND j.lease=$2 AND j.state='superseded'`,[id,job.lease]);
          return;
        }
        const result=await apply(q,current);
        await q.query('UPDATE cr_jobs SET result=$2,checkpoint=NULL,failure_reason=NULL WHERE id=$1',[id,JSON.stringify(result??null)]);
        await q.query('UPDATE cr_matters SET changed=now() WHERE id=$1',[m.id]);
        if (!['report','notice','memory','handoff'].includes(job.kind)) await this.ledger.progress(q,current);
      });
    } catch(error) {
      if((job.kind==='verify'&&error instanceof VerificationProgress)||(job.kind==='report'&&error instanceof SynthesisProgress)){
        // A successful checkpoint exhausted this lease's model reservation.
        // Acquire a new reservation; retries remain bounded per failed step.
        await pool.query(`UPDATE cr_jobs SET state='pending',attempts=0,due=now(),until_at=NULL,failure_reason=NULL
          WHERE id=$1 AND lease=$2 AND state='running' AND checkpoint IS NOT NULL`,[id,job.lease]);
        return;
      }
      await pool.query(`UPDATE cr_jobs SET state=CASE WHEN kind='notice' THEN 'unknown'
        WHEN attempts>=3 OR (kind IN ('verify','report','analyze','handoff') AND $3='input_limit') THEN 'blocked' ELSE 'pending' END,
       due=now()+attempts*interval '20 seconds',until_at=NULL,failure_reason=$3,length_stops=length_stops+CASE WHEN $3='length' THEN 1 ELSE 0 END
       WHERE id=$1 AND lease=$2 AND state='running'`,[id,job.lease,error instanceof IncompleteInvestigation?error.reason:null]);
    } finally {
      clearInterval(heartbeat);
      // Also remove partial rows after a failed stream, rollback or lost lease.
      // Dispatch sweeps orphans if this worker exits before cleanup.
      if(job.kind==='extract') await pool.query('DELETE FROM cr_staged WHERE job=$1 AND attempt=$2',[id,job.lease]);
    }
  }
  async prepare(job:Job,m:Matter):Promise<Apply>{
    const pool=this.ledger.pool, svc=this.services, {kind,ref}=job;
    const acceptedLength=async()=>{
      const {rowCount}=await pool.query(`UPDATE cr_jobs SET length_stops=length_stops+1
        WHERE id=$1 AND lease=$2 AND state='running'`,[job.id,job.lease]);
      if(!rowCount)throw Error('Review lease lost.');
    };
    if(kind==='handoff'){
      if(!svc.handoff) throw Error('Handoff unavailable.');
      const due=await svc.handoff(ref,m,acceptedLength);
      return async q=>due?postpone(q,job,due):null;
    }
    if(kind==='extract'){
      const {rows:[f]}=await pool.query('SELECT receipt FROM cr_files WHERE id=$1 AND matter=$2',[ref,m.id]);
      // Keep staged page rows invisible until the complete file has been checked.
      const pages:{id:string,blocked:boolean}[]=[];
      const attempt=job.lease;
      for await(const p of svc.extract(f.receipt,m.owner,m.id)){
        const id=randomUUID();
        await pool.query(`INSERT INTO cr_staged(id,job,attempt,path,page,kind,content,blocked)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,job.id,attempt,p.path,p.page,p.kind,p.text,p.blocked||(!p.text.trim()?'Empty page needs inspection':null)]);
        pages.push({id,blocked:!!p.blocked||!p.text.trim()});
      }
      if(!pages.length) throw Error('Empty extraction');
      return async q=>{
        await q.query(`INSERT INTO cr_pages(id,file_id,path,page,kind,content,blocked)
          SELECT id,$1,path,page,kind,content,blocked FROM cr_staged WHERE attempt=$2 AND job=$3`,[ref,attempt,job.id]);
        await q.query('DELETE FROM cr_staged WHERE job=$1 AND attempt=$2',[job.id,attempt]);
        await q.query('UPDATE cr_files SET processed=true WHERE id=$1',[ref]);
        const readable=pages.filter(x=>!x.blocked).map(x=>x.id);
        for(let i=0;i<readable.length;i+=4) await this.ledger.enqueue(q,{...m,revision:0},'read',readable.slice(i,i+4).join(','));
        return {total:pages.length,readable:readable.length};
      };
    }
    const source=async(ids:string[],strict=true)=>{
      const {rows}=await pool.query<Page & {digest:string;kind:string}>(`SELECT p.id,p.path as name,p.page,p.content as text,p.kind,f.digest FROM cr_pages p
       JOIN cr_files f ON p.file_id=f.id WHERE f.matter=$1 AND p.id=ANY($2::uuid[]) AND p.blocked IS NULL
       ORDER BY f.created,f.id,p.path,p.page,p.id`,[m.id,ids]);
      if(strict&&(!rows.length||rows.length!==new Set(ids).size)) throw Error('Unresolved source.');
      return rows;
    };
    if(kind==='read'){
      const checkpoint={...m,revision:0};
      const queue=async(q:PoolClient,refs:string[])=>{
        for(const child of refs)await this.ledger.enqueue(q,checkpoint,'read',child);
        return {delegated:refs.length};
      };
      const [tag,pageId,index]=ref.split('/');
      const isSection=tag==='section';
      const pages=await source(isSection?[pageId]:ref.split(','));
      const plan=(text:string)=>reviewSections(text).filter(section=>section.text.trim());
      const pieces=(page:Page)=>plan(page.text).map((_,i)=>'section/'+page.id+'/'+i);
      if(!isSection&&pages.some(page=>pieces(page).length>1)){
        return q=>queue(q,pages.flatMap(page=>pieces(page).length>1?pieces(page):[page.id]));
      }
      const slices=isSection?plan(pages[0].text):[];
      if(isSection&&(!slices[Number(index)]||String(Number(index))!==index))throw Error('Missing source section.');
      const units=pages.map(({id,name,page,kind,text})=>({id,name,page,kind,text:isSection?slices[Number(index)].text:text}));
      let notes:Note[];
      try{
        notes=await svc.review({objective:m.objective,selectPassages:isSection||job.attempts>1,pages:units,acceptedLength});
        if(!coversExactly(units.map(p=>p.id),notes.map(n=>n.pageId)))throw new IncompleteInvestigation('invalid');
      }catch(error){
        if(error instanceof IncompleteInvestigation&&units.length>1)return async q=>{
          if(error.reason==='length')await q.query('UPDATE cr_jobs SET length_stops=length_stops+1 WHERE id=$1',[job.id]);
          return queue(q,units.map(page=>page.id));
        };
        throw error;
      }
      const remember=async(q:PoolClient,key:string)=>{
        if(svc.memory) {
          await this.ledger.enqueue(q,checkpoint,'memory',key);
          await this.ledger.enqueue(q,checkpoint,'memory','objective');
        }
      };
      if(isSection)return async q=>{
        // The current job is already lease-accepted and the matter row locked.
        // Persist its note before checking the other sections, in this transaction.
        const result={section:notes[0]};
        await q.query('UPDATE cr_jobs SET result=$2 WHERE id=$1',[job.id,result]);
        const expected=pieces(pages[0]);
        const {rows}=await q.query<{ref:string;result:{section:Note}}>(`SELECT ref,result FROM cr_jobs
          WHERE matter=$1 AND revision=0 AND kind='read' AND state='done' AND ref=ANY($2::text[])`,[m.id,expected]);
        if(coversExactly(expected,rows.map(row=>row.ref))){
          const byRef=new Map(rows.map(row=>[row.ref,row.result?.section]));
          const ordered=expected.map(key=>byRef.get(key));
          if(!ordered.every((note):note is Note=>note?.pageId===pageId))throw Error('Missing section result.');
          await q.query('UPDATE cr_pages SET note=$2 WHERE id=$1',[pageId,{
            pageId,summary:ordered.map(n=>n.summary).join('\n'),quotes:[...new Set(ordered.flatMap(n=>n.quotes))],
            issues:[...new Set(ordered.flatMap(n=>n.issues))],
          } satisfies Note]);
          await remember(q,pageId);
        }
        return result;
      };
      return async q=>{
        for(const n of notes) await q.query('UPDATE cr_pages SET note=$2 WHERE id=$1',[n.pageId,n]);
        await remember(q,ref);
        return {read:notes.length};
      };
    }
    if(kind==='memory'){
      if(!svc.memory) throw Error('Memory unavailable.');
      const ns=matterNamespace(m.owner,m.id);
      if(ref==='objective'){
        await svc.memory.add(ns,job.id,JSON.stringify({originalObjective:m.objective}),'client_context');
        return async()=>({submitted:1});
      }
      if(ref.startsWith('client/')||ref.startsWith('output/')){
        // Freeze the prefix at this job. A lost HTTP response must not append
        // the delta twice or pull a later, not-yet-dispatched turn into a retry.
        const {rows}=await pool.query(`WITH turns AS (
          SELECT j.id,j.ref,j.created,row_number() OVER (ORDER BY ${turnOrder('j')})-1 AS n
          FROM cr_jobs j WHERE j.matter=$1 AND j.kind='memory' AND j.revision=0
            AND (j.ref LIKE 'client/%' OR j.ref LIKE 'output/%')
        ), events AS (
          SELECT answer,created,output_scope,CASE WHEN output_id IS NOT NULL THEN 'output/'||output_id
            ELSE 'client/'||(row_number() OVER (PARTITION BY output_id IS NULL ORDER BY created,event)-1) END AS ref
          FROM cr_events WHERE matter=$1
        )
        SELECT t.id,t.ref,t.n,t.created,e.answer,e.created AS recorded,e.output_scope
          FROM turns t JOIN turns target ON target.id=$2
          LEFT JOIN events e ON e.ref=t.ref
          WHERE t.n BETWEEN target.n-mod(target.n,$3::bigint) AND target.n ORDER BY t.n`,
          [m.id,job.id,sessionSize]);
        if(rows.at(-1)?.id!==job.id)throw Error('Missing conversation turn.');
        const turns=rows.map(row=>{
          const output=row.ref.startsWith('output/');
          const position=Number(row.ref.slice(7));
          const statement=output?row.answer:m.answers[position];
          if(!statement)throw Error('Missing client statement.');
          const at=(row.answer===statement?row.recorded:row.created).toISOString();
          return {role:'user',text:statement,at,event:row.id,sequence:Number(row.n)+1,
            output_scope:output?row.output_scope:undefined,
            status:output?'Output preference only':'Client statement, not documentary proof'};
        });
        const part=Math.floor(Number(rows[0].n)/sessionSize);
        await svc.memory.add(ns,conversationId(ns,part),turns.map(turn=>JSON.stringify(turn)).join('\n'),'client_context',turns.at(-1)!.at);
        return async()=>({submitted:1});
      }
      const ids=ref.split(',');
      const {rows}=await pool.query(`SELECT p.id,p.path,p.page,p.kind,p.content,f.digest AS sha256
        FROM cr_pages p JOIN cr_files f ON f.id=p.file_id
        WHERE f.matter=$1 AND p.id=ANY($2::uuid[]) AND p.blocked IS NULL
        AND p.note IS NOT NULL ORDER BY p.path,p.page,p.id`,[m.id,ids]);
      if(!rows.length||rows.length!==ids.length)throw Error('Missing memory source.');
      // Stable provider IDs survive restarts and rebuilds. Ingestion acceptance
      // does not imply indexing is complete, nor is it proof of legal coverage.
      await svc.memory.add(ns,job.id,JSON.stringify(rows),'evidence');
      return async()=>({submitted:rows.length});
    }
    if(kind==='analyze'){
      if(job.matter!==m.id || job.revision!==m.revision)throw Error('Analysis revision changed.');
      const [role,offsetText,sizeText]=ref.split('/');
      const offset=Number(offsetText),size=sizeText===undefined?legacyAnalysisWindow:Number(sizeText);
      if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(size)||size<1||size>legacyAnalysisWindow)
        throw Error('Invalid analysis window.');
      if(sizeText===undefined){
        const {rows:[total]}=await pool.query(`SELECT count(*)::int AS pages FROM cr_pages p
          JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1 AND p.note IS NOT NULL`,[m.id]);
        return async q=>{
          for(let position=offset;position<Math.min(offset+size,total.pages);position+=analysisWindow)
            await this.ledger.enqueue(q,m,'analyze',role+'/'+position+'/'+analysisWindow);
          return {delegated:true};
        };
      }
      // Include relevant context outside the current window so amendments meet their underlying terms.
      const {rows}=await pool.query<{note:Note;required:boolean}>(`WITH ordered AS (
       SELECT p.id,p.note, row_number() OVER(ORDER BY f.created,f.id,p.path,p.page,p.id)-1 AS n
       FROM cr_pages p JOIN cr_files f ON p.file_id=f.id WHERE f.matter=$1 AND p.note IS NOT NULL AND p.blocked IS NULL)
       SELECT note,(n >= $2 AND n < $2::bigint + $4) AS required FROM ordered
       ORDER BY required DESC, CASE WHEN n >= $2 AND n < $2::bigint + $4 THEN 0 WHEN note::text ~* $3 THEN 1 ELSE 2 END,
       CASE WHEN n >= $2 AND n < $2::bigint + $4 THEN n ELSE -n END LIMIT $5`,
       [m.id,offset,role==='finance'?'share|dilut|payment|equity|capitali':role==='IP'?'licens|assign|intellectual|source code':'term sheet|amend|supersed|waiver|condition',size,size+2]);
      const requiredPageIds=rows.filter(r=>r.required).map(r=>r.note.pageId);
      if(!requiredPageIds.length)throw Error('Missing analysis coverage plan.');
      // Prioritize required notes over supplemental hints. The verifier still
      // reopens cited and possible contrary original pages independently.
      const required=rows.filter(r=>r.required);
      const hints=rows.filter(r=>!r.required);
      const used=[...required];
      let bytes=Buffer.byteLength(JSON.stringify(required.map(r=>r.note)));
      for(const row of hints){
        const n=Buffer.byteLength(JSON.stringify(row.note))+1;
        if(bytes+n<=25_000){used.push(row);bytes+=n;}
      }
      let findings:Finding[];
      const originalNotes=used.map(r=>r.note);
      // These are the persisted, verified primary readings for the sealed matter,
      // not retrieval hits or supplemental hints. Rebuild the same scope on recovery.
      const {rows:identifyingNotes}=await pool.query<IdentifyingNote>(`SELECT p.note->'quotes' AS quotes
        FROM cr_pages p JOIN cr_files f ON f.id=p.file_id JOIN cr_matters m ON m.id=f.matter
        WHERE m.id=$1 AND m.owner=$2 AND m.revision=$3 AND m.sealed
          AND p.note IS NOT NULL AND p.blocked IS NULL`,[m.id,m.owner,m.revision]);
      if(!identifyingNotes.length)throw Error('Missing analysis routing scope.');
      const preparedGuidance=await prepareAnalysisGuidance({
        objective:m.objective,role,notes:originalNotes,answers:m.answers,requiredPageIds,identifyingNotes,
      });
      const analyze=(notes:Note[])=>svc.analyze({objective:m.objective,role,notes,answers:m.answers,
        requiredPageIds,acceptedLength,preparedGuidance,identifyingNotes});
      const requestInput=(notes:Note[])=>({objective:m.objective,notes,...clientContext(m.answers),requiredPageIds});
      const preparedInstructions=await specialistAnalysisInstructions(role,preparedGuidance);
      const partitioned=async()=>{
        const parts=used.flatMap(row=>noteParts(row.note));
        const anchor=parts.find(part=>part.pageId===requiredPageIds[0]&&!part.summary&&!part.issues.length);
        if(!anchor)throw new IncompleteInvestigation('input_limit');
        const groups:Note[][]=[];
        let group:Note[]=[];
        for(const part of parts){
          const candidate=[...group,part];
          if(fitsComposedRequest(requestInput(candidate),preparedInstructions))group=candidate;
          else{
            if(group.length)groups.push(group);
            group=part.pageId===requiredPageIds[0]?[part]:[anchor,part];
            if(!fitsComposedRequest(requestInput(group),preparedInstructions))throw new IncompleteInvestigation('input_limit');
          }
        }
        if(group.length)groups.push(group);
        if(groups.length<2)throw new IncompleteInvestigation('input_limit');
        const output:Finding[]=[];
        for(const notes of groups){
          output.push(...await analyze(notes));
        }
        return output;
      };
      try{
        if(fitsComposedRequest(requestInput(originalNotes),preparedInstructions)){
          findings=await analyze(originalNotes);
        }else if(required.length===1)findings=await partitioned();
        else throw new IncompleteInvestigation('input_limit');
      }catch(error){
        if(!(error instanceof IncompleteInvestigation)||required.length<2||!['length','invalid','input_limit'].includes(error.reason))throw error;
        const half=Math.floor(required.length/2);
        return async q=>{
          if(error.reason==='length')await q.query('UPDATE cr_jobs SET length_stops=length_stops+1 WHERE id=$1',[job.id]);
          await this.ledger.enqueue(q,m,'analyze',role+'/'+offset+'/'+half);
          await this.ledger.enqueue(q,m,'analyze',role+'/'+(offset+half)+'/'+(required.length-half));
          return {delegated:requiredPageIds};
        };
      }
      return async q=>{
        for(const finding of findings){
          const key=createHash('sha256').update(JSON.stringify([finding.title,finding.sources])).digest('hex');
          // Only accept page IDs supplied to this particular reviewer. Keep the
          // disputed issue visible, without passing untrusted IDs on as evidence.
          const sources=Array.isArray(finding.sources)&&finding.sources.every(s=>used.some(r=>r.note.pageId===s?.pageId))
            ?finding.sources:[];
          await q.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,result) VALUES($1,$2,$3,'verify',$4,$5) ON CONFLICT DO NOTHING`,
            [randomUUID(),m.id,m.revision,key,{...finding,sources,verified:false}]);
        }
        return {candidates:findings.length,covered:requiredPageIds};
      };
    }
    if(kind==='verify'){
      const {rows:[f]}=await pool.query('SELECT result,checkpoint FROM cr_jobs WHERE id=$1',[job.id]);
      const finding:Finding=f.result;
      const invalid=async()=>({...finding,verified:false,sources:[],
        counterpoint:'Source check failed. A required citation was missing or could not be matched to the reviewed pages.'});
      if(!Array.isArray(finding.sources)||!finding.sources.length||finding.sources.some(s=>
        typeof s?.pageId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.pageId)||
        typeof s.quote!=='string'||!s.quote.trim())) return invalid;
      // Revisit later revisions and contrary pages even when the proposing reviewer omitted them.
      const ids=finding.sources.map(s=>s.pageId);
      const {rows:counter}=await pool.query(`WITH candidates AS (
        SELECT p.id,p.path,p.page,f.created,p.content,
        ts_rank_cd(to_tsvector('english',left(p.content,30000)),query) AS relevance
        FROM cr_pages p JOIN cr_files f ON f.id=p.file_id
        CROSS JOIN websearch_to_tsquery('english',$2) query
        WHERE f.matter=$1 AND p.id<>ALL($3::uuid[]) AND p.note IS NOT NULL)
        SELECT id FROM candidates WHERE relevance>0 OR content ~* 'amend|replac|supersed|correction|waiver|notwithstanding'
        ORDER BY (relevance>0) DESC,created DESC,relevance DESC,path DESC,page DESC LIMIT 6`,
        [m.id,(finding.title.match(/[a-zA-Z]{4,}/g)||[]).slice(0,8).join(' OR '),ids]);
      const pages=await source(ids.concat(counter.map(r=>r.id)),false);
      const norm=(s:string)=>s.replace(/\s+/g,' ').trim();
      const grounded=(s:Finding['sources'][number])=>typeof s?.quote==='string'&&!!norm(s.quote)&&
        pages.some(p=>p.id===s.pageId&&norm(p.text).includes(norm(s.quote)));
      if(!finding.sources.every(grounded)) return invalid;
      const visualEvidence=pages.map(p=>({id:p.id,stamp:pageStamp({...p,path:p.name,content:p.text})}));
      const units=pages.map(({id,name,page,kind,text})=>({id,name,page,kind,text}));
      const fingerprint=createHash('sha256').update(JSON.stringify([m.revision,m.objective,units])).digest('hex');
      const checkpoint:VerificationCheckpoint={
        load:()=>f.checkpoint?.fingerprint===fingerprint?f.checkpoint.blind:undefined,
        save:async blind=>{
          const saved=await pool.query(`UPDATE cr_jobs SET checkpoint=$3,attempts=0 WHERE id=$1 AND lease=$2 AND state='running'`,
            [job.id,job.lease,{fingerprint,blind}]);
          if(!saved.rowCount)throw Error('Review lease lost.');
        },
      };
      const checked=await svc.verify({objective:m.objective,answers:m.answers,finding,pages:units,checkpoint,acceptedLength});
      if(!Array.isArray(checked.sources)||!checked.sources.length||!checked.sources.every(grounded))return invalid;
      return async()=>checked.verified?{...checked,visualEvidence}:checked;
    }
    if(kind==='report'){
      if(job.revision!==m.revision)throw Error('Report revision changed.');
      const {rows:[saved]}=await pool.query('SELECT checkpoint FROM cr_jobs WHERE id=$1',[job.id]);
      const checkpoint:SynthesisCheckpoint={
        load:()=>saved.checkpoint??undefined,acceptedLength,
        save:async value=>{
          const result=await pool.query(`UPDATE cr_jobs SET checkpoint=$3,
            attempts=CASE WHEN ($3::jsonb->'steps') ? 'final' THEN attempts ELSE 0 END
            WHERE id=$1 AND lease=$2 AND state='running'`,[job.id,job.lease,value]);
          if(!result.rowCount)throw Error('Report lease lost.');
        },
      };
      const published=await svc.publish?.(m,checkpoint);
      return async(q,current)=>{
        const {rows:[stats]}=await q.query(`SELECT count(*)::int AS findings,count(*) FILTER(WHERE result->>'verified'='true')::int AS verified
        FROM cr_jobs WHERE matter=$1 AND revision=$2 AND state='done' AND kind='verify'`,[m.id,m.revision]);
        if(svc.memory)await this.ledger.backfillClientTurns(q,current);
        if(current.updates) await this.ledger.enqueue(q,current,'notice','reviewed');
        return {...stats,...published};
      };
    }
    if(kind==='notice') return prepareNotice(this.ledger,job,m,svc);
    throw Error('Unexpected job.');
  }
}
