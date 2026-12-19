import type { Pool, PoolClient } from 'pg';
import { createHmac } from 'node:crypto';
import { createDraftDocx, validateDraft } from '../draft-docx.ts';
import { draftGaps, repairDraft, revisit } from '../draft-readiness.ts';
import { publish } from '../intake/matter-files.ts';
import type { Intake } from '../intake/index.ts';
import { digest, type History } from '../handoff/history.ts';
import type { Proof } from './approvals.ts';
import type { Matter } from './ledger.ts';

function turn(context?:Proof) {
  const c=context?.channel as {channel?:string;isDirect?:boolean;messageId?:string}|undefined;
  if(context?.preflight||context?.approval||c?.channel!=='imessage'||!c.isDirect||typeof c.messageId!=='string')return;
  return c.messageId.trim()||undefined;
}

// Scope a recall to this client turn. Output-only corrections do not bump
// the factual review revision, so include the append-only event count too.
export async function draftToken(db:Pool|PoolClient,secret:string|undefined,m:Matter,context?:Proof) {
  const message=turn(context);
  if(!secret||!message||!m.sealed)return;
  const {rows:[state]}=await db.query(
    'SELECT revision,(SELECT count(*) FROM cr_events WHERE matter=$1) AS events FROM cr_matters WHERE id=$1 AND owner=$2 AND sealed',
    [m.id,m.owner]);
  if(state?.revision!==m.revision)return;
  return createHmac('sha256',secret).update(JSON.stringify(['draft',m.owner,m.id,m.revision,state.events,message])).digest('hex');
}

const clean=(s:string)=>s.replace(/\s+/gu,' ').trim();
async function sourcesCurrent(db:Pool|PoolClient,m:Matter,refs:unknown) {
  if(!Array.isArray(refs)||!refs.length||refs.some(r=>typeof r?.page_id!=='string'||
    typeof r.quote!=='string'||clean(r.quote).length<12))return false;
  const ids=[...new Set(refs.map(r=>r.page_id))];
  const {rows}=await db.query(
    `SELECT p.id,p.content FROM cr_pages p JOIN cr_files f ON p.file_id=f.id
     JOIN intake_rooms room ON room.matter=f.matter::text AND room.owner=$2
     WHERE f.matter=$1 AND p.id::text=ANY($3::text[]) AND p.blocked IS NULL AND p.note IS NOT NULL
       AND room.provisioned AND room.client_email IS NOT NULL AND NOT room.sync_failed
       AND EXISTS(SELECT FROM intake_receipts ir WHERE ir.room=room.id AND ir.stage='received' AND ir.sha256=f.digest)
       AND NOT EXISTS(SELECT FROM drive_grants g WHERE g.room=room.id AND NOT g.removed
          AND (g.expires IS NULL OR g.expires>clock_timestamp()))
       AND EXISTS(SELECT FROM cr_jobs j WHERE j.matter=f.matter AND j.revision=$4 AND j.kind='report'
          AND j.ref='preliminary' AND j.state='done')
       AND NOT EXISTS(SELECT FROM cr_jobs j WHERE j.matter=f.matter AND j.revision IN (0,$4)
          AND j.kind IN ('extract','read','analyze','verify') AND j.state<>'done')
       AND NOT EXISTS(SELECT FROM cr_files u LEFT JOIN cr_pages unit ON unit.file_id=u.id
          WHERE u.matter=f.matter AND (NOT u.processed OR unit.id IS NULL OR unit.blocked IS NOT NULL OR unit.note IS NULL))`,[m.id,m.owner,ids,m.revision]);
  const pages=new Map(rows.map(r=>[r.id,clean(r.content)]));
  return refs.every(r=>pages.get(r.page_id)?.includes(clean(r.quote)));
}

export async function matterDraft(intake:Intake,history:Pick<History,'latest'>|undefined,m:Matter,
  i:Record<string,unknown>,context?:Proof,write=publish) {
  const message=turn(context),{pool,env}=intake;
  const stale=()=>revisit('Recheck the current private turn, review completion, unshared client folder and source quotations with review_evidence (recall_context=true).');
  if(!message||!history||!i.draft_token||!m.sealed)return stale();
  const current=async(db:Pool|PoolClient)=>i.draft_token===await draftToken(db,env.INTAKE_SECRET,m,context)
    && await sourcesCurrent(db,m,i.sources);
  if(!await current(pool))return stale();
  const draft=validateDraft(i.draft);
  const gaps=draftGaps(draft);
  if(gaps.length)return repairDraft(gaps);
  const {bytes}=await createDraftDocx(draft);
  // refresh always lists Drive recursively. The optional third parameter seals
  // intake as complete even on new uploads; a draft request must not do that.
  const scan=await intake.refresh(m.owner,m.id);
  if(scan.added||scan.unsupported||!scan.files||!await current(pool))return stale();
  const latest=async()=>await history.latest(m.owner).then(row=>row.id===message,()=>false);
  if(!await latest())return stale();
  const name='Requested draft v'+m.revision+' - '+digest(message).slice(0,16)+'.docx';
  try {
    await write(pool,env,m.owner,m.id,m.revision,[{name,bytes,category:'draft'}],true,
      async db=>await current(db)&&await latest());
  } catch {
    return {status:'publication_unconfirmed',instruction:'Do not announce delivery or send an attachment. Check 03 Drafts & Revisions before retrying the same request.',name};
  }
  return {status:'published_draft',name,revision:m.revision,
    instruction:'Verified in 03 Drafts & Revisions. Use review_invitation destination=matter in this same private conversation. No attachment or public link.'};
}
