import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import {quietHours,type Quiet} from './quiet.ts';
import { DocumentError } from '../docx.ts';
import {analysisWindow} from './sections.ts';

export const roles = ['transaction','finance','IP','chronology','contradictions'] as const;
// Older report backfills assigned every client/N job the same transaction
// timestamp. Numeric N, not a random job UUID, breaks those ties everywhere.
export const turnOrder=(alias:'prior'|'j')=>
  `(${alias}.created,COALESCE(substring(${alias}.ref from '^client/([0-9]+)$')::int,-1),${alias}.id)`;
export type FileReceipt = {driveId:string; name:string; location?:string; size:number; sha256:string; mime:string};
export type Job = {id:string; matter:string; revision:number; kind:string; ref:string; attempts:number; lease:string};
export type Matter = {id:string; owner:string; revision:number; objective:string; sealed:boolean; answers:string[]; updates:boolean; history_start?:string;preferences_changed?:Date;share_epoch?:number;consent_epoch?:number; voice_notes?:boolean; call_once?:boolean; quiet?:Quiet|null};
export const schema = `
CREATE TABLE IF NOT EXISTS cr_matters (
 id uuid PRIMARY KEY, owner text NOT NULL, request_id text NOT NULL, objective text NOT NULL,
 revision integer NOT NULL DEFAULT 0, sealed boolean NOT NULL DEFAULT false, updates boolean NOT NULL DEFAULT false,
 answers jsonb NOT NULL DEFAULT '[]', changed timestamptz NOT NULL DEFAULT now(), UNIQUE(owner,request_id)
);
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS history_start text;
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS share_epoch integer NOT NULL DEFAULT 0;
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS preferences_changed timestamptz;
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS consent_epoch integer NOT NULL DEFAULT 0;
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS voice_notes boolean NOT NULL DEFAULT false;
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS call_once boolean NOT NULL DEFAULT false;
ALTER TABLE cr_matters ADD COLUMN IF NOT EXISTS quiet jsonb;
-- Legacy approval cards did not prove a specific affirmative call text.
UPDATE cr_matters SET call_once=false WHERE call_once AND preferences_changed IS NULL;
CREATE TABLE IF NOT EXISTS cr_visual_cards (
 id text PRIMARY KEY, matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE,
 revision integer NOT NULL, ref text NOT NULL, proof text, session text, failures int NOT NULL DEFAULT 0,
 used boolean NOT NULL DEFAULT false, expires timestamptz NOT NULL, UNIQUE(matter,revision,ref)
);
CREATE INDEX IF NOT EXISTS cr_card_expiry ON cr_visual_cards(expires);
CREATE TABLE IF NOT EXISTS cr_files (
 id uuid PRIMARY KEY, matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE,
 receipt jsonb NOT NULL, digest text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
 processed boolean NOT NULL DEFAULT false, UNIQUE(matter,digest)
);
CREATE TABLE IF NOT EXISTS cr_pages (
 id uuid PRIMARY KEY, file_id uuid NOT NULL REFERENCES cr_files ON DELETE CASCADE,
 path text NOT NULL, page integer NOT NULL, kind text NOT NULL, content text NOT NULL,
 blocked text, note jsonb, UNIQUE(file_id,path,page)
);
CREATE TABLE IF NOT EXISTS cr_jobs (
 id uuid PRIMARY KEY, matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE, revision integer NOT NULL,
 kind text NOT NULL, ref text NOT NULL, state text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
 due timestamptz NOT NULL DEFAULT now(), lease uuid, until_at timestamptz,
 result jsonb, created timestamptz NOT NULL DEFAULT now(), UNIQUE(matter,revision,kind,ref)
);
CREATE INDEX IF NOT EXISTS cr_work ON cr_jobs(state,due);
ALTER TABLE cr_jobs ADD COLUMN IF NOT EXISTS checkpoint jsonb;
ALTER TABLE cr_jobs ADD COLUMN IF NOT EXISTS length_stops integer NOT NULL DEFAULT 0;
ALTER TABLE cr_jobs ADD COLUMN IF NOT EXISTS failure_reason text;
CREATE TABLE IF NOT EXISTS cr_budget_required(id boolean PRIMARY KEY CHECK(id));
CREATE TABLE IF NOT EXISTS cr_reservations (
 lease uuid PRIMARY KEY, matter uuid NOT NULL, amount bigint NOT NULL CHECK(amount>0), breakdown jsonb NOT NULL,
 created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cr_reservation_date ON cr_reservations(created);
CREATE INDEX IF NOT EXISTS cr_reservation_case ON cr_reservations(matter);
-- Reserve before the external request. Unknown outcomes consume a slot even after a crash.
CREATE TABLE IF NOT EXISTS cr_contact_slots (
 job uuid PRIMARY KEY REFERENCES cr_jobs ON DELETE CASCADE,
 matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE,
 medium text NOT NULL CHECK(medium IN ('voice','call')),
 slot integer NOT NULL CHECK(slot BETWEEN 1 AND 4 AND (medium='voice' OR slot=1)),
 UNIQUE(matter,medium,slot)
);
CREATE TABLE IF NOT EXISTS cr_staged (
 id uuid PRIMARY KEY, job uuid REFERENCES cr_jobs ON DELETE CASCADE, attempt uuid, path text NOT NULL,
 page int, kind text, content text, blocked text, created timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cr_events (
 matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE, event text NOT NULL, answer text NOT NULL, created timestamptz DEFAULT now(),
 PRIMARY KEY(matter,event)
);
-- Non-null only for presentation requests. They never enter the factual answers array.
ALTER TABLE cr_events ADD COLUMN IF NOT EXISTS output_id uuid;
ALTER TABLE cr_events ADD COLUMN IF NOT EXISTS output_scope text CHECK (output_scope IN ('answer','draft','both'));
CREATE TABLE IF NOT EXISTS cr_receipts (
 matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE, file_id uuid NOT NULL REFERENCES cr_files ON DELETE CASCADE,
 drive_id text NOT NULL, metadata jsonb NOT NULL, created timestamptz DEFAULT now(), PRIMARY KEY(matter,drive_id)
);
`;

