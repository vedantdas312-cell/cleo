import { randomUUID, createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { type FileReceipt, type Job, type Matter, Ledger } from './ledger.ts';
import { type Page, type Note, type Finding } from '../investigation/index.ts';
import { matterNamespace, type Supermemory } from '../supermemory.ts';

type Unit = {path:string;page:number;text:string;kind:string;blocked?:string};
type Services = {
  extract:(receipt:FileReceipt,owner:string,matterId:string)=>AsyncIterable<Unit>;
  review:(input:{objective:string;pages:Page[]})=>Promise<Note[]>;
  analyze:(input:{objective:string;role:string;notes:Note[];answers:string[]})=>Promise<Finding[]>;
  verify:(input:{objective:string;finding:Finding;pages:Page[]})=>Promise<Finding>;
  memory?: Pick<Supermemory,'add'>;
  notify:(owner:string,message:string)=>Promise<string>;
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
        const current=await this.ledger.owned(m.owner,m.id,q,true);
        const accepted=await q.query(`UPDATE cr_jobs SET state='done',until_at=NULL WHERE id=$1 AND lease=$2 AND state='running'
          AND revision IN (0,$3)`,[id,job.lease,current.revision]);
        if(!accepted.rowCount) return;
        const result=await apply(q,current);
        await q.query('UPDATE cr_jobs SET result=$2 WHERE id=$1',[id,JSON.stringify(result??null)]);
        await q.query('UPDATE cr_matters SET changed=now() WHERE id=$1',[m.id]);
        if (!['report','notice','memory'].includes(job.kind)) await this.ledger.progress(q,current);
      });
    } catch {
      await pool.query(`UPDATE cr_jobs SET state=CASE WHEN kind='notice' THEN 'unknown' WHEN attempts>=3 THEN 'blocked' ELSE 'pending' END,
       due=now()+attempts*interval '20 seconds',until_at=NULL WHERE id=$1 AND lease=$2 AND state='running'`,[id,job.lease]);
    } finally { clearInterval(heartbeat); }
  }
  async prepare(job:Job,m:Matter):Promise<Apply>{
    const pool=this.ledger.pool, svc=this.services, {kind,ref}=job;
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
          SELECT id,$1,path,page,kind,content,blocked FROM cr_staged WHERE attempt=$2`,[ref,attempt]);
        await q.query('DELETE FROM cr_staged WHERE job=$1',[job.id]);
        await q.query('UPDATE cr_files SET processed=true WHERE id=$1',[ref]);
        const readable=pages.filter(x=>!x.blocked).map(x=>x.id);
        for(let i=0;i<readable.length;i+=4) await this.ledger.enqueue(q,{...m,revision:0},'read',readable.slice(i,i+4).join(','));
        return {total:pages.length,readable:readable.length};
      };
    }
    const source=async(ids:string[])=>{
      const {rows}=await pool.query<Page>(`SELECT p.id,p.path as name,p.page,p.content as text FROM cr_pages p
       JOIN cr_files f ON p.file_id=f.id WHERE f.matter=$1 AND p.id=ANY($2::uuid[]) AND p.blocked IS NULL
       ORDER BY f.created,p.path,p.page`,[m.id,ids]);
      if(!rows.length||rows.length!==new Set(ids).size) throw Error('Unresolved source.');
      return rows;
    };
    if(kind==='read'){
      const pages=await source(ref.split(','));
      const notes=await svc.review({objective:m.objective,pages});
      if(notes.length!==pages.length||pages.some(p=>!notes.some(n=>n.pageId===p.id))) throw Error('Incomplete review.');
      return async q=>{
        for(const n of notes) await q.query('UPDATE cr_pages SET note=$2 WHERE id=$1',[n.pageId,n]);
        if(svc.memory) await this.ledger.enqueue(q,{...m,revision:0},'memory',ref);
        return {read:notes.length};
      };
    }
    if(kind==='memory'){
      const {rows}=await pool.query(`SELECT p.id,p.path,p.page,p.note FROM cr_pages p JOIN cr_files f ON f.id=p.file_id
        WHERE f.matter=$1 AND p.id=ANY($2::uuid[])`,[m.id,ref.split(',')]);
      if(!svc.memory) throw Error('Memory unavailable.');
      await svc.memory.add(matterNamespace(m.owner,m.id),job.id,JSON.stringify(rows),'source_notes');
      return async()=>({indexed:rows.length});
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
          if(!finding.sources.length) throw Error('No sources.');
          const key=createHash('sha256').update(JSON.stringify([finding.title,finding.sources])).digest('hex');
          await q.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,result) VALUES($1,$2,$3,'verify',$4,$5) ON CONFLICT DO NOTHING`,
            [randomUUID(),m.id,m.revision,key,{...finding,verified:false}]);
        }
        return {candidates:findings.length};
      };
    }
    if(kind==='verify'){
      const {rows:[f]}=await pool.query('SELECT result FROM cr_jobs WHERE id=$1',[job.id]);
      const finding:Finding=f.result;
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
      const pages=await source(ids.concat(counter.map(r=>r.id)));
      const checked=await svc.verify({objective:m.objective,finding,pages});
      const norm=(s:string)=>s.replace(/\s+/g,' ').trim();
      if(!checked.sources.length||checked.sources.some(s=>!norm(s.quote)||!pages.some(p=>p.id===s.pageId&&norm(p.text).includes(norm(s.quote))))) checked.verified=false;
      return async()=>checked;
    }
    if(kind==='report'){
      return async q=>{
        const {rows:[stats]}=await q.query(`SELECT count(*)::int AS findings,count(*) FILTER(WHERE result->>'verified'='true')::int AS verified
        FROM cr_jobs WHERE matter=$1 AND revision=$2 AND state='done' AND kind='verify'`,[m.id,m.revision]);
        if(m.updates) await this.ledger.enqueue(q,m,'notice','reviewed');
        return stats;
      };
    }
    if(kind==='notice'){
      return async(q,current)=>{
        if (!current.updates) return {delivery:'skipped'};
        if (ref==='coverage' && (await q.query("SELECT 1 FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='report' AND state='done'",[m.id,m.revision])).rowCount)
          return {delivery:'superseded'};
        const pending=(await q.query(`SELECT 1 FROM intake_rooms i JOIN intake_receipts r ON i.id=r.room
          WHERE i.owner=$1 AND i.matter=$2 AND r.stage NOT IN ('discarded','received') LIMIT 1`,[m.owner,m.id])).rowCount;
        const {rows:[r]}=await q.query(`SELECT count(*)::int n,count(p.note)::int reviewed FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1`,[m.id]);
        const {rows:[v]}=await q.query(`SELECT count(*)::int AS n,
          count(*) FILTER(WHERE result->>'verified'='true')::int AS confirmed,
          count(*) FILTER(WHERE length(result->>'question')>0)::int AS questions
          FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='verify' AND state='done'`,[m.id,m.revision]);
        // Document-derived strings must not become instructions to the messaging agent.
        const msg=pending ? 'There are outstanding uploads. Check your private page for files needing attention. The review is partial.' : ref==='coverage' ? 'I’ve reviewed '+r.reviewed+' of '+r.n+' evidence units. I’m cross-checking the terms and exceptions now.'
          : (r.reviewed<r.n?'Some evidence needs attention. The review is partial. ':
            !v.n||v.confirmed<v.n?'Some conclusions still need human review. ':'The preliminary review is ready to inspect. ')+
          (v.questions?'There are open questions. Please check your private review page.':'Your private status page shows the current checks.');
        const delivery=await svc.notify(m.owner,msg);
        // Only a definitive non-delivery is safe to retry. Unknown outcomes stay visible.
        if (['unavailable','not_configured'].includes(delivery) && job.attempts<5) {
          await q.query(`UPDATE cr_jobs SET state='pending',due=now()+attempts*interval '1 minute',lease=NULL
            WHERE id=$1 AND lease=$2`,[job.id,job.lease]);
        }
        return {delivery};
      };
    }
    throw Error('Unexpected job.');
  }
}
