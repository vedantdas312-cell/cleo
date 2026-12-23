import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Replay these synthetic conversations on a controlled line. Record only
// timings, routing and verification outcomes. Never export customer text.
export const cases = [
  ['hello', 'basic', ['Hi!']],
  ['thanks', 'basic', ['Thanks so much']],
  ['definition', 'basic', ['What is an NDA?']],
  ['during-work', 'basic', ['Draft an NDA for me', 'Hey, what does indemnity mean?']],
  ['clause', 'work', ['Does my NDA stop me from hiring their engineer?']],
  ['intake', 'work', ['I need a privacy policy for our app']],
  ['mixed', 'work', ['Hey! What is a DPA and can you write one for us?']],
  ['working', 'work', ['Draft it now and mark anything you still need from me']],
  ['reply', 'work', ['Can you write our privacy policy?', '2']],
  ['correction', 'work', ['Draft US terms and a privacy notice', 'Actually EU users too']],
  ['priority', 'work', ['Draft terms and a privacy policy', 'Just the policy for now']],
  ['stop', 'work', ['Write a policy and terms', 'Stop the terms']],
  ['revision', 'work', ['Change the data retention period to 30 days in the file you made']],
  ['failure', 'work', ['Can you update the draft? The last file looks unchanged.']],
];

const percentile=(values,p)=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
export function compareRouting(rows){
  if(!Array.isArray(rows)||rows.some(row=>!row||!['base','candidate'].includes(row.version)||
    !cases.some(([id])=>id===row.id)||![row.firstMs,row.finalMs,row.cost].every(n=>Number.isFinite(n)&&n>=0)||
    !row.firstMs||row.finalMs<row.firstMs||typeof row.delegated!=='boolean'||typeof row.correct!=='boolean'))
    throw Error('Invalid controlled run.');
  const report=[];
  for(const [id,route] of cases){
    const paired=['base','candidate'].map(version=>rows.filter(r=>r.version===version&&r.id===id));
    const [base,candidate]=paired;
    if(base.length<20||candidate.length!==base.length)throw Error('Missing equal baseline and candidate samples for '+id);
    const metrics=paired.map(sample=>({
      firstMedian:percentile(sample.map(r=>r.firstMs),0.5),firstP95:percentile(sample.map(r=>r.firstMs),0.95),
      finalMedian:percentile(sample.map(r=>r.finalMs),0.5),finalP95:percentile(sample.map(r=>r.finalMs),0.95),
      cost:sample.reduce((sum,r)=>sum+r.cost,0),correct:sample.filter(r=>r.correct).length,
    }));
    const missed=candidate.filter(r=>!r.correct||r.delegated!==(route==='work')).length;
    const slower=route==='basic'&&['firstMedian','firstP95','finalMedian','finalP95'].some(k=>metrics[1][k]>metrics[0][k]);
    report.push({id,base:metrics[0],candidate:metrics[1],missed,slower});
  }
  return {pass:report.every(r=>!r.missed&&!r.slower),report};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!process.argv[2])console.log(JSON.stringify(cases,null,2));
  else{
    const result=compareRouting(JSON.parse(await readFile(process.argv[2],'utf8')));
    console.log(JSON.stringify(result,null,2));
    if(!result.pass)process.exitCode=1;
  }
}
