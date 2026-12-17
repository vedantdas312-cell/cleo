import type {Ledger,Matter} from './ledger.ts';
import {DocumentError} from '../docx.ts';
import {randomUUID} from 'node:crypto';
import {uuid} from '../intake/access.ts';

export type Proof={preflight?:boolean;approval?:{actionId?:string;decidedVia?:string};channel?:unknown};
export type Decision='drive'|'intro';
export type Approved={decisionId?:string;kind:Decision;data:Record<string,unknown>;details:string;revision:number};
type Payload=Record<string,unknown>;

// The card is a static Keiki policy over two literal arguments. Validate every
// visible character at preflight AND at execution against the stored proposal.
export async function propose(db:Ledger,m:Matter,kind:Decision,title:string,details:string,data:Payload={}){
  if(!details||details.length>8000||!title||title.length>180||/[\p{Cc}\p{Cf}]/u.test(title)||/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(details))
    throw new DocumentError('Approval cannot display the full details. No action was taken.');
  const id=randomUUID();
  await db.tx(async q=>{
    const current=await db.owned(m.owner,m.id,q,true);
    if(current.revision!==m.revision)throw new DocumentError('The matter changed. Prepare a new approval.');
    await q.query('DELETE FROM drive_decisions WHERE owner=$1 AND matter=$2 AND kind=$3 AND used IS NULL',[m.owner,m.id,kind]);
    await q.query(`INSERT INTO drive_decisions(id,owner,matter,kind,revision,payload,expires)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '15 minutes')`,[id,m.owner,m.id,kind,m.revision,{title,details,data}]);
  });
  return {status:'approval_required',approval_input:{matter_id:m.id,decision_id:id,title,details},
    instruction:'Call approve_review_action with these exact approval_input values. Keiki must show its native Face ID approval card. Do not treat chat text or a forwarded card as consent.'};
}

export async function consume(db:Ledger,m:Matter,input:Payload,context?:Proof){
  const channel=context?.channel as {channel?:string;isDirect?:boolean}|undefined;
  const proof=context?.approval;
  if(channel?.channel!=='imessage'||channel.isDirect!==true||
    (context?.preflight!==true&&(!proof||proof.decidedVia!=='keiki_vault'||typeof proof.actionId!=='string'||!proof.actionId.trim()||proof.actionId.length>200)))
    throw new DocumentError('This action requires a verified Keiki Vault approval in your direct iMessage conversation.');
  return db.tx(async q=>{
    const current=await db.owned(m.owner,m.id,q,true);
    const {rows:[row]}=await q.query(`SELECT kind,payload FROM drive_decisions WHERE id=$1 AND owner=$2 AND matter=$3
      AND revision=$4 AND expires>clock_timestamp() AND used IS NULL FOR UPDATE`,[uuid(input.decision_id),m.owner,m.id,current.revision]);
    if(row?.kind!=='intro'||row.payload.title!==input.title||row.payload.details!==input.details||input.matter_id!==m.id)
      throw new DocumentError('Approval is stale or changed. Request a fresh card.');
    if(context?.preflight===true)return;
    const used=await q.query('INSERT INTO drive_actions(action,decision,outcome) VALUES($1,$2,\'claimed\') ON CONFLICT DO NOTHING',[proof!.actionId,input.decision_id]);
    if(!used.rowCount)throw new DocumentError('This approval has already been used.');
    await q.query('UPDATE drive_decisions SET used=now() WHERE id=$1',[input.decision_id]);
    return {decisionId:String(input.decision_id),revision:current.revision,kind:row.kind as Decision,data:row.payload.data as Payload,details:row.payload.details as string};
  });
}
