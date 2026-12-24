import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../intake/access.ts';
import { SupersededBeforeSend, supersededReplayWindowMs } from './transport.ts';

type State = Record<string, unknown>;
type JobInput = { kind: string; payload: State };
export type HarnessJob = JobInput & {
  owner: string;
  matter: string;
  revision: number;
  leaseId: string;
  attempt: number;
};
type Matter = { revision: number; stateVersion: number; state: State };
type Delivery = 'sent' | 'unknown';
type PriorDelivery = {status:'sent'|'unsent'} | {status:'unknown';retryAfter?:number};

const maxAttempts = 5;
const deliveryDeadlineMs = 20_000;

const schema = `
CREATE TABLE IF NOT EXISTS teya_harness_matters (
  owner text NOT NULL,
  matter text NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  state_version integer NOT NULL DEFAULT 0,
  state jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(owner, matter)
);
CREATE TABLE IF NOT EXISTS teya_harness_events (
  owner text NOT NULL,
  matter text NOT NULL,
  event_id text NOT NULL,
  PRIMARY KEY(owner, matter, event_id),
  FOREIGN KEY(owner, matter) REFERENCES teya_harness_matters
);
CREATE TABLE IF NOT EXISTS teya_harness_jobs (
  owner text NOT NULL,
  matter text NOT NULL,
  revision integer NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'done', 'failed', 'superseded')),
  due_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  attempt integer NOT NULL DEFAULT 0,
  failure text,
  PRIMARY KEY(owner, matter, revision),
  FOREIGN KEY(owner, matter) REFERENCES teya_harness_matters
);
CREATE INDEX IF NOT EXISTS teya_harness_jobs_due
  ON teya_harness_jobs (due_at, owner, matter, revision) WHERE status IN ('queued', 'leased');
CREATE TABLE IF NOT EXISTS teya_harness_deliveries (
  owner text NOT NULL,
  matter text NOT NULL,
  revision integer NOT NULL,
  file_id text NOT NULL,
  lease_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved', 'sent', 'unknown')),
  fingerprint text, receipt jsonb,
  PRIMARY KEY(owner, matter, revision, file_id),
  FOREIGN KEY(owner, matter, revision) REFERENCES teya_harness_jobs
);
ALTER TABLE teya_harness_deliveries ADD COLUMN IF NOT EXISTS fingerprint text;
ALTER TABLE teya_harness_deliveries ADD COLUMN IF NOT EXISTS receipt jsonb;
`;

export class HarnessLedger {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async init(): Promise<void> {
    await transaction(this.pool, async db => {
      // Concurrent startup processes must create the schema in sequence.
      await db.query('SELECT pg_advisory_xact_lock(750451, 1)');
      await db.query(schema);
    });
  }

  async read(owner: string, matter: string): Promise<Matter> {
    const { rows } = await this.pool.query<Matter>(`
      SELECT revision, state_version AS "stateVersion", state
      FROM teya_harness_matters WHERE owner = $1 AND matter = $2
    `, [owner, matter]);
    return rows[0] ?? { revision: 0, stateVersion: 0, state: {} };
  }

  async workForOwner(owner:string,binding?:{agent:string;line:string;eventId:string;visibleTurns?:string[]}){
    const {rows}=await this.pool.query<{matter:string;revision:number;turn:string;types:string[];pending:boolean;recorded:boolean}>(`
      SELECT matter,revision,state->'turns'->-1->>'id' AS turn,
        ARRAY(SELECT t->>'type' FROM jsonb_array_elements(state->'scope'->'tasks') t) AS types,
        COALESCE(state->'caller'->>'owner'=$1 AND state->'caller'->>'agent'=$2
          AND state->'caller'->>'line'=$3 AND state->>'planned'=revision::text
          AND jsonb_typeof(state->'scope'->'question')='object',false) AS pending,
        EXISTS(SELECT 1 FROM teya_harness_events e WHERE e.owner=m.owner
          AND e.matter=m.matter AND e.event_id=$4) AS recorded
      FROM teya_harness_matters m WHERE owner=$1 AND revision>0
      ORDER BY recorded DESC,
        COALESCE(state->'turns'->-1->>'id'=ANY($5::text[]),false) DESC,
        pending DESC,matter LIMIT 21
    `,[owner,binding?.agent??null,binding?.line??null,binding?.eventId??null,binding?.visibleTurns??null]);
    return rows;
  }

