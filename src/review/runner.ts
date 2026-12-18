import { pageStamp } from './scene.ts';
import { prepareNotice, type Outreach } from './outreach.ts';
import { randomUUID, createHash } from 'node:crypto';
import {postpone} from './quiet.ts';
import type { PoolClient } from 'pg';
import { type FileReceipt, type Job, type Matter, Ledger, turnOrder } from './ledger.ts';
import { type Page, type Note, type Finding } from '../investigation/index.ts';
import { conversationId, matterNamespace, sessionSize, type Supermemory } from '../supermemory.ts';

type Unit = {path:string;page:number;text:string;kind:string;blocked?:string};
type Services = Outreach & {
  extract:(receipt:FileReceipt,owner:string,matterId:string)=>AsyncIterable<Unit>;
  review:(input:{objective:string;pages:Page[];selectPassages?:boolean})=>Promise<Note[]>;
  analyze:(input:{objective:string;role:string;notes:Note[];answers:string[]})=>Promise<Finding[]>;
  verify:(input:{objective:string;finding:Finding;pages:Page[]})=>Promise<Finding>;
  memory?: Pick<Supermemory,'add'>;
  publish?:(m:Matter)=>Promise<{summary:string,lawyerBrief:string}>;
  handoff?:(id:string,m:Matter)=>Promise<void|Date>;
};
type Apply = (q:PoolClient,m:Matter)=>Promise<unknown>;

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
        await q.query('UPDATE cr_jobs SET result=$2 WHERE id=$1',[id,JSON.stringify(result??null)]);
        await q.query('UPDATE cr_matters SET changed=now() WHERE id=$1',[m.id]);
        if (!['report','notice','memory','handoff'].includes(job.kind)) await this.ledger.progress(q,current);
      });
    } catch {
      await pool.query(`UPDATE cr_jobs SET state=CASE WHEN kind='notice' THEN 'unknown' WHEN attempts>=3 THEN 'blocked' ELSE 'pending' END,
       due=now()+attempts*interval '20 seconds',until_at=NULL WHERE id=$1 AND lease=$2 AND state='running'`,[id,job.lease]);
    } finally {
      clearInterval(heartbeat);
      // Also remove partial rows after a failed stream, rollback or lost lease.
      // Dispatch sweeps orphans if this worker exits before cleanup.
      if(job.kind==='extract') await pool.query('DELETE FROM cr_staged WHERE job=$1 AND attempt=$2',[id,job.lease]);
    }
  }
  async prepare(job:Job,m:Matter):Promise<Apply>{
    const pool=this.ledger.pool, svc=this.services, {kind,ref}=job;
    if(kind==='handoff'){
      if(!svc.handoff) throw Error('Handoff unavailable.');
      const due=await svc.handoff(ref,m);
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
       ORDER BY f.created,p.path,p.page`,[m.id,ids]);
      if(strict&&(!rows.length||rows.length!==new Set(ids).size)) throw Error('Unresolved source.');
      return rows;
    };
    if(kind==='read'){
      const pages=await source(ref.split(','));
      const notes=await svc.review({objective:m.objective,selectPassages:job.attempts>1,pages:pages.map(({id,name,page,kind,text})=>({id,name,page,kind,text}))});
      if(notes.length!==pages.length||pages.some(p=>!notes.some(n=>n.pageId===p.id))) throw Error('Incomplete review.');
      return async q=>{
        for(const n of notes) await q.query('UPDATE cr_pages SET note=$2 WHERE id=$1',[n.pageId,n]);
        if(svc.memory) {
          await this.ledger.enqueue(q,{...m,revision:0},'memory',ref);
          await this.ledger.enqueue(q,{...m,revision:0},'memory','objective');
        }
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
      const [role,offset]=ref.split('/');
      // Include relevant context outside the current window so amendments meet their underlying terms.
      const {rows}=await pool.query<{note:Note}>(`WITH ordered AS (
       SELECT p.id,p.note, row_number() OVER(ORDER BY f.created,f.id,p.path,p.page)-1 AS n
       FROM cr_pages p JOIN cr_files f ON p.file_id=f.id WHERE f.matter=$1 AND p.note IS NOT NULL)
       SELECT note FROM ordered ORDER BY (n >= $2 AND n < $2::bigint + 32) DESC,
       CASE WHEN n >= $2 AND n < $2::bigint + 32 THEN 0 WHEN note::text ~* $3 THEN 1 ELSE 2 END, CASE WHEN n >= $2 AND n < $2::bigint + 32 THEN n ELSE -n END LIMIT 48`,
       [m.id,Number(offset),role==='finance'?'share|dilut|payment|equity|capitali':role==='IP'?'licens|assign|intellectual|source code':'term sheet|amend|supersed|waiver|condition']);
      const findings=await svc.analyze({objective:m.objective,role,notes:rows.map(r=>r.note),answers:m.answers});
      return async q=>{
        for(const finding of findings){
          const key=createHash('sha256').update(JSON.stringify([finding.title,finding.sources])).digest('hex');
          // Only accept page IDs supplied to this particular reviewer. Keep the
          // disputed issue visible, without passing untrusted IDs on as evidence.
          const sources=Array.isArray(finding.sources)&&finding.sources.every(s=>rows.some(r=>r.note.pageId===s?.pageId))
            ?finding.sources:[];
          await q.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,result) VALUES($1,$2,$3,'verify',$4,$5) ON CONFLICT DO NOTHING`,
            [randomUUID(),m.id,m.revision,key,{...finding,sources,verified:false}]);
        }
        return {candidates:findings.length};
      };
    }
    if(kind==='verify'){
      const {rows:[f]}=await pool.query('SELECT result FROM cr_jobs WHERE id=$1',[job.id]);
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
      const checked=await svc.verify({objective:m.objective,finding,pages:pages.map(({id,name,page,kind,text})=>({id,name,page,kind,text}))});
      if(!Array.isArray(checked.sources)||!checked.sources.length||!checked.sources.every(grounded))return invalid;
      return async()=>checked.verified?{...checked,visualEvidence}:checked;
    }
    if(kind==='report'){
      const published=await svc.publish?.(m);
      return async(q,current)=>{
        const {rows:[stats]}=await q.query(`SELECT count(*)::int AS findings,count(*) FILTER(WHERE result->>'verified'='true')::int AS verified
        FROM cr_jobs WHERE matter=$1 AND revision=$2 AND state='done' AND kind='verify'`,[m.id,m.revision]);
        // Backfill older matters only. The unique job key deduplicates already queued turns.
        if(svc.memory)for(let i=0;i<current.answers.length;i++)
          await this.ledger.enqueue(q,{...current,revision:0},'memory','client/'+i);
        if(current.updates) await this.ledger.enqueue(q,current,'notice','reviewed');
        return {...stats,...published};
      };
    }
    if(kind==='notice') return prepareNotice(this.ledger,job,m,svc);
    throw Error('Unexpected job.');
  }
}
