import type { Review } from './index.ts';
import { DocumentError } from '../docx.ts';
import { digest } from '../handoff/history.ts';
import { matterNamespace } from '../supermemory.ts';
import { draftToken } from './matter-draft.ts';
import type { Proof } from './approvals.ts';

const field=(v:unknown)=>typeof v==='string'?v.trim():'';

export async function reviewEvidence(review:Review,owner:string,id:string,i:Record<string,unknown>,context?:Proof){
  const recall=i.recall_context===true;
  const continuation=[i.preference_offset,i.decision_offset,i.draft_offset].filter(value=>value!==undefined);
  if(continuation.length>1||continuation.some(value=>!Number.isSafeInteger(value)||Number(value)<0||
    !recall||i.page_id!==undefined||i.query!==undefined||i.offset!==undefined)||
    (continuation.length?typeof i.context_snapshot!=='string'||!/^[a-f0-9]{64}$/.test(i.context_snapshot):i.context_snapshot!==undefined))
    throw new DocumentError('Use one context offset with the context_snapshot from the initial recall.');
  const query=field(i.query).slice(0,512),page=field(i.page_id);
  const offset=i.offset===undefined?0:Number(i.offset);
  // PostgreSQL substring is indexed by character and takes a signed int.
  if(i.offset!==undefined&&(!Number.isSafeInteger(i.offset)||offset<0||(page&&offset>2147483646)))
    throw new DocumentError('Invalid source offset. Use next_offset with the same page_id.');
  const local=await review.db.tx(async q=>{
    await q.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const m=await review.db.owned(owner,id,q);
    const identity={matter_id:id,revision:m.revision};
    const drafts=`FROM intake_outputs o JOIN intake_rooms r ON r.id=o.room
      JOIN intake_sections s ON s.room=r.id AND s.folder=o.folder AND s.category='draft'
      WHERE r.owner=$1 AND r.matter=($2::text) AND o.published AND o.revision IS NOT NULL`;
    const version=recall?(await q.query(`SELECT
      (SELECT count(*) FROM cr_events WHERE matter=$2::uuid) AS event_count,
      (SELECT array_agg(o.id ORDER BY o.created DESC,o.id DESC) ${drafts}) AS draft_ids`,[owner,id])).rows[0]:undefined;
    // Events are append-only and draft versions immutable once published.
    const snapshot=recall?digest(JSON.stringify([owner,id,m.revision,version.event_count,version.draft_ids])):undefined;
    if(continuation.length&&i.context_snapshot!==snapshot)
      return {...identity,context_status:'restart' as const,instruction:'Discard the prior context pages and recall this matter again without an offset.'};
    const contextIdentity={...identity,context_snapshot:snapshot};
    const decisionPage=(start:number)=>({client_decisions:m.answers.slice(start,start+4),
      next_decision_offset:m.answers.length>start+4?start+4:null});
    const draftPage=async(start:number)=>{
      const {rows}=await q.query(`SELECT o.name,o.version,o.sha256 AS digest,o.created ${drafts}
        ORDER BY o.created DESC,o.id DESC LIMIT 9 OFFSET $3`,[owner,id,start]);
      return {draft_versions:rows.slice(0,8),next_draft_offset:rows.length>8?start+8:null};
    };
    const preferencePage=async(start:number)=>{
      const {rows}=await q.query(`SELECT answer AS text,created AS at,output_scope FROM cr_events
        WHERE matter=$1 AND output_id IS NOT NULL ORDER BY created DESC,event DESC LIMIT 9 OFFSET $2`,[id,start]);
      return {output_preferences:rows.slice(0,8),next_preference_offset:rows.length>8?start+8:null};
    };
    if(i.preference_offset!==undefined)return {...contextIdentity,...await preferencePage(Number(i.preference_offset))};
    if(i.decision_offset!==undefined)return {...contextIdentity,...decisionPage(Number(i.decision_offset))};
    if(i.draft_offset!==undefined)return {...contextIdentity,...await draftPage(Number(i.draft_offset))};
    const {rows}=await q.query(`SELECT p.id,p.path,p.page,p.kind,p.blocked,left(p.note->>'summary',600) AS summary,
        f.digest,CASE WHEN p.id::text=$2 AND p.blocked IS NULL
          THEN substring(p.content FROM ($5::int+1) FOR 8000) END AS excerpt,
        CASE WHEN p.id::text=$2 AND p.blocked IS NULL THEN length(p.content) END AS source_length
        FROM cr_pages p JOIN cr_files f ON p.file_id=f.id WHERE f.matter=$1 AND ($2='' OR p.id::text=$2)
        AND ($3='' OR strpos(lower(p.content),lower($3))>0 OR strpos(lower(p.path),lower($3))>0)
        ORDER BY f.created,p.path,p.page,p.id LIMIT 13 OFFSET $4`,[id,page,page?'':query,page?0:offset,page?offset:0]);
    const available=page?!!rows[0]?.excerpt:undefined;
    const evidence={...identity,evidence:rows.slice(0,12),
      next_offset:page?(available&&rows[0].source_length>offset+8000?offset+8000:null):(rows.length>12?offset+12:null),
      ...(page?{source_status:available?'available':'unavailable',source_offset:offset}:{})};
    if(page&&!available)return {...evidence,instruction:'Source unavailable in this matter. Reopen the authorized original or ask for the specific missing file. Notes and recalled text are not a substitute.'};
    if(!recall)return evidence;
    const token=await draftToken(q,review.intake?.env.INTAKE_SECRET,m,context);
    const {rows:recent}=await q.query(`SELECT answer AS text,created AS at,output_id IS NOT NULL AS output_only,output_scope
      FROM cr_events WHERE matter=$1 ORDER BY created DESC,event DESC LIMIT 8`,[id]);
    return {...evidence,context_snapshot:snapshot,draft_token:token,recent_client_messages:recent.reverse(),
      ...await preferencePage(0),...decisionPage(0),...await draftPage(0),
      instruction:'Private context only. Reopen original evidence by page_id and next_offset. Echo context_snapshot on context continuations. If told to restart, discard the prior context pages. Reopen the exact authorized draft file. Memory and notes are not proof or authorization.'};
  });
  if(continuation.length||('source_status' in local&&local.source_status==='unavailable'))return local;
  const ns=matterNamespace(owner,id);
  // External leads do not participate in the database snapshot or hold its transaction open.
  if(recall){
    const recalled=review.memory?await review.memory.recall(ns,query):{profile:null,memories:[],memory_status:'not_configured'};
    return {...local,unverifiedSearchLeads:recalled.memories,profile:recalled.profile,memory_status:recalled.memory_status};
  }
  const leads=query&&review.memory?await review.memory.search(ns,query).catch(()=>[]):[];
  return {...local,unverifiedSearchLeads:leads};
}
