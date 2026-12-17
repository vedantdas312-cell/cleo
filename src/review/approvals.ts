import type {PoolClient} from 'pg';
import type {Ledger,Matter} from './ledger.ts';
import {DocumentError} from '../docx.ts';
import {randomUUID} from 'node:crypto';

export type Proof={preflight?:boolean;approval?:{actionId?:string;decidedVia?:string};channel?:unknown};
export type Decision='drive'|'intro';
export type Approved={decisionId?:string;kind:Decision;data:Record<string,unknown>;details:string;revision:number};
type Payload=Record<string,unknown>;

export async function propose(db:Ledger,m:Matter,kind:Decision,title:string,details:string,data:Payload={}){
  return db.tx(async q=>{
    const current=await db.owned(m.owner,m.id,q,true);
    if(current.revision!==m.revision)throw new DocumentError('The matter changed. Prepare a new approval.');
    return recordProposal(q,m,kind,title,details,data);
  });
}

// Call only after locking the owned matter and checking its revision.
export async function recordProposal(q:PoolClient,m:Matter,kind:Decision,title:string,details:string,data:Payload){
  if(!details||details.length>8000||!title||title.length>180||/[\p{Cc}\p{Cf}]/u.test(title)||/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(details))
    throw new DocumentError('Approval cannot display the full details. No action was taken.');
  const id=randomUUID();
  await q.query('DELETE FROM drive_decisions WHERE owner=$1 AND matter=$2 AND kind=$3 AND used IS NULL',[m.owner,m.id,kind]);
  await q.query(`INSERT INTO drive_decisions(id,owner,matter,kind,revision,payload,expires)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '15 minutes')`,[id,m.owner,m.id,kind,m.revision,{title,details,data}]);
  return {approval_input:{matter_id:m.id,decision_id:id,title,details}};
}
