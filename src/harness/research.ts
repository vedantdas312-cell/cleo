import {z} from 'zod';
import {sha256} from '../docx.ts';
import type {Evidence} from './plan.ts';

// Only server-authored public queries leave the matter. Neither client text nor
// model-written search strings, filenames, URLs or quotations go to Parallel.
const topics = {
  eu_privacy: ['eur-lex.europa.eu','Regulation 2016/679 articles 5 6 13 14 28 privacy notice processor obligations'],
  eu_cookies: ['eur-lex.europa.eu','Directive 2002/58/EC Article 5(3) storage information terminal equipment consent'],
  uk_privacy: ['ico.org.uk','UK GDPR right to be informed privacy notice requirements'],
  uk_cookies: ['ico.org.uk','PECR cookies and similar technologies guidance consent'],
  california_privacy: ['cppa.ca.gov','California Consumer Privacy Act regulations notice at collection'],
  us_children: ['ftc.gov','Children online privacy protection rule COPPA parental consent compliance'],
  us_health: ['hhs.gov','HIPAA business associate contract provisions guidance'],
  us_securities: ['sec.gov','Private offerings Regulation D exemptions Rule 506 fundraising requirements'],
  us_contractors: ['irs.gov','Independent contractor employee common law classification rules'],
} as const;
export const researchTopic=z.enum(Object.keys(topics) as (keyof typeof topics)[]);
export type Research = (topic:z.infer<typeof researchTopic>,signal:AbortSignal)=>Promise<Evidence[]>;

export function parallelResearch(key:string,http:typeof fetch=fetch):Research {
  return async (topic,signal)=>{
    const [domain,query]=topics[researchTopic.parse(topic)];
    const response=await http('https://api.parallel.ai/v1/search',{
      method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
      headers:{'x-api-key':key,'Content-Type':'application/json'},
      body:JSON.stringify({objective:'Find authoritative current public text on '+query,
        search_queries:['site:'+domain+' '+query]})
    });
    if(!response.ok)throw Error('Public research unavailable.');
    const {results}=z.object({results:z.array(z.object({url:z.string(),excerpts:z.array(z.string())}))})
      .parse(await response.json());
    const sources=new Map<string,Evidence>();
    for(const result of results){
      if(!URL.canParse(result.url))continue;
      const url=new URL(result.url);
      if(url.protocol!=='https:'||url.username||url.password||url.port||
        !(url.hostname===domain||url.hostname.endsWith('.'+domain)))continue;
      const excerpts=result.excerpts.join('\n').trim().slice(0,6000);
      if(!excerpts||url.href.length>1000)continue;
      const text='Public search excerpts from '+url.href+'\n'+excerpts;
      sources.set(url.href,{id:'parallel-'+sha256(text).slice(0,24),text});
      if(sources.size===3)break;
    }
    return [...sources.values()];
  };
}
