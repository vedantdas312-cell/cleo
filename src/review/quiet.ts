import type {PoolClient} from 'pg';
import type {Job} from './ledger.ts';
import {DocumentError} from '../docx.ts';

export type Quiet={zone:string;from:number;until:number};
export function quietHours(value:unknown):Quiet|null {
  if(value===null)return null;
  const v=value as Quiet;
  const hour=(n:number)=>Number.isInteger(n)&&n>=0&&n<=23;
  if(typeof v?.zone==='string' && v.zone.length<=80 && hour(v.from)&&hour(v.until)&&v.from!==v.until){
    try{
      const zone=new Intl.DateTimeFormat('en',{timeZone:v.zone}).resolvedOptions().timeZone;
      return {zone,from:v.from,until:v.until};
    }catch{ /* reject invalid time zones */ }
  }
  throw new DocumentError('Check your time zone and quiet hours.');
}
// Walk actual instants so a skipped or repeated local hour cannot create an early send.
export function resumeAt(quiet?:Quiet|null,now=new Date()){
  if(!quiet)return;
  const format=new Intl.DateTimeFormat('en-GB',{timeZone:quiet.zone,hour:'2-digit',hourCycle:'h23'});
  for(let step=0;step<=48*60;step++){
    const date=new Date(now.getTime()+step*60000);
    const hour=Number(format.format(date));
    const muted=quiet.from<quiet.until?hour>=quiet.from&&hour<quiet.until:hour>=quiet.from||hour<quiet.until;
    if(!muted)return step?date:undefined;
  }
  throw Error('Unable to resolve contact window.');
}
export async function postpone(q:PoolClient,job:Job,due:Date){
  await q.query(`UPDATE cr_jobs SET state='pending',due=$3,attempts=greatest(attempts-1,0),lease=NULL,until_at=NULL
    WHERE id=$1 AND lease=$2`,[job.id,job.lease,due]);
  return {delivery:'deferred'};
}