  async jobStatus(owner:string,matter:string,revision:number){
    return (await this.jobOutcome(owner,matter,revision)).status;
  }

  async jobOutcome(owner:string,matter:string,revision:number){
    const {rows}=await this.pool.query<{status:string;failure:string|null;acceptedFileKeys:string[]}>(`
      SELECT CASE WHEN kind='question_check' AND status IN ('queued','leased','failed') THEN 'done' ELSE status END AS status,failure,ARRAY(
        SELECT substring(file_id FROM 8) FROM teya_harness_deliveries
        WHERE owner=$1 AND matter=$2 AND revision=$3 AND file_id LIKE 'result-%'
          AND receipt->'fileAccepted'='true'::jsonb
      ) AS "acceptedFileKeys"
      FROM teya_harness_jobs WHERE owner=$1 AND matter=$2 AND revision=$3
    `,[owner,matter,revision]);
    const job=rows[0];
    return {status:job?.status??'unknown',acceptedFileKeys:job?.acceptedFileKeys??[],
      taskContinuityFailed:job?.status==='failed'&&job.failure==='task_continuity',
      internalNoticeFailed:job?.status==='failed'&&job.failure==='internal_notice'};
  }

  private async recordedEvents(db:PoolClient,owner:string,eventIds:string[]){
    return db.query<{matter:string;event_id:string}>(`
      SELECT matter,event_id FROM teya_harness_events WHERE owner=$1 AND event_id=ANY($2::text[])
    `,[owner,eventIds]);
  }

  async update(
    owner: string,
    matter: string,
    eventId: string,
    expectedRevision: number,
    state: State,
    job?: JobInput,
    expectedStateVersion?: number,
    contextEventIds?:{check:string[];capture:string[]},
    source?:{matter:string;revision:number;stateVersion:number},
  ): Promise<'applied' | 'duplicate' | 'stale' | 'context_conflict'> {
    return transaction(this.pool, async db => {
      const keys = [owner, matter];
      if(source&&(job?.kind!=='legal'||expectedRevision!==0||expectedStateVersion!==0||
        source.matter===matter||source.revision<1))return 'stale';
      // A retry might omit the continuation ID or supply a different one.
      // One authenticated message can advance at most one legal workflow.
      if(job?.kind==='legal'){
        const ids=[...new Set([eventId,...(contextEventIds?.check??[]),...(contextEventIds?.capture??[])])];
        await db.query(`SELECT pg_advisory_xact_lock(lock_key)
          FROM (SELECT DISTINCT hashtext(binding) AS lock_key
            FROM unnest($1::text[]) AS binding ORDER BY lock_key) AS ordered`,
        [ids.map(id=>JSON.stringify([owner,id]))]);
        const {rows}=await this.recordedEvents(db,owner,ids);
        const replay=rows.find(row=>row.event_id===eventId);
        if(replay)return replay.matter===matter?'duplicate':'stale';
        if(rows.length)return 'context_conflict';
      }
      if(source){
        const {rows:[locked]}=await db.query<Omit<Matter,'state'>>(`
          SELECT revision, state_version AS "stateVersion"
          FROM teya_harness_matters WHERE owner = $1 AND matter = $2 FOR UPDATE
        `,[owner,source.matter]);
        if(!locked||locked.revision!==source.revision||locked.stateVersion!==source.stateVersion)return 'stale';
      }
      await db.query(`
        INSERT INTO teya_harness_matters (owner, matter) VALUES ($1, $2) ON CONFLICT DO NOTHING
      `, keys);
      const { rows: [current] } = await db.query<Omit<Matter, 'state'>>(`
        SELECT revision, state_version AS "stateVersion"
        FROM teya_harness_matters WHERE owner = $1 AND matter = $2 FOR UPDATE
      `, keys);
      const seen = await db.query(`
        SELECT 1 FROM teya_harness_events WHERE owner = $1 AND matter = $2 AND event_id = $3
      `, [...keys, eventId]);
      if (seen.rowCount) return 'duplicate';
      if (current.revision !== expectedRevision
        || (expectedStateVersion !== undefined && current.stateVersion !== expectedStateVersion)) return 'stale';

      const revision = current.revision + 1;
      await db.query(`
        UPDATE teya_harness_matters
        SET revision = $3, state_version = state_version + 1, state = $4
        WHERE owner = $1 AND matter = $2
      `, [...keys, revision, state]);
      await db.query('INSERT INTO teya_harness_events (owner, matter, event_id) SELECT $1,$2,unnest($3::text[])',
        [...keys,[eventId,...(contextEventIds?.capture??[])]]);
      await db.query(`
        UPDATE teya_harness_jobs SET status = 'superseded', lease_id = NULL
        WHERE owner = $1 AND matter = $2 AND revision < $3 AND status IN ('queued', 'leased')
      `, [...keys, revision]);
      await db.query(`
        UPDATE teya_harness_deliveries SET status = 'unknown'
        WHERE owner = $1 AND matter = $2 AND revision < $3 AND status = 'reserved'
      `, [...keys, revision]);
      if (job) {
        await db.query(`
          INSERT INTO teya_harness_jobs (owner, matter, revision, kind, payload)
          VALUES ($1, $2, $3, $4, $5)
        `, [...keys, revision, job.kind, job.payload]);
      }
      return 'applied';
    });
  }

