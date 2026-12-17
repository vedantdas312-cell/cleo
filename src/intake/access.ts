import type { Pool, PoolClient } from 'pg';
import {createHash} from 'node:crypto';
import {DocumentError} from '../docx.ts';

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
CREATE TABLE IF NOT EXISTS intake_sections (
  room uuid NOT NULL REFERENCES intake_rooms(id),
  category text NOT NULL CHECK(category IN ('client','review','draft')),
  folder text UNIQUE NOT NULL, ready boolean NOT NULL DEFAULT false,
  PRIMARY KEY(room,category), UNIQUE(room,folder)
);
CREATE TABLE IF NOT EXISTS intake_outputs (
  id uuid PRIMARY KEY, room uuid NOT NULL, version int NOT NULL CHECK(version>=0),
  name text NOT NULL, size int NOT NULL CHECK(size>0), folder text NOT NULL,
  drive_id text UNIQUE NOT NULL, sha256 text NOT NULL, revision text,
  created timestamptz NOT NULL DEFAULT now(), published boolean NOT NULL DEFAULT false,
  FOREIGN KEY(room,folder) REFERENCES intake_sections(room,folder), UNIQUE(room,version,name),
  CHECK (NOT published OR revision IS NOT NULL)
);

ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS client_email text;
ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS sync_due timestamptz;
ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS synced timestamptz;
ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS sync_failed boolean NOT NULL DEFAULT false;
ALTER TABLE intake_rooms ADD COLUMN IF NOT EXISTS watch_until timestamptz;
CREATE TABLE IF NOT EXISTS drive_grants (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES intake_rooms(id), email text NOT NULL,
  expires timestamptz NOT NULL, revoked timestamptz, permission text, removed boolean DEFAULT false
);
-- NULL is explicitly revocable access. Keep legacy timed grants unchanged.
ALTER TABLE drive_grants ALTER COLUMN expires DROP NOT NULL;
CREATE TABLE IF NOT EXISTS drive_decisions (
  id uuid PRIMARY KEY, owner text NOT NULL, matter text NOT NULL, kind text NOT NULL,
  revision int NOT NULL, payload jsonb NOT NULL, expires timestamptz NOT NULL, used timestamptz
);
CREATE TABLE IF NOT EXISTS drive_actions(action text PRIMARY KEY,decision uuid NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS review_web (
  decision uuid PRIMARY KEY REFERENCES drive_decisions ON DELETE CASCADE,
  token_hash text UNIQUE NOT NULL, binding text NOT NULL, failures int NOT NULL DEFAULT 0,
  session_hash text, subject text
);
CREATE TABLE IF NOT EXISTS review_signins (
  decision uuid NOT NULL REFERENCES review_web(decision) ON DELETE CASCADE,
  session_hash text PRIMARY KEY, challenge text NOT NULL
);
CREATE TABLE IF NOT EXISTS review_accounts(account text PRIMARY KEY,subject text NOT NULL);
CREATE TABLE IF NOT EXISTS review_devices(
  token_hash text PRIMARY KEY, account text NOT NULL REFERENCES review_accounts,
  matter text NOT NULL, expires timestamptz NOT NULL
);
ALTER TABLE drive_actions ADD COLUMN IF NOT EXISTS via text DEFAULT 'vault';
ALTER TABLE drive_actions ADD COLUMN IF NOT EXISTS outcome text;
ALTER TABLE drive_actions ADD COLUMN IF NOT EXISTS notice text;
CREATE INDEX IF NOT EXISTS drive_decisions_matter ON drive_decisions(owner,matter);
CREATE TABLE IF NOT EXISTS intake_receipts (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES intake_rooms(id), name text NOT NULL,
  mime text NOT NULL, size int NOT NULL, position int NOT NULL DEFAULT 0,
  stage text NOT NULL DEFAULT 'uploading', created timestamptz NOT NULL DEFAULT now(),
  lease uuid, deadline timestamptz, sha256 text, drive_id text UNIQUE, revision text, transfer text
);
-- A NULL parent identifies pre-section uploads. Their pinned originals stay in place.
ALTER TABLE intake_receipts ADD COLUMN IF NOT EXISTS client_folder text REFERENCES intake_sections(folder);
CREATE INDEX IF NOT EXISTS intake_receipt_room ON intake_receipts(room,created);

ALTER TABLE intake_receipts ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE intake_receipts ADD COLUMN IF NOT EXISTS path_ids jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS drive_input ON intake_receipts(room,source_id,revision);
`;

export class Problem extends DocumentError {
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
