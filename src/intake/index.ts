import type { Draft } from '../store.ts';
import { publish } from './matter-files.ts';
import type {Pool,PoolClient} from 'pg';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {open as openFile,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensure,schema,transaction} from './access.ts';
import {chunkSize,DriveNotReady,matterVault,scan,Vault} from './storage.ts';
import {metadata} from './uploads.ts';
import {provision} from './workspace.ts';
import {address} from '../handoff/mail.ts';
import type {Ledger} from '../review/ledger.ts';
import {DocumentError} from '../docx.ts';

export const link=(folder:string)=>'https://drive.google.com/drive/folders/'+encodeURIComponent(folder);
type Room={id:string;folder:string;shared_drive:string;uploads:string;client_email:string;sync_due:Date|null;synced:Date|null;sync_failed:boolean};
type Input=Awaited<ReturnType<Vault['listInputs']>>[number];

export class Intake {
  pool:Pool;
  env:NodeJS.ProcessEnv;
  db:Ledger;
  constructor(db:Ledger,env:NodeJS.ProcessEnv){this.pool=db.pool;this.env=env;this.db=db;}
  async migrate(){await this.pool.query(schema);}
  async room(owner:string,matter:string,q:Pool|PoolClient=this.pool){
    return (await q.query<Room>(`SELECT r.*,s.folder AS uploads FROM intake_rooms r
      JOIN intake_workspaces w ON w.owner=r.owner AND w.shared_drive=r.shared_drive
      JOIN intake_sections s ON s.room=r.id AND s.category='client' AND s.ready
      WHERE r.owner=$1 AND r.matter=$2 AND r.provisioned AND w.principal=$3`,
    [owner,matter,new Vault(this.env).principal()])).rows[0];
  }
  async connect(owner:string,matter:string,email:string,revision?:number,decision?:string){
    return transaction(this.pool,async q=>{
      const current=await this.db.owned(owner,matter,q,true);
      ensure(revision===undefined||current.revision===revision,409);
      const vault=await matterVault(q,this.env,owner,matter);
      email=address(email);
      ensure(email&&email!==vault.principal(),403);
      // Keep the matter locked across the separately committed, retry-safe Drive IDs and email pin.
      // Under the same verified claim, retry a transient setup failure once.
      // Provision reuses committed Drive IDs and rechecks parents and permissions.
      // No client grant has been attempted at this point.
      const setup=()=>provision(this.pool,vault,owner,matter);
      const {id}=await setup().catch(async error=>{
        if(!(error instanceof DriveNotReady))throw error;
        await delay(750);
        return setup();
      });
      ensure((await this.pool.query(`UPDATE intake_rooms SET client_email=$2 WHERE id=$1
        AND (client_email IS NULL OR client_email=$2)`,[id,email])).rowCount,409);
      await q.query('SELECT id FROM intake_rooms WHERE id=$1 FOR UPDATE',[id]);
      const room=await this.room(owner,matter,q),drive=await matterVault(q,this.env,owner,matter);
      ensure(room&&room.client_email===email,403);
      await drive.folder(room.shared_drive,room.uploads,false,room.folder);
      if(!room.sync_due){
        try{
          await drive.share(room.folder,email,'reader');
          await drive.share(room.uploads,email,'writer');
        }catch{
          // Remove the root first so an inherited reader is never mistaken for a direct grant.
          const cleaned=await Promise.allSettled([drive.remove(room.folder,email)]);
          const child=await drive.remove(room.uploads,email).then(()=>true,()=>false);
          if(cleaned[0].status==='rejected'||!child)
            throw new DocumentError('Drive setup incomplete. Some access may remain. Check permissions before retrying.');
          throw new DocumentError('Google did not confirm both permissions. Setup rolled back. Request a fresh approval.');
        }
      }
      await q.query("UPDATE intake_rooms SET sync_due=now(),watch_until=now()+interval '30 days' WHERE id=$1",[id]);
      if(decision)await q.query("UPDATE drive_actions SET outcome='completed' WHERE decision=$1",[decision]);
      return {folder:link(room.folder),upload:link(room.uploads),email};
    });
  }
  async links(owner:string,matter:string,q:Pool|PoolClient=this.pool){
    const room=await this.room(owner,matter,q);
    if(!room?.client_email||!room.sync_due)return {connected:false};
    return {connected:true,folder:link(room.folder),upload:link(room.uploads),email:room.client_email,
      lastChecked:room.synced,checkFailed:room.sync_failed};
  }
  async saveDraft(owner:string, matter:string, draft:Draft) {
    const {id} = await this.db.owned(owner,matter);
    if (draft.owner !== owner || !(await this.links(owner,id)).connected)
      throw new DocumentError('Draft not saved. Check the existing shared Drive connection for this matter.');
    // Version zero is independent of review revisions. A stable name binds retries
    // to the same Drive file even after the underlying matter advances.
    const title = draft.input.title.replace(/[^\p{L}\p{N} _()-]/gu,' ').replace(/\s+/g,' ').trim();
    const name = (Array.from(title).slice(0,40).join('').trim() || 'Teya draft')+' - '+draft.id.slice(0,16)+'.docx';
    await publish(this.pool,this.env,owner,id,0,[{category:'draft',name,bytes:draft.bytes}]);
    return {status:'saved_to_drive',draft_id:draft.id,matter_id:id,folder:'03 Drafts & Revisions',filename:name};
  }
  async refresh(owner:string,matter:string,done=false){
    try{
      return await transaction(this.pool,async q=>{
        const room=await this.room(owner,matter,q);
        ensure(room?.client_email&&room.sync_due,409);
        await q.query('SELECT id FROM intake_rooms WHERE id=$1 FOR UPDATE',[room.id]);
        const vault=await matterVault(q,this.env,owner,matter);
        const pending=[{parents:[room.uploads],prefix:''}];
        const files:{file:Input;parents:string[];name:string}[]=[];
        const seen=new Set<string>();
        let total=0;
        while(pending.length){
          const {parents,prefix}=pending.shift()!;
          ensure(parents.length<=16&&seen.size<=2000,413);
          await vault.validatePath(room.shared_drive,room.folder,parents);
          const items=await vault.listInputs(room.shared_drive,parents.at(-1)!);
          for(const file of items){
            ensure(!seen.has(file.id)&&seen.size<2000,409);
            seen.add(file.id);
            if(file.folder){pending.push({parents:[...parents,file.id],prefix:prefix+file.name+' / '});continue;}
            files.push({file,parents,name:prefix+file.name});
          }
        }
        // Keep distinct earlier versions in the evidence trail. Never silently lose a source.
        let added=0,unsupported=0;
        const current:string[]=[];
        const previous=await q.query("SELECT drive_id FROM intake_receipts WHERE room=$1 AND source_id IS NOT NULL AND stage='received'",[room.id]);
        const known=new Set(previous.rows.map(r=>r.drive_id));
        files.sort((a,b)=>Number(known.has(b.file.id+':'+b.file.revision))-Number(known.has(a.file.id+':'+a.file.revision))||a.file.id.localeCompare(b.file.id));
        for(const {file,parents,name} of files){
          const revision=file.revision||'unsupported';
          let meta;
          try{meta=metadata(file.name,file.size);}catch{ /* flag unsupported input below */ }
          const readable=meta&&total+meta.size<=2048*chunkSize&&file.revision&&/^[a-f0-9]{64}$/.test(file.sha256??'')&&!file.mime.startsWith('application/vnd.google-apps.');
          const key=file.id+':'+revision;
          current.push(key);
          if(!readable)unsupported++;else total+=file.size;
          const {rows:[receipt]}=await q.query(`INSERT INTO intake_receipts(id,room,name,mime,size,position,stage,drive_id,revision,sha256,source_id,path_ids)
            VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11)
            ON CONFLICT(room,source_id,revision) DO UPDATE SET path_ids=EXCLUDED.path_ids,stage=EXCLUDED.stage,
              name=CASE WHEN intake_receipts.size=0 THEN EXCLUDED.name ELSE intake_receipts.name END,
              mime=CASE WHEN intake_receipts.size=0 THEN EXCLUDED.mime ELSE intake_receipts.mime END,
              size=CASE WHEN intake_receipts.size=0 THEN EXCLUDED.size ELSE intake_receipts.size END
            RETURNING id`,[randomUUID(),room.id,name,meta?.mime||file.mime,meta?.size||0,readable?'received':'unsupported',key,revision,file.sha256,file.id,JSON.stringify(parents)]);
          if(!readable||!meta)continue;
          if(await this.db.receipt(owner,matter,{driveId:receipt.id,name:meta.name,location:name,mime:meta.mime,size:meta.size,sha256:file.sha256},q))added++;
        }
        await q.query(`UPDATE intake_receipts SET stage=CASE WHEN source_id=ANY($3::text[]) THEN 'discarded' ELSE 'missing' END
          WHERE room=$1 AND source_id IS NOT NULL AND drive_id<>ALL($2::text[])`,[room.id,current,files.map(f=>f.file.id)]);
        if(done||(!added&&!unsupported&&files.length)){
          const any=(await q.query('SELECT FROM cr_files WHERE matter=$1 LIMIT 1',[matter])).rowCount;
          if(any)await this.db.finish(owner,matter,undefined,undefined,q);
        }
        await q.query(`UPDATE intake_rooms SET synced=now(),sync_failed=false,sync_due=now()+interval '90 seconds',
          watch_until=CASE WHEN $2 OR $3>0 THEN now()+interval '30 days' ELSE watch_until END WHERE id=$1`,[room.id,done,added]);
        return {files:files.length,added,unsupported};
      });
    }catch(error){
      await this.pool.query("UPDATE intake_rooms SET sync_failed=true,sync_due=now()+interval '2 minutes' WHERE owner=$1 AND matter=$2 AND sync_due IS NOT NULL",[owner,matter]);
      if(error instanceof DocumentError)throw error;
      throw new DocumentError('Drive could not confirm the file list. Check the signed-in account and retry.');
    }
  }
  async poll(){
    const {rows}=await this.pool.query(`WITH next AS (SELECT id FROM intake_rooms WHERE client_email IS NOT NULL AND sync_due<=now()
      AND watch_until>now() ORDER BY sync_due LIMIT 3 FOR UPDATE SKIP LOCKED)
      UPDATE intake_rooms r SET sync_due=now()+interval '5 minutes' FROM next WHERE r.id=next.id RETURNING r.owner,r.matter`);
    for(const row of rows)await this.refresh(row.owner,row.matter).catch(()=>console.warn('Drive refresh deferred.'));
  }
  async download(owner:string,matter:string,receipt:string){
    const room=await this.room(owner,matter);
    ensure(room?.client_email,403);
    const {rows:[file]}=await this.pool.query(`SELECT source_id AS "driveId",revision,name,mime,size,sha256,path_ids FROM intake_receipts
      WHERE room=$1 AND id=$2 AND stage IN ('received','discarded') AND source_id IS NOT NULL`,[room.id,receipt]);
    ensure(file&&file.path_ids?.[0]===room.uploads,403);
    const vault=await matterVault(this.pool,this.env,owner,matter);
    const open=()=>vault.source({...file,folder:file.path_ids.at(-1),sharedDrive:room.shared_drive},room.folder,file.path_ids);
    // Use one download. Unlink the private worker file immediately, then pass the
    // exact scanned bytes to extraction even if the client edits the Drive file.
    const path=join(tmpdir(),'cleo-input-'+randomUUID());
    const spool=await openFile(path,'wx+',0o600);
    let stream:Readable|undefined;
    try{
      await unlink(path);
      stream=Readable.fromWeb(await open() as import('node:stream/web').ReadableStream<Uint8Array>);
      const iterator=stream[Symbol.asyncIterator]();
      let remaining=Buffer.alloc(0),position=0;
      const digest=await scan(this.env,{...file,id:receipt,name:file.name.split(' / ').at(-1)},async offset=>{
        ensure(offset===position);
        const block=Buffer.alloc(Math.min(chunkSize,file.size-position));
        for(let i=0;i<block.length;){
          if(!remaining.length){
            const next=await iterator.next();
            ensure(!next.done&&next.value.length);
            remaining=next.value;
          }
          const n=remaining.copy(block,i);
          remaining=remaining.subarray(n);i+=n;
        }
        await spool.writeFile(block);
        position+=block.length;
        return block;
      });
      ensure(digest===file.sha256&&position===file.size&&!remaining.length&&(await iterator.next()).done);
      return Readable.toWeb(spool.createReadStream({start:0,autoClose:true})) as ReadableStream<Uint8Array>;
    }catch(error){
      await spool.close();throw error;
    }finally{stream?.destroy();}
  }
}