  // Record one recovery ask without advancing the revision, recording an
  // event, or superseding jobs: the client turn was not accepted, so the
  // matter itself must not move. Returns the consecutive-ask count for
  // this pending question, or undefined when the matter moved meanwhile.
  async noteRecoveryAsk(owner:string,matter:string,revision:number,stateVersion:number,
    questionId:string|undefined):Promise<number|undefined>{
    const {rows}=await this.pool.query<{count:number}>(`
      UPDATE teya_harness_matters
      SET state_version = state_version + 1,
        state = jsonb_set(state,'{recoveryAsks}',
          jsonb_build_object('questionId',$5::text,'count',
            CASE WHEN state->'recoveryAsks'->>'questionId' IS NOT DISTINCT FROM $5::text
              THEN COALESCE((state->'recoveryAsks'->>'count')::int,0) + 1 ELSE 1 END))
      WHERE owner = $1 AND matter = $2 AND revision = $3 AND state_version = $4
      RETURNING (state->'recoveryAsks'->>'count')::int AS count
    `,[owner,matter,revision,stateVersion,questionId??null]);
    return rows[0]?.count;
  }

  async claim(leaseMs = 300_000, owner?: string, matter?: string): Promise<HarnessJob | null> {
    const leaseId = randomUUID();
    for (;;) {
      const claimed = await transaction(this.pool, async db => {
        const { rows: [job] } = await db.query<HarnessJob & { status: string }>(`
          WITH candidate AS (
            SELECT owner, matter, revision FROM teya_harness_jobs
            WHERE status IN ('queued', 'leased') AND due_at <= statement_timestamp()
              AND ($1::text IS NULL OR owner = $1) AND ($2::text IS NULL OR matter = $2)
            ORDER BY due_at, owner, matter, revision
            LIMIT 1 FOR UPDATE SKIP LOCKED
          )
          UPDATE teya_harness_jobs AS jobs SET
            status = CASE WHEN attempt >= $5 THEN 'failed' ELSE 'leased' END,
            failure = CASE WHEN attempt >= $5 THEN 'lease_expired' ELSE failure END,
            lease_id = CASE WHEN attempt >= $5 THEN NULL ELSE $3::uuid END,
            attempt = LEAST(attempt + 1, $5),
            due_at = clock_timestamp() + $4::integer * interval '1 millisecond'
          FROM candidate
          WHERE (jobs.owner, jobs.matter, jobs.revision) = (candidate.owner, candidate.matter, candidate.revision)
          RETURNING jobs.owner, jobs.matter, jobs.revision, kind, payload, lease_id AS "leaseId", attempt, status
        `, [owner ?? null, matter ?? null, leaseId, leaseMs, maxAttempts]);
        if (job) await this.expireReservations(db, job);
        return job;
      });
      if (!claimed) return null;
      const { status, ...job } = claimed;
      if (status === 'leased') return job;
    }
  }

  async save(job: HarnessJob, state: State): Promise<boolean> {
    return transaction(this.pool, async db => {
      if (!await this.lockActiveJob(db, job)) return false;
      await this.writeState(db, job, state);
      return true;
    });
  }

