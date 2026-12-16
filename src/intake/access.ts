import type { Pool, PoolClient } from 'pg';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { secureOrigin } from './storage.ts';

export const schema = `
CREATE TABLE IF NOT EXISTS intake_workspaces (
  owner text PRIMARY KEY, principal text NOT NULL, request_id uuid NOT NULL UNIQUE,
  shared_drive text UNIQUE, UNIQUE(owner,shared_drive)
);
CREATE TABLE IF NOT EXISTS intake_rooms (
  id uuid PRIMARY KEY, owner text NOT NULL, matter text NOT NULL, folder text UNIQUE NOT NULL,
  UNIQUE(owner,matter)
);
-- A legacy unmapped room stays inaccessible until separately migrated.
ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS shared_drive text;
ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS provisioned boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS intake_passes (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES intake_rooms(id),
  invitation text UNIQUE NOT NULL, recipient text NOT NULL, profile jsonb, files uuid[],
  expires timestamptz NOT NULL, revoked timestamptz,
  sent timestamptz, challenge text, attempts int NOT NULL DEFAULT 0,
  session_hash text UNIQUE, session_until timestamptz,
  CHECK ((profile IS NULL AND files IS NULL) OR (profile IS NOT NULL AND cardinality(files)>0))
);
CREATE INDEX IF NOT EXISTS intake_pass_room ON intake_passes(room);
CREATE INDEX IF NOT EXISTS intake_pass_recipient ON intake_passes(recipient,sent);
CREATE TABLE IF NOT EXISTS intake_receipts (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES intake_rooms(id), name text NOT NULL,
  mime text NOT NULL, size int NOT NULL, position int NOT NULL DEFAULT 0,
  stage text NOT NULL DEFAULT 'uploading', created timestamptz NOT NULL DEFAULT now(),
  lease uuid, deadline timestamptz, sha256 text, drive_id text UNIQUE, revision text, transfer text
);
CREATE INDEX IF NOT EXISTS intake_receipt_room ON intake_receipts(room,created);
CREATE TABLE IF NOT EXISTS intake_blocks (
  receipt uuid NOT NULL REFERENCES intake_receipts(id), position int NOT NULL, bytes bytea NOT NULL,
  PRIMARY KEY(receipt,position)
);
CREATE TABLE IF NOT EXISTS intake_audit (
  seq bigserial PRIMARY KEY, pass uuid NOT NULL REFERENCES intake_passes(id),
  event text NOT NULL, target uuid, happened timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intake_audit_pass ON intake_audit(pass,seq);
`;

