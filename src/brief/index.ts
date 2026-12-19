import type { Pool } from 'pg';
import type { Finding } from '../investigation/index.ts';
import type { Matter } from '../review/ledger.ts';
import { synthesize, type Issue, type SynthesisCheckpoint } from './synthesis.ts';
import { BriefDocument } from './word.ts';

type Source = {id:string; path:string; kind:string; page:number; digest:string; content:string};
type BriefFile = {name:string;bytes:Buffer;category:'review'|'draft'};
const priority = {high:0,medium:1,low:2};
const compact=(s:string)=>s.replace(/\s+/g,' ').trim();
const locate=(s:Source)=>`${s.path} (${s.digest.slice(0,12)}), ${s.kind} ${/^pdf|^docx$/.test(s.kind)?'page':'unit'} ${s.page}`;

async function loadRegister(pool:Pool,m:Matter){
  const {rows:[prior]}=await pool.query<{revision:number|null}>(`SELECT max(revision) AS revision FROM cr_jobs
    WHERE matter=$1 AND revision<$2 AND kind='report' AND state='done'`,[m.id,m.revision]);
  const {rows}=await pool.query<{revision:number;result:Finding}>(`SELECT revision,result FROM cr_jobs
    WHERE matter=$1 AND revision IN ($2,$3) AND kind='verify' AND state='done' ORDER BY ref`,[m.id,m.revision,prior.revision]);
  const current=rows.filter(r=>r.revision===m.revision).map(r=>r.result)
    .sort((a,b)=>priority[a.priority]-priority[b.priority]);
  const ids=new Set(current.filter(f=>f.verified).flatMap(f=>f.sources.map(s=>s.pageId)));
  const {rows:sources}=await pool.query<Source>(`SELECT p.id,p.path,p.page,p.kind,p.content,f.digest FROM cr_pages p
    JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1 AND p.id=ANY($2::uuid[]) AND p.blocked IS NULL AND p.note IS NOT NULL`,
    [m.id,[...ids]]);
  const pages=new Map(sources.map(s=>[s.id,s]));
  const issues:Issue[]=current.map((f,i)=>{
    const citations=f.verified?f.sources.flatMap(({pageId,quote})=>{
      const source=pages.get(pageId);
      return source && quote.trim() && source.content.includes(quote)?[{location:locate(source),quote}]:[];
    }):[];
    return {id:'F'+(i+1),priority:f.priority,title:f.title,consequence:f.consequence,counterpoint:f.counterpoint,
      action:f.action,question:f.question,citations:citations.length===f.sources.length?citations:[]};
  });
  const changes:string[]=[];
  if(prior.revision!==null){
    const previous=rows.filter(r=>r.revision===prior.revision).map(r=>r.result);
    const same=(a:Finding,b:Finding)=>compact(a.title).toLowerCase()===compact(b.title).toLowerCase();
    for(const [i,f] of current.entries()){
      const match=previous.findIndex(p=>same(p,f));
      if(match<0) changes.push(`New entry · F${i+1} · ${f.title}`);
      else {
        const [old]=previous.splice(match,1);
        if(JSON.stringify(old)!==JSON.stringify(f)) changes.push(`Updated · F${i+1} · ${f.title}. Previously ${old.priority} priority. Prior next step — ${old.action}`);
      }
    }
    for(const f of previous) changes.push(`Not repeated · ${f.title}. Check whether this remains open.`);
  }
  return {issues,changes,previous:prior.revision};
}