  async finish(job: HarnessJob, updatedState?: State, checkQuestion=false): Promise<boolean> {
    return transaction(this.pool, async db => {
      if (!await this.lockActiveJob(db, job)) return false;
      await this.expireReservations(db, job);
      await db.query(`
        UPDATE teya_harness_jobs SET lease_id = NULL, failure = NULL,
          status=CASE WHEN $4 THEN 'queued' ELSE 'done' END,
          kind=CASE WHEN $4 THEN 'question_check' ELSE kind END,
          attempt=CASE WHEN $4 THEN 0 ELSE attempt END,
          due_at=CASE WHEN $4 THEN clock_timestamp()+interval '75 seconds' ELSE due_at END
        WHERE owner = $1 AND matter = $2 AND revision = $3
      `, [job.owner, job.matter, job.revision, checkQuestion]);
      if (updatedState !== undefined) await this.writeState(db, job, updatedState);
      return true;
    });
  }

  async failInternalNotice(job:HarnessJob){
    return this.failJob(job,'internal_notice');
  }

  async failTaskContinuity(job:HarnessJob,notice?:(signal:AbortSignal,receipt:Record<string,unknown>)=>Promise<void>){
    return this.failJob(job,'task_continuity',notice);
  }

  private async failJob(job:HarnessJob,failure:'task_continuity'|'internal_notice',
    notice?:(signal:AbortSignal,receipt:Record<string,unknown>)=>Promise<void>){
    const keys=[job.owner,job.matter,job.revision];
    const fileId='task-continuity-failed';
    const failed=await transaction(this.pool,async db=>{
      if(!await this.lockActiveJob(db,job))return false;
      await this.expireReservations(db,job);
      await db.query(`UPDATE teya_harness_jobs SET status='failed',lease_id=NULL,failure=$4
        WHERE owner=$1 AND matter=$2 AND revision=$3`,[...keys,failure]);
      if(notice)await db.query(`INSERT INTO teya_harness_deliveries (owner,matter,revision,file_id,lease_id,status)
        VALUES ($1,$2,$3,$4,$5,'reserved') ON CONFLICT DO NOTHING`,[...keys,fileId,job.leaseId]);
      return true;
    });
    if(!failed||!notice)return failed;
    await transaction(this.pool,async db=>{
      const current=await db.query(`SELECT 1 FROM teya_harness_matters
        WHERE owner=$1 AND matter=$2 AND revision=$3 FOR UPDATE`,keys);
      if(!current.rowCount)return;
      await this.sendReserved(db,job,fileId,'reserved',notice);
    });
    return true;
  }

  async retry(job: HarnessJob, delayMs = 1_000): Promise<boolean> {
    return transaction(this.pool, async db => {
      if (!await this.lockActiveJob(db, job)) return false;
      await this.expireReservations(db, job);
      await db.query(`
        UPDATE teya_harness_jobs SET
          status = CASE WHEN attempt >= $5 THEN 'failed' ELSE 'queued' END,
          lease_id = NULL, failure = 'worker_error',
          due_at = clock_timestamp() + $4::integer * interval '1 millisecond'
        WHERE owner = $1 AND matter = $2 AND revision = $3
      `, [job.owner, job.matter, job.revision, delayMs, maxAttempts]);
      return true;
    });
  }

  async disposition(job:HarnessJob,fileId:string):Promise<'sent'|'unknown'|'withheld'|undefined>{
    const {rows}=await this.pool.query<{status:string;withheld:boolean}>(`
      SELECT status,receipt->'supersededBeforeSend' AS withheld FROM teya_harness_deliveries WHERE owner=$1 AND matter=$2 AND revision=$3 AND file_id=$4
    `,[job.owner,job.matter,job.revision,fileId]);
    if(!rows.length)return;
    if(rows[0].status==='sent')return 'sent';
    return rows[0].withheld===true?'withheld':'unknown';
  }

