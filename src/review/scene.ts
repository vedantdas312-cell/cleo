import { createHash } from 'node:crypto';
import type { ShareIssue } from '../investigation/calculations.ts';
import type { Finding } from '../investigation/index.ts';
import type { PoolClient } from 'pg';
import type { Matter } from './ledger.ts';

export type Evidence = {id:string; path:string; page:number; digest:string; content:string; kind:string};
export const pageStamp=(p:Evidence)=>createHash('sha256')
  .update(JSON.stringify([p.id,p.digest,p.path,p.page,p.kind,p.content])).digest('hex');
type CheckedFinding=Finding & {visualEvidence?:{id:string;stamp:string}[]};
export type Citation = Omit<Evidence,'content'> & {quote:string; focus:string};
type Topic = 'payments'|'ownership'|'timing'|'obligations'|'comparison'|'vesting'|'liability';
export type Scene =
  | {kind:'passages'; sources:Citation[]}
  | {kind:'dates'; dates:{date:string; source:Citation}[]}
  | {kind:'calculation'; condition:string; steps:string[]; issue?:ShareIssue}
  | {kind:'bars'; values:[number,number]; unit:string}
  | {kind:'effect'; text:string; caveat:string}
  | {kind:'question'; question?:string; action:string};
export type Lesson = {topic:Topic; title:string; scenes:Scene[]};

const clean = (s:string) => s.replace(/\s+/gu,' ').trim();
const readable = (s:unknown,limit=2400):s is string => typeof s==='string' && !!s.trim() &&
  s.length<=limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(s);
const signal = /\b(?:shall|may|must|unless|except|provided that|subject to|notwithstanding|only if|upon|before|after|within|if)\b/i;
const numeric = /(?:\$|£|€)\s*\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?(?:%|\s+(?:business days?|days?|months?|years?|shares?)\b)/gi;

// Use bars only for one like-for-like quantity in otherwise identical language.
// No date arithmetic, exchange rates, inferred denominators or invented outcomes.
function compare(sources:Citation[]):Extract<Scene,{kind:'bars'}>|undefined {
  if(sources.length!==2)return;
  const [a,b]=sources.map(s=>s.quote);
  const x=a.match(numeric),y=b.match(numeric);
  if(x?.length!==1||y?.length!==1||a.replace(numeric,'#')!==b.replace(numeric,'#'))return;
  const unit=(s:string)=>s.replace(/[\d,.\s]/g,'').toLowerCase();
  if(unit(x[0])!==unit(y[0]))return;
  const values=[x[0],y[0]].map(s=>Number(s.replace(/[^\d.]/g,'')));
  if(values[0]===values[1]||values.some(n=>!Number.isFinite(n)||n<0||n>1e12))return;
  // Do not graph scaled, signed, malformed or ranged quantities.
  if([a,b].some(s=>/[\d,][,.]\d*,|\b(million|billion|thousand|hundred|minus|negative)\b|\d[kmb]\b|[-–—+()]|\d\s*%\s*of\s+\d/i.test(s)||
    /\d/.test(s.replace(numeric,''))))return;
  if([x[0],y[0]].some(v=>v.includes(',')&&!/^[£€$]\s*\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)))return;
  sources[0].focus=x[0];sources[1].focus=y[0];
  return {kind:'bars',values:[values[0],values[1]],unit:unit(x[0])};
}

// Compare the text in place. Never infer which instrument is signed or later.
function emphasizeChange([a,b]:Citation[]) {
  if(!a||!b)return;
  const x=a.quote.split(' '), y=b.quote.split(' ');
  let prefix=0, suffix=0;
  while(prefix<Math.min(x.length,y.length)&&x[prefix]===y[prefix])prefix++;
  while(prefix+suffix<Math.min(x.length,y.length)&&x.at(-suffix-1)===y.at(-suffix-1))suffix++;
  const delta=(tokens:string[])=>tokens.slice(prefix,tokens.length-suffix).join(' ');
  if(prefix+suffix<3||Math.max(delta(x).length,delta(y).length)>60)return;
  // An insertion or removal has no opposite phrase to mark. Never emphasize
  // an unchanged modal on both sides when the actual edit is elsewhere.
  a.focus='';b.focus='';
  if(delta(x)&&a.quote.split(delta(x)).length===2)a.focus=delta(x);
  if(delta(y)&&b.quote.split(delta(y)).length===2)b.focus=delta(y);
}

// A citation list is not a timeline. Require one unambiguous ISO date per
// passage and explicitly order calendar dates, without inferring precedence.
function calendar(sources:Citation[]):Extract<Scene,{kind:'dates'}>|undefined {
  const dates=[];
  for(const source of sources) {
    const matches=source.quote.match(/\b\d{4}-\d{2}-\d{2}\b/g);
    if(matches?.length!==1)return;
    const date=matches[0];
    const value=Date.parse(date);
    if(!Number.isFinite(value)||new Date(value).toISOString().slice(0,10)!==date)return;
    dates.push({date,source});
  }
  if(new Set(dates.map(d=>d.date)).size<2)return;
  return {kind:'dates',dates:dates.sort((a,b)=>a.date.localeCompare(b.date))};
}

