import type { Pool } from 'pg';
import type { Matter } from '../review/ledger.ts';
import { prepareBrief } from '../brief/index.ts';
import { publish } from '../intake/matter-files.ts';

export const reportSchema=`CREATE TABLE IF NOT EXISTS cr_publications (
  matter uuid NOT NULL REFERENCES cr_matters ON DELETE CASCADE,
  revision integer NOT NULL, snapshot jsonb NOT NULL, PRIMARY KEY(matter,revision)
)`;

type Snapshot={summary:string;lawyerBrief:string;documents:{name:string;category:'review'|'draft';bytes:string}[]};
export async function publishReview(pool:Pool,env:NodeJS.ProcessEnv,m:Matter,prepare=prepareBrief,write=publish){
  const read=async()=> (await pool.query<{snapshot:Snapshot}>('SELECT snapshot FROM cr_publications WHERE matter=$1 AND revision=$2',[m.id,m.revision])).rows[0]?.snapshot;
  let snapshot=await read();
  if(!snapshot){
    const brief=await prepare(pool,m,env);
    const frozen={...brief,documents:brief.documents.map(d=>({...d,bytes:d.bytes.toString('base64')}))};
    await pool.query(`INSERT INTO cr_publications(matter,revision,snapshot)
      SELECT id,revision,$3 FROM cr_matters WHERE id=$1 AND revision=$2 AND sealed ON CONFLICT DO NOTHING`,[m.id,m.revision,frozen]);
    snapshot=await read();
  }
  if(!snapshot||!(await pool.query('SELECT 1 FROM cr_matters WHERE id=$1 AND revision=$2 AND sealed AND owner=$3',[m.id,m.revision,m.owner])).rowCount)
    throw Error('Review changed.');
  await write(pool,env,m.owner,m.id,m.revision,snapshot.documents.map(d=>({...d,bytes:Buffer.from(d.bytes,'base64')})),true);
  return {summary:snapshot.summary,lawyerBrief:snapshot.lawyerBrief};
}