export class Problem extends Error {
  status: number;
  constructor(status: number) { super('Intake request denied'); this.status = status; }
}
export function ensure(ok: unknown, status = 400): asserts ok {
  if (!ok) throw new Problem(status);
}
export function uuid(value: unknown): string {
  ensure(typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value));
  return value;
}
export function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}
function secret() { return randomBytes(32).toString('base64url'); }
function fingerprint(value: unknown) {
  ensure(typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value), 401);
  return hash(value);
}
export async function transaction<T>(pool: Pool, action: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await action(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}

type Profile = { id: string; name: string; organization: string; owner: string };
export type Session = { id: string; room: string; owner: string; matter: string; folder: string; sharedDrive: string;
  profile: Profile | null; files: string[] | null; expires: Date; recipient: string };
export function visible(p: Profile) { return { id: p.id, name: p.name, organization: p.organization }; }
function profiles(env: NodeJS.ProcessEnv): Profile[] {
  const entries = JSON.parse(env.INTAKE_VERIFIED_LAWYERS_JSON ?? '[]');
  ensure(Array.isArray(entries) && entries.length <= 100, 503);
  const list = entries.map(p => {
    ensure(p && typeof p.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(p.id) &&
      [p.name,p.organization,p.owner].every(v => typeof v === 'string' && v.trim() && v.length <= 160 && !/[\p{Cc}\p{Cf}]/u.test(v)), 503);
    return { ...visible(p), owner: p.owner };
  });
  ensure(new Set(list.map(p => p.id)).size === list.length && new Set(list.map(p => p.owner)).size === list.length, 503);
  return list;
}

export async function audit(db: Pool | PoolClient, pass: string, event: string, target?: string) {
  await db.query('INSERT INTO intake_audit(pass,event,target) VALUES($1,$2,$3)', [pass,event,target ?? null]);
}

export class Access {
  pool: Pool;
  env: NodeJS.ProcessEnv;
  constructor(pool: Pool, env: NodeJS.ProcessEnv) { this.pool = pool; this.env = env; }

  private binding(p: Profile) {
    const key = this.env.INTAKE_SECRET;
    ensure(key && key.length >= 32,503);
    return createHmac('sha256',key).update('recipient:' + JSON.stringify(p)).digest('hex');
  }

  lawyers(owner: string) {
    return profiles(this.env).filter(p => p.owner !== owner).map(p => ({ ...visible(p), binding:this.binding(p) }));
  }

  private assertProfile(pass: Session) {
    if (!pass.profile) return ensure(pass.owner === pass.recipient, 401);
    const p = pass.profile;
    ensure(profiles(this.env).some(x => x.id === p.id && x.owner === pass.recipient &&
      x.owner === p.owner && x.name === p.name && x.organization === p.organization), 401);
  }

  private challengeHash(invitation: string, code: string) {
    const key = this.env.INTAKE_SECRET;
    ensure(key && key.length >= 32, 503);
    return createHmac('sha256', key).update('otp:' + invitation + ':' + code).digest('hex');
  }

  async issue(db: PoolClient, room: string, recipient: string, profile?: Profile, files?: string[]) {
    const origin = secureOrigin(this.env.PUBLIC_URL);
    const token = secret();
    const id = randomUUID();
    await db.query(`INSERT INTO intake_passes(id,room,invitation,recipient,profile,files,expires)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '24 hours')`, [id,room,hash(token),recipient,profile ?? null,files ?? null]);
    await audit(db,id,profile ? 'lawyer_invited' : 'client_invited');
    return { id, url: origin + '/intake#' + token };
  }

  async invalidate(db: PoolClient, room: string, lawyerId?: string) {
    const { rows } = await db.query(`UPDATE intake_passes SET revoked=now(),session_hash=NULL,challenge=NULL
      WHERE room=$1 AND revoked IS NULL AND
      (($2::uuid IS NULL AND profile IS NULL) OR ($2 IS NOT NULL AND profile IS NOT NULL AND id=$2)) RETURNING id`, [room,lawyerId ?? null]);
    if (lawyerId) ensure(rows.length === 1,404);
    for (const p of rows) await audit(db,p.id,'revoked');
  }

  async approve(s: Session, body: Record<string, unknown>) {
    ensure(!s.profile && body.approved === true && body.hours === 24,403);
    const p = profiles(this.env).find(x => x.id === body.lawyer && x.owner !== s.owner);
    ensure(p && p.name === body.name && p.organization === body.organization && body.binding === this.binding(p),403);
    ensure(Array.isArray(body.files) && body.files.length > 0 && body.files.length <= 200);
    const files = body.files.map(uuid);
    return transaction(this.pool,async db => {
      const active = await db.query(`SELECT id FROM intake_passes WHERE id=$1 AND revoked IS NULL AND
        expires>now() AND session_until>now() AND session_hash IS NOT NULL FOR UPDATE`,[s.id]);
      ensure(active.rowCount,401);
      const result = await db.query(`SELECT id FROM intake_receipts WHERE room=$1 AND id=ANY($2::uuid[]) AND stage='received'`,[s.room,files]);
      ensure(result.rowCount === files.length,403);
      const invite = await this.issue(db,s.room,p.owner,p,files);
      await audit(db,s.id,'approved',invite.id);
      return invite;
    });
  }

  async challenge(token: unknown, send: (owner: string, code: string) => Promise<void>) {
    const digest = fingerprint(token);
    const code = String(randomInt(100_000_000)).padStart(8,'0');
    const recipient = await transaction(this.pool,async db => {
      const pass = (await db.query(`SELECT p.*,r.owner FROM intake_passes p JOIN intake_rooms r ON r.id=p.room
        WHERE invitation=$1 AND revoked IS NULL AND expires>now() FOR UPDATE OF p`,[digest])).rows[0];
      ensure(pass,401);
      this.assertProfile(pass);
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[pass.recipient]);
      const recent = await db.query(`SELECT 1 FROM intake_passes WHERE recipient=$1 AND sent>now()-interval '60 seconds'`,[pass.recipient]);
      const hourly = await db.query(`SELECT 1 FROM intake_audit a JOIN intake_passes p ON p.id=a.pass
        WHERE p.recipient=$1 AND a.event='challenge' AND happened>now()-interval '1 hour' LIMIT 6`,[pass.recipient]);
      ensure(!recent.rowCount && hourly.rows.length < 6,429);
      await db.query('UPDATE intake_passes SET challenge=$2,sent=now(),attempts=0 WHERE id=$1',
        [pass.id,this.challengeHash(digest,code)]);
      await audit(db,pass.id,'challenge');
      return pass.recipient;
    });
    try { await send(recipient, code); }
    catch {
      await this.pool.query('UPDATE intake_passes SET challenge=NULL WHERE invitation=$1 AND challenge=$2',
        [digest,this.challengeHash(digest,code)]);
      throw new Problem(503);
    }
  }

  async verify(token: unknown, code: unknown) {
    const digest = fingerprint(token);
    ensure(typeof code === 'string' && /^\d{8}$/.test(code),401);
    const cookie = secret();
    const success = await transaction(this.pool,async db => {
      const pass = (await db.query(`SELECT p.*,r.owner FROM intake_passes p JOIN intake_rooms r ON r.id=p.room
        WHERE invitation=$1 AND challenge IS NOT NULL AND sent>now()-interval '5 minutes'
        AND attempts<5 AND revoked IS NULL AND expires>now() FOR UPDATE OF p`,[digest])).rows[0];
      ensure(pass,401);
      this.assertProfile(pass);
      if (!timingSafeEqual(Buffer.from(pass.challenge),Buffer.from(this.challengeHash(digest,code)))) {
        await db.query('UPDATE intake_passes SET attempts=attempts+1 WHERE id=$1',[pass.id]);
        await audit(db,pass.id,'denied');
        return false;
      }
      await db.query(`UPDATE intake_passes SET challenge=NULL,session_hash=$2,session_until=now()+interval '2 hours' WHERE id=$1`,
        [pass.id,hash(cookie)]);
      await audit(db,pass.id,'verified');
      return true;
    });
    ensure(success,401);
    return cookie;
  }

  async authenticate(cookie: unknown): Promise<Session> {
    const pass = (await this.pool.query(`SELECT p.id,p.room,p.profile,p.files,p.recipient,p.expires,r.owner,r.matter,r.folder,
      w.shared_drive AS "sharedDrive" FROM intake_passes p JOIN intake_rooms r ON r.id=p.room AND r.provisioned
      JOIN intake_workspaces w ON w.owner=r.owner AND w.shared_drive=r.shared_drive
      WHERE session_hash=$1 AND session_until>now() AND revoked IS NULL AND expires>now()`,[fingerprint(cookie)])).rows[0];
    ensure(pass,401);
    this.assertProfile(pass);
    return pass;
  }
}
