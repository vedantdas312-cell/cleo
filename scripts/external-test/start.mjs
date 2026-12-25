import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {brain} from './brain.mjs';
import {inbox} from './inbox.mjs';

const stop = new AbortController();
process.once('SIGTERM',()=>stop.abort());
let state='starting';
const server = createServer((req,res)=>{
  if(req.url!=='/health'||req.method!=='GET')return res.writeHead(404).end();
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({state,revision:process.env.TEST_REVISION}));
});
server.listen(8080);

// Durable, exclusive reservations bound the number of sessions even on restart.
const root='/data/teya-external-test';
async function reserve(){
  for(let i=0;i<16;i++){
    try {await writeFile(root+'/session-'+i,'reserved',{flag:'wx'});return;}
    catch(e){if(e.code!=='EEXIST')throw e;}
  }
  stop.abort();
  throw Error('Session limit');
}

async function start(){
  const {KEIKI_API_KEY,OPENAI_API_KEY,TEST_UNTIL}=process.env;
  const until=Date.parse(TEST_UNTIL);
  if(!KEIKI_API_KEY||!OPENAI_API_KEY||!Number.isFinite(until)||until<=Date.now()||until>Date.now()+3600000)
    throw Error('Missing or expired test configuration');
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(until-Date.now())]);
  const bundle=JSON.parse(await readFile('test-bundle.json','utf8'));
  if(!/^[a-f0-9]{40}$/.test(bundle.revision)||bundle.revision!==process.env.TEST_REVISION||!bundle.prompt||bundle.tools.length!==22||Object.keys(bundle.skills).length!==18)throw Error('Missing resources');
  await mkdir(root,{recursive:true});
  const keiki=inbox(KEIKI_API_KEY);
  await keiki.verify();
  const run=brain(OPENAI_API_KEY,bundle,reserve);
  state='polling';
  console.log('Isolated test ready');
  while(!signal.aborted){
    try{
      const data=await keiki.poll(signal);
      if(!data.turn)continue;
      try{
        await keiki.handle(data.turn,run,signal);
        console.log('Held-back answer completed');
      }catch(e){
        if([401,403].includes(e.status))throw e;
        console.warn('Test turn failed',Number(e.status)||0);
      }
    }catch(e){
      if(signal.aborted)break;
      if([401,403].includes(e.status))throw e;
      await delay(4000,undefined,{signal});
    }
  }
  state='stopped';
}
start().catch(e=>{state='inactive';console.error('Test worker inactive',Number(e.status)||0);});
