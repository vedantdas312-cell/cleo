import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { audit, ensure, hash, transaction, uuid, type Session } from './access.ts';
import { chunkSize, formats, Rejected, scan, Vault, type Stored, type Upload } from './storage.ts';
import { openGenerated } from './matter-files.ts';
import { initializeSections } from './workspace.ts';

export type Receipt = { driveId: string; name: string; sha256: string; size: number; mime: string };
export type Hooks = {
  sendCode: (owner: string, code: string, lawyer?:string) => Promise<void>;
  received: (owner: string, matterId: string, file: Receipt) => Promise<void>;
  status: (owner: string, matterId: string) => Promise<unknown>;
  done: (owner: string, matterId: string, db: PoolClient) => Promise<void>;
};
export function metadata(name: unknown, size: unknown) {
  ensure(typeof name === 'string' && name.trim() === name && !name.startsWith('.') && name.isWellFormed() &&
    Buffer.byteLength(name) <= 220 && !/[\\/:!*?"<>|\p{Cc}\p{Cf}]/u.test(name));
  ensure(typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= 512 * chunkSize,413);
  const ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase();
  ensure(name.includes('.') && Object.hasOwn(formats,ext),415);
  return { name, size, mime: formats[ext as keyof typeof formats] };
}

export class Uploads {
  pool: Pool;
  hooks: Hooks;
  vault: Vault;
  env: NodeJS.ProcessEnv;
  constructor(pool: Pool, hooks: Hooks, env: NodeJS.ProcessEnv) {
    this.pool = pool;
    this.hooks = hooks;
    this.env = env;
    this.vault = new Vault(env);
  }

  async begin(s: Session, body: Record<string, unknown>) {
    const { name, size, mime } = metadata(body.name,body.size);
    ensure(!s.profile,403);
    await initializeSections(this.pool,this.vault,s.owner,s.matter,s.room);
    const id = randomUUID();
    await transaction(this.pool,async db => {
      await db.query('SELECT id FROM intake_rooms WHERE id=$1 FOR UPDATE',[s.room]);
      const stats = (await db.query("SELECT count(*) AS files,coalesce(sum(size),0) AS bytes FROM intake_receipts WHERE room=$1 AND stage NOT IN ('discarded','rejected')",[s.room])).rows[0];
      ensure(Number(stats.files) < 200 && Number(stats.bytes) + size <= 2048 * chunkSize,413);
      const result = await db.query(`INSERT INTO intake_receipts(id,room,name,size,mime,client_folder)
        SELECT $1,$2,$3,$4,$5,folder FROM intake_sections WHERE room=$2 AND category='client' AND ready`,
        [id,s.room,name,size,mime]);
      ensure(result.rowCount,503);
      await audit(db,s.id,'started',id);
    });
    return { id };
  }

  async resume(s: Session, id: string) {
    const row = (await this.pool.query(`SELECT r.name,r.size,r.position,
      ARRAY(SELECT encode(sha256(b.bytes),'hex') FROM intake_blocks b WHERE b.receipt=r.id ORDER BY b.position) AS digests
      FROM intake_receipts r WHERE r.id=$1 AND r.room=$2 AND stage='uploading'`,[id,s.room])).rows[0];
    ensure(row,404);
    return row;
  }

  async chunk(s: Session, id: string, position: number, bytes: Buffer) {
    ensure(Number.isSafeInteger(position) && position >= 0 && position % chunkSize === 0 && bytes.length);
    return transaction(this.pool,async db => {
      const row = (await db.query(`SELECT position,size FROM intake_receipts WHERE id=$1 AND room=$2 AND stage='uploading' FOR UPDATE`,[id,s.room])).rows[0];
      ensure(row && position <= row.position && bytes.length === Math.min(chunkSize,row.size - position),409);
      if (position < row.position) {
        const old = (await db.query('SELECT bytes FROM intake_blocks WHERE receipt=$1 AND position=$2',[id,position])).rows[0];
        ensure(old && hash(old.bytes) === hash(bytes),409);
        return { position: row.position };
      }
      await db.query('INSERT INTO intake_blocks(receipt,position,bytes) VALUES($1,$2,$3)',[id,position,bytes]);
      await db.query('UPDATE intake_receipts SET position=position+$2 WHERE id=$1',[id,bytes.length]);
      return { position: position + bytes.length };
    });
  }

  async discard(s: Session, id: string) {
    await transaction(this.pool,async db => {
      const result = await db.query(`UPDATE intake_receipts SET stage='discarded',transfer=NULL WHERE id=$1 AND room=$2
        AND stage IN ('uploading','retry','rejected') AND revision IS NULL RETURNING id,drive_id`,[id,s.room]);
      ensure(result.rowCount,409);
      await db.query('DELETE FROM intake_blocks WHERE receipt=$1',[id]);
      // A remote object may exist after a lost response. Retain its ID for reconciliation.
      await audit(db,s.id,result.rows[0].drive_id?'discarded_pending_drive_check':'discarded',id);
    });
  }

  async finish(s: Session, id: string) {
    const lease = randomUUID();
    const row = (await this.pool.query(`UPDATE intake_receipts SET lease=$3,deadline=now()+interval '5 minutes',stage='checking'
      WHERE id=$1 AND room=$2 AND position=size AND stage IN ('uploading','retry','checking')
      AND (deadline IS NULL OR deadline<now()) RETURNING name,size,mime,drive_id,revision,transfer,sha256,client_folder`,[id,s.room,lease])).rows[0];
    if (!row) {
      const received = await this.pool.query("SELECT id FROM intake_receipts WHERE id=$1 AND room=$2 AND stage='received'",[id,s.room]);
      ensure(received.rowCount,409);
      return;
    }
    const file: Upload = { id, name: row.name, size: row.size, mime: row.mime };
    const block = async (position: number): Promise<Buffer> => {
      const data = (await this.pool.query(`WITH live AS (
        UPDATE intake_receipts SET deadline=now()+interval '5 minutes' WHERE id=$1 AND lease=$2 RETURNING id)
        SELECT bytes FROM intake_blocks JOIN live ON receipt=live.id WHERE position=$3`,[id,lease,position])).rows[0];
      ensure(data,409);
      return data.bytes;
    };
    try {
      if (!row.sha256) {
        row.sha256 = await scan(this.env,file,block);
        row.drive_id = await this.vault.allocate();
        ensure((await this.pool.query('UPDATE intake_receipts SET sha256=$3,drive_id=$4 WHERE id=$1 AND lease=$2',
          [id,lease,row.sha256,row.drive_id])).rowCount,409);
      }
      const receipt: Receipt = { name: file.name, size: file.size, mime: file.mime, sha256: row.sha256, driveId: row.drive_id };
      if (!row.revision) {
        const revision = await this.vault.transfer({ ...file,...receipt,sharedDrive:s.sharedDrive,
          folder:row.client_folder??s.folder,matterFolder:row.client_folder?s.folder:undefined },block,row.transfer,async sealed => {
          ensure((await this.pool.query('UPDATE intake_receipts SET transfer=$3 WHERE id=$1 AND lease=$2',[id,lease,sealed])).rowCount,409);
        });
        await transaction(this.pool,async db => {
          ensure((await db.query('UPDATE intake_receipts SET revision=$3,transfer=NULL WHERE id=$1 AND lease=$2',[id,lease,revision])).rowCount,409);
          await db.query('DELETE FROM intake_blocks WHERE receipt=$1',[id]);
        });
      }
      // A retry after a crash can redeliver the same stable Drive ID.
      await this.hooks.received(s.owner,s.matter,receipt);
      await transaction(this.pool,async db => {
        ensure((await db.query("UPDATE intake_receipts SET stage='received',lease=NULL,deadline=NULL WHERE id=$1 AND lease=$2",[id,lease])).rowCount,409);
        await audit(db,s.id,'received',id);
      });
    } catch (error) {
      const rejected = error instanceof Rejected;
      await transaction(this.pool,async db => {
        const updated = await db.query('UPDATE intake_receipts SET stage=$3,lease=NULL,deadline=NULL WHERE id=$1 AND lease=$2',
          [id,lease,rejected ? 'rejected' : 'retry']);
        if (!updated.rowCount) return;
        if (rejected) await db.query('DELETE FROM intake_blocks WHERE receipt=$1',[id]);
        await audit(db,s.id,rejected ? 'rejected' : 'interrupted',id);
      });
      ensure(false,rejected ? 422 : 503);
    }
  }

  async done(s: Session) {
    const files = (await this.pool.query(`SELECT id,stage,drive_id AS "driveId",revision,size,sha256,client_folder
      FROM intake_receipts WHERE room=$1 AND stage NOT IN ('discarded','rejected') ORDER BY id`,[s.room])).rows;
    ensure(files.length && files.every(f => f.stage === 'received'),409);
    for (const child of new Set(files.map(f=>f.client_folder))) {
      await this.vault.folder(s.sharedDrive,child??s.folder,false,child?s.folder:undefined);
    }
    for (const f of files) await this.vault.check({ ...f,sharedDrive:s.sharedDrive,folder:f.client_folder??s.folder });
    await transaction(this.pool,async db => {
      // Serialize the last comparison with begin() and seal the ledger in the same transaction.
      await db.query('SELECT id FROM intake_rooms WHERE id=$1 FOR UPDATE',[s.room]);
      const current = (await db.query(`SELECT id,stage FROM intake_receipts WHERE room=$1 AND stage NOT IN ('discarded','rejected') ORDER BY id`,[s.room])).rows;
      ensure(files.length === current.length && files.every((f,i) => f.id === current[i].id && current[i].stage==='received'),409);
      await this.hooks.done(s.owner,s.matter,db);
      await audit(db,s.id,'done');
    });
  }

  async download(owner: string, matter: string, driveId: string) {
    const file: Stored = (await this.pool.query(`SELECT r.drive_id AS "driveId",r.revision,r.size,r.sha256,
      COALESCE(r.client_folder,m.folder) AS folder,CASE WHEN r.client_folder IS NOT NULL THEN m.folder END AS "matterFolder",
      w.shared_drive AS "sharedDrive"
      FROM intake_receipts r JOIN intake_rooms m ON m.id=r.room AND m.provisioned
      JOIN intake_workspaces w ON w.owner=m.owner AND w.shared_drive=m.shared_drive
      WHERE r.drive_id=$1 AND m.owner=$2 AND m.matter=$3 AND r.revision IS NOT NULL
      AND (r.client_folder IS NULL OR EXISTS (SELECT FROM intake_sections c
        WHERE c.room=m.id AND c.category='client' AND c.ready AND c.folder=r.client_folder))`,[driveId,owner,matter])).rows[0];
    ensure(file,404);
    return this.vault.download(file);
  }

  async shared(s: Session, input: unknown) {
    const id = uuid(input);
    const generated = await openGenerated(this.pool,this.vault,s,id);
    if (generated) return generated;
    if (!s.profile || (!s.whole && !s.files?.includes(id))) {
      await audit(this.pool,s.id,'download_denied',id);
      ensure(false,403);
    }
    const row = (await this.pool.query(`SELECT r.name,r.size,r.drive_id FROM intake_receipts r
      JOIN intake_passes p ON p.room=r.room AND p.id=$3
      WHERE r.id=$1 AND r.room=$2 AND r.stage='received' AND p.profile IS NOT NULL AND p.recipient=$4
      AND p.revoked IS NULL AND p.expires>now() AND p.session_until>now() AND p.session_hash IS NOT NULL
      AND (p.whole OR r.id=ANY(p.files))`,[id,s.room,s.id,s.recipient])).rows[0];
    ensure(row,404);
    await audit(this.pool,s.id,'download_requested',id);
    const stream = await this.download(s.owner,s.matter,row.drive_id);
    return { name: row.name as string, size: row.size as number, stream, id };
  }
}