  // A later customer turn can supersede generation but cannot erase a
  // provider operation. Only check a known operation with its original key.
  async reconcilePrior(job:HarnessJob,revision:number,fileId:string,fingerprint:string,
    check:(receipt:Record<string,unknown>)=>Promise<void>):Promise<PriorDelivery>{
    if(revision>=job.revision)throw Error('Expected an older operation.');
    const keys=[job.owner,job.matter,revision,fileId];
    const {rows:[row]}=await this.pool.query(`
      SELECT status,fingerprint,receipt FROM teya_harness_deliveries
      WHERE owner=$1 AND matter=$2 AND revision=$3 AND file_id=$4`,keys);
    if(!row)return {status:'unsent'};
    if(row.status==='sent'||row.receipt?.fileAccepted)return {status:'sent'};
    if(row.receipt?.rejected||row.receipt?.supersededBeforeSend===true)return {status:'unsent'};
    if(row.status!=='unknown'||!fingerprint||row.fingerprint!==fingerprint||!row.receipt?.operationId||!row.receipt?.key)
      return {status:'unknown'};

    const receipt:Record<string,unknown>={...row.receipt};
    const retryAt=()=>{
      const requested=Number(receipt.requestedAt);
      const now=Date.now();
      const next=Math.max(now,Number(receipt.retryAfter)||now);
      return !receipt.terminal&&requested>0&&requested<=now&&next<requested+supersededReplayWindowMs?next:undefined;
    };
    const due=retryAt();
    if(due===undefined||due>Date.now())return {status:'unknown',retryAfter:due};
    let status:PriorDelivery['status']='sent';
    try { await check(receipt); }
    catch { status=receipt.fileAccepted===true?'sent':receipt.rejected===true?'unsent':'unknown'; }
    if(status==='sent'||JSON.stringify(receipt)!==JSON.stringify(row.receipt)){
      await this.pool.query(`UPDATE teya_harness_deliveries SET status=$8,receipt=$5
        WHERE owner=$1 AND matter=$2 AND revision=$3 AND file_id=$4 AND status='unknown' AND fingerprint=$6 AND receipt=$7::jsonb`,
        [...keys,receipt,fingerprint,row.receipt,status==='sent'?'sent':'unknown']);
    }
    return status==='unknown'?{status,retryAfter:retryAt()}:{status};
  }

  async reserveDelivery(job: HarnessJob, fileId: string): Promise<'reserved' | 'duplicate' | 'stale'> {
    const reservation = await this.reserve(job, fileId);
    return reservation === 'unknown' || reservation === 'replay' ? 'duplicate' : reservation;
  }

  async settleDelivery(job: HarnessJob, fileId: string, outcome: Delivery): Promise<boolean> {
    return transaction(this.pool, async db => {
      if (!await this.lockActiveJob(db, job)) return false;
      return this.settle(db, job, fileId, outcome);
    });
  }

  async deliver(
    job: HarnessJob,
    fileId: string,
    send: (signal: AbortSignal, receipt:Record<string,unknown>) => Promise<void>,
    fingerprint?:string,
  ): Promise<Delivery | 'duplicate' | 'stale' | 'withheld'> {
    const reservation = await this.reserve(job, fileId, fingerprint);
    if (reservation !== 'reserved' && reservation !== 'replay') return reservation;

    return transaction(this.pool, async db => {
      if (!await this.lockActiveJob(db, job)) return 'stale';
      return this.sendReserved(db,job,fileId,reservation,send);
    });
  }