export class Ledger {
  pool: Pool;
  memoryEnabled:boolean;
  constructor(pool:Pool,memoryEnabled=false) { this.pool=pool;this.memoryEnabled=memoryEnabled; }
  async tx<T>(fn:(q:PoolClient)=>Promise<T>) {
    const q=await this.pool.connect();
    try { await q.query('BEGIN'); const r=await fn(q); await q.query('COMMIT'); return r; }
    catch (e) { await q.query('ROLLBACK'); throw e; }
    finally { q.release(); }
  }
  async create(owner:string, objective:string, requestId:string, updates:boolean, anchor?:string,q:Pool|PoolClient=this.pool) {
    if (!objective.trim() || objective.length>3000 || !requestId || requestId.length>200)
      throw new DocumentError('Supply a short objective and a unique request ID.');
    const {rows}=await q.query<Matter>(`INSERT INTO cr_matters(id,owner,request_id,objective,updates,history_start)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(owner,request_id) DO UPDATE SET owner=EXCLUDED.owner RETURNING *`,
      [randomUUID(),owner,requestId,objective,updates,anchor]);
    if (rows[0].objective!==objective) throw new DocumentError('Use a new request ID for a different matter.');
    return rows[0];
  }
  async owned(owner:string,id:string,q:Pool|PoolClient=this.pool,lock:boolean|'notice'=false) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new DocumentError('Invalid matter. Call review_status without matter_id in this private thread. Do not start another review or send a sign-in.');
    const {rows}=await q.query<Matter>('SELECT * FROM cr_matters WHERE owner=$1 AND id=$2'+(lock==='notice'?' FOR NO KEY UPDATE':lock?' FOR UPDATE':''),[owner,id]);
    if (!rows[0]) throw new DocumentError('Matter unavailable. Call review_status without matter_id in this private thread. Do not start another review or send a sign-in.');
    return rows[0];
  }
  async enqueue(q:PoolClient,m:Matter,kind:string,ref:string) {
    await q.query('INSERT INTO cr_jobs(id,matter,revision,kind,ref,created) VALUES($1,$2,$3,$4,$5,clock_timestamp()) ON CONFLICT DO NOTHING',
      [randomUUID(),m.id,m.revision,kind,ref]);
  }
  async setUpdates(owner:string,id:string,enabled:unknown,voiceNotes?:unknown,callOnce?:unknown,quiet?:unknown,revision?:number,epoch?:unknown) {
    if(typeof enabled!=='boolean'||(voiceNotes!==undefined&&typeof voiceNotes!=='boolean')||
      (callOnce!==undefined&&typeof callOnce!=='boolean')) throw new DocumentError('Specify communication preferences.');
    return this.tx(async q=>{
      const m=await this.owned(owner,id,q,true);
      if(revision!==undefined&&revision!==m.revision)throw new DocumentError('Request a new approval.');
      if(revision!==undefined&&epoch!==m.consent_epoch)throw new DocumentError('Preferences changed. Check current status.');
      const {rows:[result]}=await q.query(`UPDATE cr_matters SET preferences_changed=clock_timestamp(),consent_epoch=consent_epoch+1,updates=$2,voice_notes=$3,call_once=$4,quiet=$5
        WHERE id=$1 RETURNING updates,voice_notes,call_once`,
        [id,enabled,enabled&&(voiceNotes??m.voice_notes),enabled&&(callOnce??m.call_once),quiet===undefined?m.quiet:quietHours(quiet)]);
      // Do not deliver old reminders after a later opt-in.
      if (!enabled) await q.query(`UPDATE cr_jobs SET state='superseded' WHERE matter=$1 AND kind='notice'
        AND state IN ('pending','running','budget')`,[id]);
      return result;
    });
  }
  async advance(q:PoolClient,m:Matter) {
    // Lock the matter row before advancing. A late draft invalidates synthesis, never earlier source coverage.
    await q.query(`UPDATE cr_matters SET revision=$2,call_once=false,changed=now(),sealed=$3,answers=$4 WHERE id=$1`,
      [m.id,++m.revision,m.sealed,JSON.stringify(m.answers)]);
    await q.query(`UPDATE cr_jobs SET state='superseded' WHERE matter=$1 AND revision>0 AND revision<$2 AND state IN ('pending','running','blocked','budget')`,[m.id,m.revision]);
  }
  async receipt(owner:string,id:string,file:FileReceipt,db?:PoolClient) {
    const record=async(q:PoolClient)=>{
      const m=await this.owned(owner,id,q,true);
      if (!/^[a-f0-9]{64}$/i.test(file.sha256)) throw new DocumentError('Missing source digest.');
      const fid=randomUUID();
      const f=await q.query(`INSERT INTO cr_files(id,matter,receipt,digest) VALUES($1,$2,$3,$4)
       ON CONFLICT(matter,digest) DO UPDATE SET digest=EXCLUDED.digest RETURNING id`,[fid,id,file,file.sha256.toLowerCase()]);
      const recorded=await q.query('INSERT INTO cr_receipts(matter,file_id,drive_id,metadata) VALUES($1,$2,$3,$4) ON CONFLICT(matter,drive_id) DO UPDATE SET drive_id=EXCLUDED.drive_id RETURNING file_id',[id,f.rows[0].id,file.driveId,file]);
      if (recorded.rows[0].file_id!==f.rows[0].id) throw new DocumentError('File version changed. Upload a separate copy.');
      if (f.rows[0].id!==fid) return false;
      m.sealed=false;
      await this.advance(q,m);
      await this.enqueue(q,{...m,revision:0},'extract',fid);
      return true;
    };
    return db?record(db):this.tx(record);
  }
  // One extra scheduled selection attempt after the normal three failures.
  // Keep attempts and reservations intact so repeated requests cannot loop.
  async retryBlockedReads(owner:string,id:string) {
    return this.tx(async q=>{
      const m=await this.owned(owner,id,q,true);
      if(!m.sealed)return 0;
      const queued=await q.query(`UPDATE cr_jobs j SET state='pending',due=now(),lease=NULL,until_at=NULL
        WHERE j.matter=$1 AND j.kind='read' AND j.revision=0 AND j.state='blocked' AND j.attempts=3
          AND j.result IS NULL AND j.ref<>'' AND NOT EXISTS (
            SELECT FROM unnest(string_to_array(j.ref,',')) AS item(id) WHERE NOT EXISTS (
              SELECT FROM cr_pages p JOIN cr_files f ON f.id=p.file_id
              JOIN intake_rooms r ON r.owner=$2 AND r.matter=f.matter::text
              JOIN intake_receipts i ON i.room=r.id AND i.id::text=f.receipt->>'driveId'
              WHERE f.matter=j.matter AND p.id::text=CASE WHEN item.id LIKE 'section/%' THEN split_part(item.id,'/',2) ELSE item.id END
                AND p.note IS NULL AND p.blocked IS NULL
                AND r.client_email IS NOT NULL AND i.stage='received' AND i.sha256=f.digest
            )
          )`,[id,owner]);
      return queued.rowCount??0;
    });
  }
  // The old extractor committed unreadable Word placeholders as a successful
  // extraction. Re-uploading identical bytes cannot dislodge those digest keys.
  // Only an explicit upload check may retry an entirely stalled batch, once.
  async retryWordBatch(owner:string,id:string) {
    return this.tx(async q=>{
      const m=await this.owned(owner,id,q,true);
      if(!m.sealed)return 0;
      const {rows:[batch]}=await q.query(`SELECT
        EXISTS(SELECT FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1
          AND p.kind='docx-xml' AND p.blocked LIKE 'Word pagination incomplete.%') AS legacy,
        EXISTS(SELECT FROM cr_jobs WHERE matter=$1 AND kind<>'notice' AND
          (kind<>'extract' OR state NOT IN ('done','blocked') OR revision<>0)) AS started,
        EXISTS(SELECT FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1
          AND (p.note IS NOT NULL OR p.blocked IS NULL OR p.blocked NOT LIKE 'Word pagination incomplete.%'
            OR p.kind NOT IN ('docx','docx-xml'))) AS other,
        EXISTS(SELECT FROM cr_files f WHERE f.matter=$1 AND NOT EXISTS(
          SELECT FROM intake_rooms r JOIN intake_receipts i ON i.room=r.id
          WHERE r.matter=$1::uuid::text AND r.owner=$2 AND r.client_email IS NOT NULL
            AND i.id::text=f.receipt->>'driveId' AND i.stage='received' AND i.sha256=f.digest)) AS missing`,[id,owner]);
      if(!batch.legacy||batch.started||batch.other||batch.missing)return 0;
      // Preserve source receipts, originals and budget history. Every file still
      // goes through the normal version, digest, antivirus and budget checks.
      await q.query('DELETE FROM cr_pages p USING cr_files f WHERE f.matter=$1 AND p.file_id=f.id',[id]);
      await q.query('UPDATE cr_files SET processed=false WHERE matter=$1',[id]);
      const retried=await q.query(`UPDATE cr_jobs SET state='pending',attempts=0,due=now(),result=NULL,lease=NULL,until_at=NULL
        WHERE matter=$1 AND kind='extract' AND state IN ('done','blocked')`,[id]);
      await this.advance(q,m);
      return retried.rowCount??0;
    });
  }
  // Called with the matter locked. Pre-upgrade reviews could have answers
  // without jobs until the first report. Materialize that prefix before any
  // new turn is dispatchable, retaining event times and numeric tie order.
  async backfillClientTurns(q:PoolClient,m:Matter) {
    if(!m.answers.length)return;
    await q.query(`WITH history AS (
        SELECT created,row_number() OVER (ORDER BY created,event)-1 AS n
        FROM cr_events WHERE matter=$1 AND output_id IS NULL
      )
      INSERT INTO cr_jobs(id,matter,revision,kind,ref,created)
      SELECT gen_random_uuid(),$1,0,'memory','client/'||i,COALESCE(h.created,now())
      FROM generate_series(0,$2::int-1) AS turns(i) LEFT JOIN history h ON h.n=i
      ON CONFLICT (matter,revision,kind,ref) DO NOTHING`,[m.id,m.answers.length]);
  }
  // Only an authenticated new turn or a validated replay can reopen a failed
  // conversation. Preserve the job, attempt count and past budget reservations.
  private async retryConversationHead(q:PoolClient,id:string) {
    await q.query(`UPDATE cr_jobs SET state='pending',lease=NULL,until_at=NULL,due=now()
      WHERE state='blocked' AND id=(
        SELECT id FROM cr_jobs j WHERE matter=$1 AND revision=0 AND kind='memory'
          AND (ref LIKE 'client/%' OR ref LIKE 'output/%')
          AND state IN ('running','pending','budget','blocked')
        ORDER BY ${turnOrder('j')} LIMIT 1)`,[id]);
  }
  async finish(owner:string,id:string,answer?:string,event?:string,db?:PoolClient,outputOnly=false,scope?:unknown) {
    const seal=async(q:PoolClient)=>{
      const m=await this.owned(owner,id,q,true);
      if (answer!==undefined) {
        if (!event || !answer.trim() || answer.length>2500) throw new DocumentError('Invalid clarification.');
        if(outputOnly ? scope!=='answer'&&scope!=='draft'&&scope!=='both' : scope!==undefined)
          throw new DocumentError('Specify output_scope only for preferences: answer, draft or both.');
        if(outputOnly&&!this.memoryEnabled)throw new DocumentError('Supermemory is not configured. Preference not saved.');
        if(this.memoryEnabled)await this.backfillClientTurns(q,m);
        const outputId=outputOnly?randomUUID():null;
        const added=await q.query('INSERT INTO cr_events(matter,event,answer,output_id,output_scope,created) VALUES($1,$2,$3,$4,$5,clock_timestamp()) ON CONFLICT DO NOTHING',[id,event,answer,outputId,scope??null]);
        if (!added.rowCount) {
          const {rows:[prior]}=await q.query('SELECT answer,output_id,output_scope FROM cr_events WHERE matter=$1 AND event=$2',[id,event]);
          if (prior?.answer!==answer || !!prior.output_id!==outputOnly || prior.output_scope!==(scope??null))
            throw new DocumentError('Clarification ID already in use.');
          if(this.memoryEnabled)await this.retryConversationHead(q,id);
          return;
        }
        if(this.memoryEnabled){
          await this.retryConversationHead(q,id);
          await this.enqueue(q,{...m,revision:0},'memory',outputId?'output/'+outputId:'client/'+m.answers.length);
        }
        if(outputOnly)return;
        if(m.answers.length>=100)throw new DocumentError('Invalid clarification.');
        m.answers.push(answer);
        await this.advance(q,m);
      } else if (!m.sealed) {
        if (!(await q.query('SELECT 1 FROM cr_files WHERE matter=$1',[id])).rowCount) throw new DocumentError('Upload at least one file first.');
        m.sealed=true;
        if(m.updates && m.voice_notes) await this.enqueue(q,m,'notice','received');
        await q.query('UPDATE cr_matters SET sealed=true,changed=now() WHERE id=$1',[id]);
      }
      await this.progress(q,m);
    };
    return db?seal(db):this.tx(seal);
  }
  async progress(q:PoolClient,m:Matter) {
    if (!m.sealed) return;
    const {rows:[r]}=await q.query(`SELECT count(*) FILTER(WHERE kind='analyze')::int analyses,
     count(*) FILTER(WHERE kind IN ('extract','read','analyze','verify') AND state<>'done')::int todo
     FROM cr_jobs WHERE matter=$1 AND revision IN (0,$2)`,[m.id,m.revision]);
    if (r.todo) return;
    const {rows:[coverage]}=await q.query(`SELECT count(p.id)::int AS total,count(p.note)::int AS reviewed,
      bool_and(f.processed AND p.id IS NOT NULL AND p.blocked IS NULL) AS complete
      FROM cr_files f LEFT JOIN cr_pages p ON p.file_id=f.id WHERE f.matter=$1`,[m.id]);
    if(!coverage.complete||!coverage.total||coverage.reviewed!==coverage.total)return;
    if (!r.analyses) {
      for(const role of roles) for(let offset=0;offset<coverage.total;offset+=analysisWindow)
        await this.enqueue(q,m,'analyze',role+'/'+offset+'/'+analysisWindow);
      if (m.updates) await this.enqueue(q,m,'notice','coverage');
    } else {
      const {rows:[audit]}=await q.query(`WITH checks AS (
        SELECT split_part(j.ref,'/',1) AS role, item.id
        FROM cr_jobs j CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(j.result->'covered','[]'::jsonb)) AS item(id)
        WHERE j.matter=$1 AND j.revision=$2 AND j.kind='analyze' AND j.state='done' AND split_part(j.ref,'/',3)<>''
      ), expected AS (
        SELECT p.id::text AS id,roles.role FROM cr_pages p JOIN cr_files f ON f.id=p.file_id
        CROSS JOIN unnest($3::text[]) AS roles(role) WHERE f.matter=$1
      ), counts AS (
        SELECT id,role,count(*) AS n FROM checks GROUP BY id,role
      )
      SELECT EXISTS(SELECT FROM counts FULL JOIN expected USING(id,role)
        WHERE counts.n IS DISTINCT FROM 1 OR expected.id IS NULL) AS gap,
        EXISTS(SELECT FROM cr_jobs j WHERE j.matter=$1 AND j.revision=$2 AND j.kind='analyze'
          AND split_part(j.ref,'/',3)='' AND j.result?'candidates' AND NOT j.result?'covered') AS legacy`,[m.id,m.revision,roles]);
      // Old in-flight revisions did not record per-page specialist coverage.
      // Backfill their bounded plan rather than claim coverage from a job count.
      if(audit.legacy){
        if((await q.query(`SELECT FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='report' AND state='done'`,[m.id,m.revision])).rowCount)return;
        if(audit.gap){
          for(const role of roles) for(let offset=0;offset<coverage.total;offset+=analysisWindow)
            await this.enqueue(q,m,'analyze',role+'/'+offset+'/'+analysisWindow);
          return;
        }
      }
      if(audit.gap)return;
      await this.enqueue(q,m,'report','preliminary');
    }
  }
}