export async function prepareBrief(pool:Pool,matter:Matter,env:NodeJS.ProcessEnv,fetchImpl:typeof fetch=fetch,checkpoint?:SynthesisCheckpoint){
  const snapshot=async()=>{
    const {rows:[m]}=await pool.query<Matter & {changed:Date}>(`SELECT id,owner,revision,objective,answers,changed FROM cr_matters
      WHERE id=$1 AND owner=$2 AND revision=$3 AND sealed`,[matter.id,matter.owner,matter.revision]);
    if(!m) throw new Error('Review revision has changed or is unavailable.');
    return m;
  };
  const m=await snapshot();
  const {issues,changes,previous}=await loadRegister(pool,m);
  const {rows:units}=await pool.query<(Source & {gap:string|null})>(`SELECT p.path,p.page,p.kind,f.digest,
      COALESCE(p.blocked, CASE WHEN p.note IS NULL THEN 'Review incomplete' END) AS gap
      FROM cr_pages p JOIN cr_files f ON f.id=p.file_id WHERE f.matter=$1 ORDER BY p.path,p.page`,[m.id]);
  const gaps=units.filter(u=>u.gap!==null);
  const supported=issues.filter(f=>f.citations.length);
  const coverage=`${units.length-gaps.length} of ${units.length} source units reviewed without a recorded gap. ${supported.length} of ${issues.length} findings passed verification and exact quote checks.`;
  const {scope,items}=await synthesize(m,issues,env,fetchImpl,checkpoint);
  const stamp=`v${m.revision} • ${m.changed.toISOString().slice(0,10)}`;
  const review=new BriefDocument('Founder review',stamp);
  const lawyer=new BriefDocument('Counsel review memorandum',stamp);
  const draft=new BriefDocument('Proposed revisions',stamp);
  const summary=[coverage, supported.length?`Start with ${supported[0].title}. ${supported[0].action}`:'No source-checked conclusion available.',
    gaps.length||issues.length>supported.length?'Unresolved points need manual review.':'Ask counsel to confirm before acting.'].join(' ');
  for(const doc of [review,lawyer]){
    doc.article('I',doc===review?'What to check first':'Instructions and scope');
    doc.add((m.answers.length?'Initial client objective (before clarifications) — ':'Client objective — ')+m.objective);
    if(doc===lawyer) m.answers.forEach((answer,i)=>doc.add(`Client statement ${i+1} (unverified) — ${answer}`));
    doc.add(summary);
    doc.add(scope,'Citation');
    doc.article('II','Questions for counsel');
    if(!items.length) doc.add('The record does not support a proposed change yet. Confirm the controlling documents and outstanding evidence.');
    items.forEach((item,i)=>{
      doc.add(`2.${i+1}  ${item.heading} (${item.refs.join(', ')})`,'Heading1');
      doc.add(item.question);
      if(item.proposedClause) doc.add(`See Proposed Revisions, section 1.${i+1}.`,'Citation');
    });
    doc.article('III',doc===review?'Findings and next steps':'Review checklist and supporting provisions');
    if(!issues.length) doc.add('No findings returned. This does not establish that the matter is clear.');
    for(const f of issues){
      doc.add(`${f.id}  ${f.priority.toUpperCase()}  ·  ${f.title}`,'Heading1');
      if(!f.citations.length){
        doc.add('Unresolved lead. Support could not be confirmed. Recheck the originals before relying on this point.');
        if(f.question) doc.add(f.question);
        continue;
      }
      doc.add('(a)  Potential effect. '+f.consequence);
      doc.add('(b)  Alternative reading. '+f.counterpoint);
      doc.add('(c)  Next step. '+f.action);
      if(f.question) doc.add('(d)  Please confirm. '+f.question);
      for(const c of f.citations) doc.add(`${c.location} — “${c.quote}”`,'Citation');
    }
    if(gaps.length){
      doc.article('IV','Items requiring manual inspection');
      for(const gap of gaps) doc.add(locate(gap)+' — '+gap.gap,'Citation');
    }
    if(previous!==null){
      doc.article(gaps.length?'V':'IV',`Changes since v${previous}`);
      doc.add('Comparison by finding title. A renamed or omitted issue may still require attention.');
      if(!changes.length) doc.add('No recorded change in the findings.');
      for(const change of changes) doc.add(change);
    }
  }
  draft.add('Discussion language only. Confirm the controlling instrument, defined terms, authority and governing law before incorporating any provision. Originals remain unchanged.');
  draft.add(scope,'Citation');
  draft.article('I','Proposed amendments and reserved items');
  if(!items.length) draft.add('[TO CONFIRM] Drafting deferred pending source verification.');
  items.forEach((item,i)=>{
    draft.add(`1.${i+1}  ${item.heading}`,'Heading1');
    draft.add(item.proposedClause??'[RESERVED] '+item.question);
    draft.add('Review references — '+item.refs.join(', ')+' · '+[...new Set(item.citations.map(c=>c.location))].join(' · '),'Citation');
  });
  const lawyerBrief=[`Preliminary review for counsel · ${stamp}`,`Client objective — ${m.objective}`,coverage,
    ...items.map(item=>`• ${item.heading} (${item.refs.join(', ')}) — ${item.question}`),
    'See the counsel memorandum for client statements, source quotations, open points and the full checklist. Proposed revisions require your review.'].join('\n');
  const documents:BriefFile[]=[];
  for(const [doc,title] of [[review,'Founder review'],[lawyer,'Counsel memorandum'],[draft,'Proposed revisions']] as const){
    documents.push({name:`${title} - AI preliminary draft - ${stamp.replace(' • ',' - ')}.docx`,bytes:await doc.bytes(),category:doc===draft?'draft':'review'});
  }
  await snapshot();
  return {summary,lawyerBrief,documents};
}
