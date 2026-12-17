import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { ensure, transaction } from './access.ts';
import type { Vault } from './storage.ts';

const sections = { client:'01 Client Documents', review:'02 Teya Review & Findings', draft:'03 Drafts & Revisions' };

// An existing Drive can predate the section folders. Initialize the new
// folders on first write for these rooms.
export async function initializeSections(pool:Pool,vault:Vault,owner:string,matter:string,room:string) {
  const {rows:[current]} = await pool.query(`SELECT EXISTS (
      SELECT 1 FROM intake_sections s WHERE s.room=r.id AND s.ready
    ) AS initialized FROM intake_rooms r WHERE r.id=$1 AND r.owner=$2 AND r.matter=$3 AND r.provisioned`,
    [room,owner,matter]);
  ensure(current,404);
  if (!current.initialized) ensure((await provision(pool,vault,owner,matter)).id===room,503);
}

// Scope provisioning to the authenticated tester. Client-supplied names, Drive
// IDs and matter IDs never select or create another tester's workspace.
export async function provision(pool: Pool, vault: Vault, owner: string, matter: string) {
  ensure(owner && matter);
  const principal = vault.principal();
  // Commit before the first network call. All workers replay exactly this ID,
  // even when a successful Google response never reaches this process.
  await pool.query(`INSERT INTO intake_workspaces(owner,principal,request_id)
    VALUES($1,$2,$3) ON CONFLICT(owner) DO NOTHING`,[owner,principal,randomUUID()]);
  const sharedDrive: string = await transaction(pool,async db => {
    const { rows:[workspace] } = await db.query('SELECT * FROM intake_workspaces WHERE owner=$1 FOR UPDATE',[owner]);
    ensure(workspace?.principal === principal,503);
    if (workspace.shared_drive) return workspace.shared_drive;
    const drive = await vault.createDrive(workspace.request_id);
    await db.query('UPDATE intake_workspaces SET shared_drive=$2 WHERE owner=$1',[owner,drive]);
    return drive;
  });
  const room = await transaction(pool,async db => {
    // Allocate at most one folder per matter and persist its ID before creation.
    const {rowCount} = await db.query(`SELECT 1 FROM intake_workspaces
      WHERE owner=$1 AND shared_drive=$2 AND principal=$3 FOR UPDATE`,[owner,sharedDrive,principal]);
    ensure(rowCount,503);
    const {rows:[current]} = await db.query('SELECT * FROM intake_rooms WHERE owner=$1 AND matter=$2',[owner,matter]);
    if (current) {
      ensure(current.shared_drive === sharedDrive,503);
      return current;
    }
    const folder = await vault.allocate();
    return (await db.query(`INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive)
      VALUES($1,$2,$3,$4,$5) RETURNING *`,[randomUUID(),owner,matter,folder,sharedDrive])).rows[0];
  });
  // Persist section IDs before asking Drive to create anything. A timeout after
  // a successful create can safely replay the same IDs without duplicate folders.
  await transaction(pool,async db => {
    await db.query('SELECT id FROM intake_rooms WHERE id=$1 FOR UPDATE',[room.id]);
    const {rows} = await db.query('SELECT * FROM intake_sections WHERE room=$1',[room.id]);
    for (const category of Object.keys(sections)) {
      if (rows.some(s=>s.category===category)) continue;
      const folder = await vault.allocate();
      await db.query(`INSERT INTO intake_sections(room,category,folder)
        VALUES($1,$2,$3)`,[room.id,category,folder]);
    }
  });
  return transaction(pool,async db => {
    const {rows:[current]} = await db.query(`SELECT provisioned FROM intake_rooms
      WHERE id=$1 AND owner=$2 AND matter=$3 AND folder=$4 AND shared_drive=$5 FOR UPDATE`,
      [room.id,owner,matter,room.folder,sharedDrive]);
    ensure(current,503);
    await vault.folder(sharedDrive,room.folder,!current.provisioned,undefined,'Teya matter '+matter.slice(0,8));
    const {rows:children} = await db.query('SELECT * FROM intake_sections WHERE room=$1',[room.id]);
    ensure(children.length===Object.keys(sections).length,503);
    for (const child of children) {
      await vault.folder(sharedDrive,child.folder,!child.ready,room.folder,sections[child.category as keyof typeof sections]);
      if (!child.ready) await db.query('UPDATE intake_sections SET ready=true WHERE room=$1 AND folder=$2',[room.id,child.folder]);
    }
    if (!current.provisioned) await db.query('UPDATE intake_rooms SET provisioned=true WHERE id=$1',[room.id]);
    return { id:room.id as string };
  });
}
