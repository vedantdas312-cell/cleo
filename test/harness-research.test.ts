import test from 'node:test';
import assert from 'node:assert/strict';
import {parallelResearch} from '../src/harness/research.ts';

test('Parallel uses only server queries and allowlisted HTTPS excerpts',async()=>{
  let calls=0;
  const research=parallelResearch('synthetic',async(url,init)=>{
    calls++;
    assert.equal(url,'https://api.parallel.ai/v1/search');
    assert.equal(init?.redirect,'error');
    const body=JSON.parse(String(init?.body));
    assert.deepEqual(Object.keys(body),['objective','search_queries']);
    assert.match(body.search_queries[0],/^site:ico\.org\.uk UK GDPR/);
    const results=['https://ico.org.uk.evil.invalid','https://ico.org.uk@evil.invalid',
      'http://ico.org.uk','https://ico.org.uk/notice','https://ico.org.uk/notice'].map(url=>({url,excerpts:['Public text.']}));
    return Response.json({results});
  });
  const signal=new AbortController().signal;
  await assert.rejects(research('customer confidential text' as 'uk_privacy',signal));
  const sources=await research('uk_privacy',signal);
  assert.equal(calls,1);
  assert.equal(sources.length,1);
  assert.match(sources[0].id,/^parallel-[0-9a-f]{24}$/);
  assert.equal(sources[0].text,'Public search excerpts from https://ico.org.uk/notice\nPublic text.');
});

test('Parallel errors omit request credentials and provider payloads',async()=>{
  const research=parallelResearch('synthetic',async()=>new Response('private response',{status:503}));
  await assert.rejects(research('eu_cookies',new AbortController().signal),{message:'Public research unavailable.'});
});