  private async sendReserved(db:PoolClient,job:HarnessJob,fileId:string,reservation:'reserved'|'replay',
    send:(signal:AbortSignal,receipt:Record<string,unknown>)=>Promise<void>):Promise<Delivery|'duplicate'|'withheld'>{
    const reserved = await db.query(`
      SELECT receipt FROM teya_harness_deliveries
      WHERE owner = $1 AND matter = $2 AND revision = $3 AND file_id = $4
        AND lease_id = $5 AND status = 'reserved'
    `, [job.owner, job.matter, job.revision, fileId, job.leaseId]);
    if (!reserved.rowCount) return 'duplicate';
    // The reservation is already committed. Hold the matter lock for the
    // bounded dispatch so a correction cannot commit between check and send.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deliveryDeadlineMs);
    const receipt=reserved.rows[0].receipt??{};
    let outcome: Delivery = 'sent';
    try {
      const deadline = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      });
      await Promise.race([send(controller.signal,receipt), deadline]);
    } catch (error) {
      outcome = 'unknown';
      // Only a fresh reservation can prove a send never started. A retry
      // may follow a process crash after a network request left the host.
      if(reservation==='reserved'&&error instanceof SupersededBeforeSend&&
         !receipt.requestedAt&&!receipt.fileAccepted&&!receipt.operationId&&!receipt.key){
        receipt.supersededBeforeSend=true;
        receipt.terminal=true;
      }
    } finally {
      clearTimeout(timer);
    }
    await db.query(`UPDATE teya_harness_deliveries SET receipt=$5
      WHERE owner=$1 AND matter=$2 AND revision=$3 AND file_id=$4`,[job.owner,job.matter,job.revision,fileId,receipt]);
    await this.settle(db, job, fileId, outcome);
    return receipt.supersededBeforeSend===true?'withheld':outcome;
  }

  private async lockActiveJob(db: PoolClient, job: HarnessJob): Promise<boolean> {
    const keys = [job.owner, job.matter, job.revision];
    const current = await db.query(`
      SELECT 1 FROM teya_harness_matters WHERE owner = $1 AND matter = $2 AND revision = $3 FOR UPDATE
    `, keys);
    if (!current.rowCount) return false;
    const lease = await db.query(`
      SELECT 1 FROM teya_harness_jobs
      WHERE owner = $1 AND matter = $2 AND revision = $3 AND status = 'leased'
        AND lease_id = $4 AND due_at > clock_timestamp()
      FOR UPDATE
    `, [...keys, job.leaseId]);
    return Boolean(lease.rowCount);
  }

  private async writeState(db: PoolClient, job: HarnessJob, state: State): Promise<void> {
    await db.query(`
      UPDATE teya_harness_matters SET state = $3, state_version = state_version + 1
      WHERE owner = $1 AND matter = $2
    `, [job.owner, job.matter, state]);
  }

  private async expireReservations(db: PoolClient, job: HarnessJob): Promise<void> {
    await db.query(`
      UPDATE teya_harness_deliveries SET status = 'unknown'
      WHERE owner = $1 AND matter = $2 AND revision = $3 AND status = 'reserved'
    `, [job.owner, job.matter, job.revision]);
  }

  private async reserve(job: HarnessJob, fileId: string, fingerprint?:string): Promise<'reserved' | 'replay' | 'duplicate' | 'stale' | 'unknown'> {
    return transaction(this.pool, async db => {
      if (!await this.lockActiveJob(db, job)) return 'stale';
      const keys = [job.owner, job.matter, job.revision, fileId];
      const result = await db.query(`
        INSERT INTO teya_harness_deliveries (owner, matter, revision, file_id, lease_id, status, fingerprint)
        VALUES ($1, $2, $3, $4, $5, 'reserved',$6)
        ON CONFLICT DO NOTHING
      `, [...keys, job.leaseId,fingerprint??null]);
      if (result.rowCount) return 'reserved';
      // Reconcile only the very same provider operation on a later lease.
      // Callers without a byte-bound idempotency contract cannot replay.
      if(fingerprint){
        const replay=await db.query(`UPDATE teya_harness_deliveries SET status='reserved',lease_id=$5
          WHERE owner=$1 AND matter=$2 AND revision=$3 AND file_id=$4 AND lease_id<>$5
          AND fingerprint=$6 AND status='unknown' AND (receipt->>'terminal') IS DISTINCT FROM 'true'`,
          [...keys,job.leaseId,fingerprint]);
        if(replay.rowCount)return 'replay';
      }
      const { rows } = await db.query<{ status: string }>(`
        SELECT status FROM teya_harness_deliveries
        WHERE owner = $1 AND matter = $2 AND revision = $3 AND file_id = $4
      `, keys);
      return rows[0]?.status === 'unknown' ? 'unknown' : 'duplicate';
    });
  }

  private async settle(db: PoolClient, job: HarnessJob, fileId: string, outcome: Delivery): Promise<boolean> {
    const result = await db.query(`
      UPDATE teya_harness_deliveries SET status = $6
      WHERE owner = $1 AND matter = $2 AND revision = $3 AND file_id = $4
        AND lease_id = $5 AND status = 'reserved'
    `, [job.owner, job.matter, job.revision, fileId, job.leaseId, outcome]);
    return Boolean(result.rowCount);
  }
}
