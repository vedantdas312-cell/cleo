import {postpone,resumeAt} from './quiet.ts';
import type { PoolClient } from 'pg';
import type { Ledger, Job, Matter } from './ledger.ts';

export type Outreach = {
  notify:(owner:string,message:string)=>Promise<string>;
  voiceAvailable?:boolean;
  callAvailable?:boolean;
};

type Medium='voice'|'call'|'text';

// Reference only the verified direct conversation. Never feed legal documents, quoted
// emails, filenames or model-authored instructions to the messaging agent as commands.
function clarification(question:string) {
  if (/\b(payment|tranche|funds?)\b/i.test(question) && /\b(received|paid|transferred)\b/i.test(question))
    return 'Which payments have actually arrived, and when?';
  if (/\b(signed|executed|signature)\b/i.test(question))
    return 'Which version, if any, did you sign?';
  if (/\b(approval|approved|consent)\b/i.test(question))
    return 'Which approvals are confirmed, and which are still pending?';
  return 'Could you check the open question in this chat and reply here?';
}

async function currentNotice(q:PoolClient,job:Job,current:Matter) {
  const {ref}=job;
  if (!current.updates || !current.sealed || job.revision!==current.revision) return;
  const {rows:[stage]}=await q.query(`SELECT
    EXISTS (SELECT 1 FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='report' AND state='done') AS ready,
    EXISTS (SELECT 1 FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='analyze') AS analyzing,
    EXISTS (SELECT 1 FROM intake_rooms i JOIN intake_receipts r ON i.id=r.room
      WHERE i.owner=$3 AND i.matter=$4 AND r.stage NOT IN ('discarded','received')) AS outstanding`,
    [current.id,current.revision,current.owner,current.id]);
  if (stage.outstanding) return ref==='reviewed' ?
    {message:'There are outstanding uploads. Check the Drive folder for files needing attention. The review is partial.',question:false}:undefined;
  if (ref==='received') return !stage.analyzing && !stage.ready ?
    {message:'Your file list is confirmed. I’ll check each document and flag anything I can’t read.',question:false}:undefined;
  const {rows:[r]}=await q.query(`SELECT count(*)::int n,count(p.note)::int reviewed FROM cr_pages p
    JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1`,[current.id]);
  if (ref==='coverage') return !stage.ready ?
    {message:'I’ve reviewed '+r.reviewed+' of '+r.n+' evidence units. I’m cross-checking the terms and exceptions now.',question:false}:undefined;
  if (!stage.ready || !['reviewed','reminder'].includes(ref)) return;
  const {rows:[v]}=await q.query(`SELECT count(*)::int AS n,
    count(*) FILTER(WHERE result->>'verified'='true')::int AS confirmed,
    (array_agg(result->>'question' ORDER BY CASE result->>'priority' WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,id)
     FILTER(WHERE length(trim(result->>'question'))>0))[1] AS question
    FROM cr_jobs WHERE matter=$1 AND revision=$2 AND kind='verify' AND state='done'`,[current.id,current.revision]);
  if(ref==='reminder' && !v.question)return;
  const message=ref==='reminder'?'One question is still open. ':r.reviewed<r.n?'Some evidence needs attention. The review is partial. ':
    !v.n||v.confirmed<v.n||v.question?'Some conclusions still need human review. ':'The preliminary review is ready to inspect. ';
  return {message:message+(v.question?clarification(v.question):'I can show the current checks here.'),question:!!v.question};
}

function mediumAllowed(m:Matter,medium:Medium,svc:Outreach) {
  if (!m.updates) return false;
  if (medium==='voice') return !!m.voice_notes && svc.voiceAvailable===true;
  if (medium==='call') return !!m.call_once && svc.callAvailable===true;
  return true;
}

