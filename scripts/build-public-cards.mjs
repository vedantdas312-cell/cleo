import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { renderGuide, cardPolicy } from '../src/review/card-layout.ts';

const dir=new URL('../dist/pages/',import.meta.url);
mkdirSync(dir,{recursive:true});
for (const topic of ['lawyer','payment','upload','review']) {
  copyFileSync(new URL('../pages/previews/'+topic+'.png',import.meta.url), new URL(topic+'.png',dir));
  if(topic==='review')continue;
  const html=renderGuide(topic);
  if(!html || html.includes('<form') || (topic==='lawyer' && !html.includes('<script>'))) {
    throw Error('Expected a complete public preview for '+topic);
  }
  writeFileSync(new URL(topic+'.json',dir), JSON.stringify({html,policy:cardPolicy(topic)}));
}
