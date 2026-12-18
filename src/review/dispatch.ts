import { budgetPolicy,reserve } from './budget.ts';
import { turnOrder } from './ledger.ts';
import type { Pool } from 'pg';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { equalSecret } from '../workflow.ts';
import { createHmac } from 'node:crypto';
import type { Runner } from './runner.ts';

export class Dispatch {
  pool:Pool;
  runner:Runner;
  key:string;
  secret:string;
  fetchImpl:typeof fetch;
  timer?:NodeJS.Timeout;
  readonly maritime:boolean;
  readonly singleScanner:boolean;
  busy=false;
  policy:ReturnType<typeof budgetPolicy>;
  constructor(pool:Pool,runner:Runner,env:NodeJS.ProcessEnv,fetchImpl=fetch) {
    this.policy=budgetPolicy(env.CLEO_REVIEW_BUDGET_MICROS);
    this.pool=pool;this.runner=runner;this.fetchImpl=fetchImpl;
    this.maritime=env.CLEO_REVIEW_EXECUTOR==='maritime';
    this.singleScanner=env.INTAKE_SCAN_MODE==='clamav';
    this.key=env.TRIGGER_SECRET_KEY||'';
    this.secret=env.CLEO_TASK_SECRET||'';
    if (!this.maritime&&(!this.key||this.secret.length<32)) throw Error('Review task credentials required.');
  }
  start(){
    this.timer=setInterval(()=>void this.tick().catch(()=>console.warn('Review dispatcher deferred.')),6000);
    this.timer.unref();
  }
  stop(){clearInterval(this.timer);}
  async tick(){
    if (this.busy) return;
    this.busy=true;
    try{
      await this.pool.query(`UPDATE cr_jobs SET state=CASE WHEN kind='notice' THEN 'unknown'
        WHEN attempts>=3 THEN 'blocked' ELSE 'pending' END, due=now(),until_at=NULL
        WHERE state='running' AND until_at<now()`);
      await this.pool.query(`DELETE FROM cr_staged s USING cr_jobs j WHERE j.id=s.job
        AND (s.attempt IS DISTINCT FROM j.lease OR j.state<>'running')`);
      // A dispatch hold is distinct from execution. Reclaim lost callbacks after five minutes.
      const {rows}=await this.runner.ledger.tx(async db=>{
        // Serialize dispatch capacity across replicas. Avoid renewing leases for queued tasks.
        await db.query("SELECT pg_advisory_xact_lock(hashtext('cleo-review-dispatch'))");
        // Losing a configured cap must never resume paid work without a limit.
        // Persist its presence across restarts, including a zero-dispatch budget.
        if(this.policy)await db.query("INSERT INTO cr_budget_required(id) VALUES(true) ON CONFLICT DO NOTHING");
        else if((await db.query('SELECT FROM cr_budget_required')).rowCount){
          await db.query("UPDATE cr_jobs SET state='budget' WHERE state='pending' AND (until_at IS NULL OR until_at<now())");
          return {rows:[]};
        }
        const n=await db.query("SELECT count(*)::int AS used FROM cr_jobs WHERE state IN ('pending','running') AND until_at>=now()");
        const available=Math.max(0,3-n.rows[0].used);
        // The local ClamAV worker accepts one scan. Do not spend attempts or
        // reserve budget for the rest of a batch while that slot is occupied.
        const picked=await db.query(`WITH next_scan AS (
          SELECT id FROM cr_jobs WHERE kind='extract' AND revision=0 AND due<=now()
            AND (state='pending' OR ($2::boolean AND state='budget')) AND (until_at IS NULL OR until_at<now())
            AND NOT EXISTS (SELECT FROM cr_jobs WHERE kind='extract' AND state IN ('pending','running') AND until_at>=now())
          ORDER BY created,id LIMIT 1
        ), pick AS (
        SELECT id FROM cr_jobs j WHERE EXISTS (SELECT FROM cr_matters m WHERE m.id=j.matter AND j.revision IN (0,m.revision)) AND (state='pending' OR ($2::boolean AND state='budget')) AND due<=now() AND (until_at IS NULL OR until_at<now())
        AND (NOT $3::boolean OR kind<>'extract' OR id=(SELECT id FROM next_scan))
        -- Append to one conversation in order, even during a retry. Evidence can still run in parallel.
        AND NOT (j.kind='memory' AND (j.ref LIKE 'client/%' OR j.ref LIKE 'output/%') AND EXISTS (
          SELECT FROM cr_jobs prior WHERE prior.matter=j.matter AND prior.kind='memory'
          AND (prior.ref LIKE 'client/%' OR prior.ref LIKE 'output/%') AND prior.state IN ('running','pending','budget','blocked')
          AND ${turnOrder('prior')}<${turnOrder('j')}))
        ORDER BY CASE WHEN kind='notice' THEN 0
          WHEN kind='memory' AND (ref LIKE 'client/%' OR ref LIKE 'output/%') THEN 1
          WHEN kind='memory' THEN 3 ELSE 2 END,created,id
        LIMIT $1 FOR UPDATE SKIP LOCKED)
        UPDATE cr_jobs SET state='pending',until_at=now()+interval '5 minutes', lease=gen_random_uuid()
        FROM pick WHERE cr_jobs.id=pick.id RETURNING cr_jobs.id,lease,kind,matter`,[available,!!this.policy,this.singleScanner]);
        return {rows:this.policy?await reserve(db,picked.rows,this.policy):picked.rows};
      });
      await Promise.all(rows.map(({id,lease})=>this.schedule(id,lease)));
    } finally {this.busy=false;}
  }
  async schedule(id:string,lease:string){
    if(this.maritime){
      // Dispatch has already reserved a concurrency slot and budget in PostgreSQL.
      // Keep polling while long jobs run. A worker restart reclaims expired leases.
      void this.runner.run(id,lease).catch(()=>console.warn('Maritime review deferred.'));
      return;
    }
    try{
      const data={payload:{id,lease},options:{idempotencyKey:'review-'+lease}};
      const r=await this.fetchImpl('https://api.trigger.dev/api/v1/tasks/cleo-review/trigger',{
        method:'POST',headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/json'},
        body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(12000)
      });
      if(!r.ok||!(await r.json()).id) throw Error('Scheduling deferred.');
    }catch{
      await this.pool.query(`UPDATE cr_jobs SET until_at=now()+interval '60 seconds'
        WHERE id=$1 AND lease=$2 AND state='pending'`,[id,lease]);
      console.warn('Review scheduling unavailable. Pending work retained.');
    }
  }
  async handle(req:IncomingMessage,res:ServerResponse,url:URL){
    if (url.pathname!=='/internal/review'||this.maritime) return false;
    const reject=()=>{res.writeHead(403);res.end();return true;};
    if(req.method!=='POST')return reject();
    let raw='';
    for await(const part of req){raw+=part;if(raw.length>512)return reject();}
    const signature=req.headers['x-cleo-task'];
    const expected=createHmac('sha256',this.secret).update(raw).digest('hex');
    if(typeof signature!=='string'||!equalSecret(signature,expected)) return reject();
    const {id,lease}=JSON.parse(raw);
    if(typeof id!=='string'||typeof lease!=='string') return reject();
    await this.runner.run(id,lease);
    res.writeHead(204);res.end();
    return true;
  }
}
