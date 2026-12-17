import type {PoolClient} from 'pg';

// Optional conservative estimates in millionths of a dollar. Operators supply a
// ceiling per attempt (including the largest file, media, model and retry sizes
// they allow). These are reservations, never a claim about a provider invoice.
const categories=['compute','extraction','model','memory','storage','messaging'] as const;
type Category=typeof categories[number];
type Policy=Record<Category,number>&{matter:number;monthly:number};
type Job={id:string;lease:string;kind:string;matter:string};
export function budgetPolicy(raw?:string):Policy|undefined{
  if(raw===undefined)return;
  const data=JSON.parse(raw);
  for(const key of [...categories,'matter','monthly']){
    if(!Number.isSafeInteger(data?.[key])||data[key]<(key==='matter'||key==='monthly'?1:0)||data[key]>1e12)
      throw Error('Invalid review budget policy.');
  }
  if(!data.compute)throw Error('Include a positive per-attempt compute reserve.');
  return data;
}

function costs(kind:string,p:Policy){
  const c:Record<Category,number>={compute:p.compute,extraction:0,model:0,memory:0,storage:0,messaging:0};
  switch(kind){
    case 'extract': c.extraction=p.extraction;break;
    case 'read':case 'analyze':c.model=p.model;break;
    case 'verify':c.model=2*p.model;break;
    case 'report':c.model=p.model;c.storage=p.storage;break;
    case 'memory':c.memory=p.memory;break;
    case 'notice':c.messaging=p.messaging;break;
    case 'handoff':c.messaging=p.messaging;c.model=p.model;break;
    default:throw Error('Unknown work category.');
  }
  return c;
}

// Caller holds the transaction-scoped dispatch lock. The amount survives
// ambiguous requests, timeouts and crashes. A new attempt requires a new reserve.
export async function reserve(q:PoolClient,jobs:Job[],policy:Policy){
  const accepted:Job[]=[];
  for(const job of jobs){
    const c=costs(job.kind,policy);
    const total=Object.values(c).reduce((a,b)=>a+b,0);
    const result=await q.query(`INSERT INTO cr_reservations(lease,matter,breakdown,amount)
      SELECT $1,$2,$3,$4 WHERE
      (SELECT coalesce(sum(amount),0) FROM cr_reservations WHERE matter=$2)+$4::bigint<=$5 AND
      (SELECT coalesce(sum(amount),0) FROM cr_reservations WHERE created>=date_trunc('month',now(),'UTC'))+$4::bigint<=$6`,
      [job.lease,job.matter,c,total,policy.matter,policy.monthly]);
    if(result.rowCount)accepted.push(job);
    else await q.query(`UPDATE cr_jobs SET state='budget',lease=NULL,until_at=NULL,due=now()+interval '10 minutes'
      WHERE id=$1 AND lease=$2`,[job.id,job.lease]);
  }
  return accepted;
}