async function reserve(ledger:Ledger,job:Job,m:Matter,svc:Outreach):Promise<Medium> {
  return ledger.tx(async q=>{
    const current=await ledger.owned(m.owner,m.id,q,true);
    const valid=await q.query("SELECT 1 FROM cr_jobs WHERE id=$1 AND lease=$2 AND state='running'",[job.id,job.lease]);
    if(!valid.rowCount) return 'text';
    const notice=await currentNotice(q,job,current);
    if(!notice) return 'text';
    const {rows}=await q.query('SELECT job,medium,slot FROM cr_contact_slots WHERE matter=$1',[m.id]);
    // A previous attempt that provably did not deliver can reuse its original slot.
    const existing=rows.find(r=>r.job===job.id);
    if(existing)return existing.medium;
    if(job.ref==='reminder'&&(!notice.question||!mediumAllowed(current,'call',svc)))return 'text';
    const candidate=job.ref==='reminder'?'call':'voice';
    const slot=(candidate==='call'?[1]:[1,2,3,4]).find(i=>!rows.some(r=>r.medium===candidate&&r.slot===i));
    if (!mediumAllowed(current,candidate,svc)||!slot) return 'text';
    await q.query('INSERT INTO cr_contact_slots(job,matter,medium,slot) VALUES($1,$2,$3,$4)',[job.id,m.id,candidate,slot]);
    return candidate;
  });
}

// Keiki's notice endpoint schedules an agent turn. Even "ran" is not confirmation
// that the intended media was delivered. Never promote it to a delivery receipt.
export async function prepareNotice(ledger:Ledger,job:Job,m:Matter,svc:Outreach) {
  const reserved=await reserve(ledger,job,m,svc);
  return async(q:PoolClient,current:Matter)=>{
    const notice=await currentNotice(q,job,current);
    // Never reclaim an uncertain send (including a timeout or interrupted transaction).
    const release=()=>q.query('DELETE FROM cr_contact_slots WHERE matter=$1 AND job=$2',[current.id,job.id]);
    if(!notice){
      await release();
      return {delivery:current.updates?'superseded':'skipped'};
    }
    const due=resumeAt(current.quiet);
    if(due){await release();return postpone(q,job,due);}
    // The matter lock serializes stop requests, new uploads, answers and delivery.
    const medium=mediumAllowed(current,reserved,svc)?reserved:'text';
    if (reserved!==medium) await release();
    const instruction=medium==='call'?'The client opted in to one call. If outbound calling is available, make one call to this same verified contact only. No redial. Otherwise send one private text. ':
      medium==='voice'?'The client opted in to voice notes. Send one short native voice note if supported, otherwise one text. Do not call. ':
      'Send only a private text. Do not call or send audio. ';
    const visual=job.ref==='reviewed'&&await q.query(`SELECT FROM cr_jobs WHERE matter=$1 AND revision=$2
      AND state='done' AND kind='verify' AND result->'verified'='true'::jsonb LIMIT 1`,[current.id,current.revision]);
    const prompt=job.ref==='coverage'?
      ' Also call review_status for matter '+current.id+' and present its progress snapshot to this same thread now. Send a returned web_url separately in text. Never speak links or IDs.':
      visual&&visual.rowCount?
      ' Also call review_findings for matter '+current.id+' now. If a walkthrough is returned, present it and send unlock_code separately as private text. Never speak the code or read IDs aloud.':'';
    const channelInstruction=prompt&&medium==='text'?'Send a private text. Do not call or send audio. ':instruction;
    const delivery=await svc.notify(m.owner,channelInstruction+notice.message+prompt);
    if (['unavailable','not_configured'].includes(delivery)) {
      await release();
      if(job.attempts<5) await q.query(`UPDATE cr_jobs SET state='pending',due=now()+attempts*interval '1 minute',lease=NULL
        WHERE id=$1 AND lease=$2`,[job.id,job.lease]);
    }
    if (job.ref==='reviewed' && notice.question && ['queued','accepted_for_agent'].includes(delivery)) {
      // A single, delayed reminder. A reply/late upload supersedes this revision.
      await q.query(`INSERT INTO cr_jobs(id,matter,revision,kind,ref,due)
        VALUES(gen_random_uuid(),$1,$2,'notice','reminder',now()+interval '2 hours') ON CONFLICT DO NOTHING`,[current.id,current.revision]);
    }
    return {delivery,requested_medium:medium};
  };
}
