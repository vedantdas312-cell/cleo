// Build outside the checkout. The worker receives a read-only reference snapshot,
// never the organization key, live webhook destinations or customer records.
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {agentId,revisionConfig,activeLegalConfig} from '../sync-keiki.mjs';
import {target} from '../deploy-maritime.mjs';

const [revision,base]=process.argv.slice(2);
const git=(...args)=>execFileSync('git',args,{maxBuffer:32*1024*1024});
if(![revision,base].every(id=>/^[a-f0-9]{40}$/.test(id)) ||
   git('rev-parse','HEAD').toString().trim()!==revision)throw Error('Missing reviewed revision');
const {prompt,tools}=activeLegalConfig(revisionConfig(revision));
const key=process.env.KEIKI_DEPLOY_KEY;
if(!key)throw Error('Local read credential missing');
delete process.env.KEIKI_DEPLOY_KEY;
async function get(path){
  const res=await fetch('https://onkeiki.com/api/v1/developer/'+path,{
    headers:{authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res.ok)throw Error('Keiki read failed');
  return res.json();
}
const health=await (await fetch(target.origin+'/health',{redirect:'error'})).json();
const config=await get('config?agent_id='+agentId);
const live=(await get('tools?agent_id='+agentId)).tools.filter(t=>t.enabled);
if(!health.ok||health.revision!==base||!health.legalHarness||config.agent_id!==agentId||
   config.system_prompt.trim()!==prompt.trim()||tools.length!==22||live.length!==tools.length||
   tools.some(t=>!live.some(l=>l.name===t.name&&l.description===t.description&&
     isDeepStrictEqual(l.input_schema,t.input_schema))))throw Error('Production parity check failed');
const skills=Object.create(null);
for(const s of (await get('skills')).skills){
  if(!s.agents.some(a=>a.id===agentId)||!/^teya-[a-z0-9-]+$/.test(s.slug))continue;
  const {skill}=await get('skills/'+encodeURIComponent(s.id));
  if(skill.id!==s.id||!skill.content.trim())throw Error('Skill snapshot failed');
  skills[s.slug]=skill.content;
}
if(Object.keys(skills).length!==18)throw Error('Skill inventory changed');
const dir=await mkdtemp(join(tmpdir(),'teya-test-'));
const archive=git('archive',revision,'package.json','package-lock.json','web/package.json','src','skills',
  'config/show_teya_card.mjs','scripts/external-test/brain.mjs','scripts/external-test/start.mjs',
  'scripts/external-test/inbox.mjs','scripts/external-test/Dockerfile');
execFileSync('tar',['-xf','-','-C',dir],{input:archive});
await copyFile(join(dir,'scripts/external-test/Dockerfile'),join(dir,'Dockerfile'));
await writeFile(join(dir,'test-bundle.json'),JSON.stringify({
  revision,base,prompt,skills,tools:tools.map(({name,description,input_schema})=>({name,description,input_schema}))
}),{mode:0o600});
console.log(dir);
