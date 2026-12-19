import { createHmac } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Draft, Output } from '../store.ts';
import { equalSecret } from '../workflow.ts';
import { publish } from '../intake/matter-files.ts';
import type { Proof } from './approvals.ts';
import type { Matter } from './ledger.ts';
import type { Review } from './index.ts';

type Artifact = Draft | Output;
type SaveResult = {status:'saved_to_drive'|'not_saved'|'publication_unconfirmed'|'opted_out'; instruction:string};
export type DraftSave = {key?:string; skip?:true; write:(file:Artifact)=>Promise<SaveResult>};

function privateDraftChannel(context?:Proof) {
  const c=context?.channel as {channel?:string;isDirect?:boolean;messageId?:unknown}|undefined;
  const lifecycle=context as (Proof&{heldBack?:boolean;silent?:boolean;internal?:boolean})|undefined;
  if(context?.preflight||context?.approval!==undefined||lifecycle?.heldBack||lifecycle?.silent||lifecycle?.internal||
    c?.channel!=='imessage'||c.isDirect!==true)return;
  return c;
}

export function privateDraftTurn(context?:Proof) {
  const c=privateDraftChannel(context);
  if(typeof c?.messageId!=='string'||c.messageId.length>512)return;
  return c.messageId.trim()||undefined;
}

// The worker must set skip_drive for any explicit opt-out. The platform-stamped
// text and conversation history also guard common direct opt-outs and cancellation.
const inboundText=(context?:Proof)=>(context?.channel as {inboundText?:unknown}|undefined)?.inboundText;
export function hasDraftTurnText(context?:Proof,text?:unknown) {
  return [text,inboundText(context)].some(value=>typeof value==='string'&&value.trim().length>0);
}
export function draftDriveOptOut(context?:Proof, text?:unknown) {
  const optedOut=(value:unknown)=>typeof value==='string'&&
    /\b(?:chat[ -]only|keep (?:it|this) (?:in (?:this )?chat|private|out of (?:google )?drive)|(?:no|skip) (?:google )?drive|(?:do not|don['’]t|never) (?:save|upload|publish|put|copy|share)[^.!?\n]{0,80}(?:drive|folder)|(?:do not|don['’]t) (?:save|upload|publish|share)(?:\s+(?:it|(?:this|the)(?: (?:draft|file|version))?))?(?=[.!?\n]|$))\b/iu.test(value);
  return optedOut(inboundText(context))||optedOut(text);
}

function seal(secret:string,parts:unknown[]) {
  return createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex');
}

function scopeToken(secret:string,m:Matter,turn:string) {
  return seal(secret,['draft-save-scope/v1',m.owner,m.id,m.revision,turn]);
}

export async function confirmedDraftScope(review:Review,m:Matter,context?:Proof) {
  const turn=privateDraftTurn(context),secret=review.intake.env.INTAKE_SECRET;
  if(!turn||!secret)return;
  try{
    const room=await review.intake.room(m.owner,m.id);
    if(room?.client_email&&room.sync_due&&!room.sync_failed)
      return scopeToken(secret,m,turn);
  }catch{/* Still return normal review status without a write capability. */}
}

const notSaved:SaveResult={status:'not_saved',instruction:'Not saved to Drive. Continue normal permitted chat delivery. For the same drafting turn, verify the confirmed matter and refresh its Drive scope before retrying the unchanged generation request. Do not regenerate or upload an older file.'};
const missingScope:SaveResult={status:'not_saved',instruction:'No verified matter was bound when this file was generated. Continue normal permitted chat delivery. If this is matter work, report that it was not saved and resolve the intended matter before the next new revision. Do not regenerate, bind or upload this unscoped artifact on retry.'};
const optedOut:SaveResult={status:'opted_out',instruction:'No Drive save requested for this file. Continue normal permitted chat delivery.'};
const unconfirmed:SaveResult={status:'publication_unconfirmed',instruction:'Drive save not confirmed. Continue normal permitted chat delivery. Check the same matter before retrying the unchanged request in this turn. Never report a confirmed save or create a substitute.'};
const notNew:SaveResult={status:'not_saved',instruction:'No additional Drive write. This is a stored artifact from a different generation scope. Do not recreate, move or retroactively copy it.'};
const result=(status:SaveResult):DraftSave=>({write:async()=>status});

export async function prepareDraftSave(review:Review|undefined,owner:string,scope:unknown,skip:unknown,
  context?:Proof,googleReview=false):Promise<DraftSave|undefined> {
  if(skip===true||draftDriveOptOut(context))return {...result(optedOut),skip:true};
  const turn=privateDraftTurn(context),history=review?.history;
  const latest=async()=>{
    if(!turn||!history)return notSaved;
    const last=await history.latest(owner).catch(()=>undefined);
    if(last?.id!==turn||!hasDraftTurnText(context,last.text))return notSaved;
    if(draftDriveOptOut(context,last.text))return optedOut;
  };
  // The existing Google review export is independent of matter scope. It must
  // still honor a verified history opt-out even when no matter save is possible.
  const unbound=():DraftSave=>({write:async file=>{
    if(googleReview&&await latest()===optedOut)return optedOut;
    return file.driveKey?unconfirmed:missingScope;
  }});
  if(scope===undefined)return privateDraftChannel(context)?unbound():undefined;
  const input=scope as {matter_id?:unknown;token?:unknown}|null;
  const secret=review?.intake?.env.INTAKE_SECRET;
  if(!review||!secret||!turn||!input||typeof input.matter_id!=='string')return unbound();
  const {intake,db}=review;
  const m=await db.owned(owner,input.matter_id).catch(()=>undefined);
  if(!m)return unbound();
  if(input.token!==undefined&&
    (typeof input.token!=='string'||!equalSecret(input.token,scopeToken(secret,m,turn))))return unbound();
  // Persist the original generation scope, even when Drive is temporarily
  // unavailable. Never bind an existing draft to a new turn or destination.
  const key=seal(secret,['draft-save-origin/v1',owner,m.id,m.revision,turn]);
  return {key,write:async file=>{
    const belongs=file.owner===owner&&file.driveKey===key;
    const eligible=belongs&&input.token!==undefined&&!!history;
    const blocked=(eligible||googleReview)?await latest():undefined;
    if(blocked===optedOut)return optedOut;
    if(!belongs)return notNew;
    if(!eligible||blocked)return notSaved;
    try{
      const room=await intake.room(owner,m.id);
      if(!room?.client_email||!room.sync_due||room.sync_failed)return notSaved;
      const current=async(q:PoolClient)=>{
        const {rowCount}=await q.query(`SELECT FROM intake_rooms WHERE id=$1 AND owner=$2 AND matter=$3
          AND folder=$4 AND shared_drive=$5 AND client_email=$6 AND provisioned
          AND sync_due IS NOT NULL AND NOT sync_failed FOR SHARE NOWAIT`,
        [room.id,owner,m.id,room.folder,room.shared_drive,room.client_email]);
        return !!rowCount&&!await latest();
      };
      const name=('sourceId' in file?'Teya redline - ':'Teya draft - ')+file.id+'.docx';
      await publish(intake.pool,intake.env,owner,m.id,0,[{name,bytes:file.bytes,category:'draft'}],true,current,{
        roomId:room.id,folder:room.folder,sharedDrive:room.shared_drive,matterRevision:m.revision
      });
      return {status:'saved_to_drive',instruction:'Verified in 03 Drafts & Revisions. Continue normal permitted chat delivery. Do not share links or grant access.'};
    }catch{
      return unconfirmed;
    }
  }};
}