// The verified reviewer supplies the meaning. The planner selects only bounded
// drawing operations and cites original page text rather than search snippets.
export function planLesson(f:Finding,pages:Evidence[]):Lesson|undefined{
  if(f?.verified!==true||!Array.isArray(f.sources)||!f.sources.length||f.sources.length>8||
     !readable(f.title,240)||!readable(f.consequence,4000)||!readable(f.counterpoint)||
     !readable(f.action)||f.question!=null&&!readable(f.question))return;
  const sources:Citation[]=[];
  for(const s of f.sources){
    const p=pages.find(p=>p.id===s?.pageId);
    if(!p||!readable(s.quote,1200)||!readable(p.path,1024)||!Number.isInteger(p.page)||
      !/^[a-f0-9]{64}$/i.test(p.digest))return;
    const quote=clean(s.quote);
    if(!clean(p.content).includes(quote))return;
    if(sources.some(r=>r.id===p.id&&r.quote===quote))continue;
    const focus=quote.match(signal)?.[0]??quote.match(numeric)?.[0]??'';
    sources.push({id:p.id,path:p.path,page:p.page,kind:p.kind,digest:p.digest,quote,focus});
  }
  const text=sources.map(s=>s.quote).join(' ');
  const topic:Topic|undefined=/\b(vest(?:s|ed|ing)?|equity|shares?|dilution|ownership|options?|stock)\b/i.test(text)?'ownership':
    /[$€£]|\b(paid|pay|payment|tranche|installment|fees?|price|proceeds)\b/i.test(text)?'payments':
    /\b(deadline|days?|months?|years?|notice|expires?|renewal|within|dates?)\b/i.test(text)?'timing':
    sources.length>1?'comparison':signal.test(text)&&f.priority==='high'?'obligations':undefined;
  if(!topic||f.priority==='low'&&sources.length===1)return;
  const bars=compare(sources);
  const dates=calendar(sources);
  if(!bars&&sources.length===2)emphasizeChange(sources);
  const scenes:Scene[]=[];
  for(let i=0;i<sources.length;i+=2) scenes.push({kind:'passages',sources:sources.slice(i,i+2)});
  if(bars)scenes.push(bars);
  if(dates)scenes.push(dates);
  let textEffect=f.consequence;
  if(f.checkedScenarios?.length){
    if(!readable(f.checkedEffect)||!textEffect.startsWith(f.checkedEffect))return;
    textEffect=f.checkedEffect;
    for(const {condition,steps,issue} of f.checkedScenarios)scenes.push({kind:'calculation',condition,steps,issue});
  }
  if(/^\s*#\d+\s/m.test(textEffect))return;
  scenes.push({kind:'effect',text:textEffect,caveat:f.counterpoint},
    {kind:'question',question:f.question,action:f.action});
  return {topic,title:f.title,scenes};
}

export async function lessonFor(q:PoolClient,m:Matter,focus?:string) {
  if(!m.sealed)return;
  const {rows}=await q.query<{id:string;result:CheckedFinding}>(`SELECT id,result FROM cr_jobs
    WHERE matter=$1 AND revision=$2 AND kind='verify' AND state='done'
    AND result->'verified'='true'::jsonb AND ($3::text IS NULL OR id::text=$3)
    ORDER BY CASE result->>'priority' WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,id LIMIT 24`,
    [m.id,m.revision,focus??null]);
  if(!rows.length)return;
  const ids=new Set<string>();
  for(const {result} of rows)if(Array.isArray(result.visualEvidence)&&result.visualEvidence.length<=14)
    for(const src of result.visualEvidence)if(typeof src?.id==='string'&&/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(src.id))ids.add(src.id);
  if(!ids.size)return;
  const pages=await q.query<Evidence>(`SELECT p.id,p.path,p.page,p.kind,p.content,f.digest
    FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1
    AND p.id=ANY($2::uuid[]) AND p.blocked IS NULL AND p.note IS NOT NULL AND f.processed`,[m.id,[...ids]]);
  const stamps=new Map(pages.rows.map(p=>[p.id,pageStamp(p)]));
  for(const {id,result} of rows){
    const bound=result.visualEvidence;
    if(!Array.isArray(bound)||!bound.length||bound.length>14||
       !bound.every(p=>p&&typeof p.stamp==='string'&&stamps.get(p.id)===p.stamp))continue;
    const lesson=planLesson(result,pages.rows.filter(p=>bound.some(b=>b.id===p.id)));
    if(lesson)return {id,lesson};
  }
}
