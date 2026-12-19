import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { InstantExamples } from '../src/review/instant-examples.ts';
import { ownership } from '../src/review/ownership.ts';
import { Narration } from '../src/speech/narration.ts';
// @ts-expect-error Worker is JavaScript.
import { serve } from '../pages/worker.mjs';

const site = 'https://pages.teyalaw.com';
const numbers = { holding: 20, existing: 100, added: 25 };

test('Pages routes one-click ownership without PIN, browser text or preview charges', async t => {
  const calls: string[] = [];
  const examples = new InstantExamples(new Narration(async line => {
    calls.push(line);
    const bytes = Buffer.alloc(24000);
    for(let i=0;i<bytes.length;i+=2) bytes.writeInt16LE(Math.round(1000*Math.sin(i/15)),i);
    return bytes;
  }));
  const backend = createServer((req, res) => {
    const url = new URL(req.url!, site);
    if (!url.pathname.startsWith('/examples/')) { res.writeHead(404).end(); return; }
    void examples.handle(req,res,url);
  });
  backend.listen(0,'127.0.0.1');
  await once(backend,'listening');
  t.after(() => {backend.close();});
  const base = 'http://127.0.0.1:' + (backend.address() as {port:number}).port;
  const load = (url:string,init:RequestInit) => {
    assert.equal(new Headers(init.headers).get('cookie'),null);
    return fetch(base+new URL(url).pathname,init);
  };
  const page = (url:string,init?:RequestInit):Promise<Response> => serve(new Request(url,init),{},load);
  const post = (body:string,origin=site) => ({method:'POST',headers:{origin,'Content-Type':'application/json',cookie:'private=secret'},body});
  const start = Date.now();
  const data = ownership(numbers);
  const {web_url:url} = examples.issue(data,start);
  const audio = url+'/narration';
  const next = examples.issue(ownership({...numbers,added:100}),start+1).web_url;
  assert.notEqual(url,next);
  assert.match(await (await page(next)).text(),/10%/);
  const markup = await page(url,{headers:{cookie:'private=secret','User-Agent':'Applebot'}});
  assert.equal(markup.status,200);
  assert.equal(markup.headers.get('set-cookie'),null);
  assert.match(markup.headers.get('cache-control')!,/no-store/);
  const html = await markup.text();
  assert.match(html,/<meta name="teya-preview"/);
  for (const headers of [new Headers({'Sec-Purpose':'prefetch'}), new Headers({Purpose:'preview'})]) {
    assert.match(await (await page(url,{headers})).text(),/<meta name="teya-preview"/);
  }
  assert.doesNotMatch(await (await page(url)).text(),/<meta name="teya-preview"/);
  assert.match(html,/Unmute Teya \(AI voice\)/);
  assert.doesNotMatch(html,/Hear Teya/i);
  assert.match(html,/20 of 100/);
  assert.match(html,/16%/);
  assert.match(html,/id="issueA" class="choice start" checked/);
  assert.match(html,/data-count="20".*data-count="80".*data-count="25"/);
  const js = html.match(/<script>([\s\S]+)<\/script>/)![1];
  const hash = createHash('sha256').update(js).digest('base64');
  assert.ok(markup.headers.get('content-security-policy')!.includes("script-src 'sha256-"+hash+"'"));
  assert.equal((await page(url,{method:'HEAD'})).status,200);
  assert.equal((await page(audio)).status,405);
  assert.equal((await page(url+'?cue=0')).status,404);
  assert.equal((await page(url.replace('/examples/','/walk/'))).status,404);
  assert.equal((await page(audio, post('{"cue":0}','https://other.invalid'))).status,403);
  for (const body of ['{"cue":0,"text":"hi"}','{"cue":3}','{"cue":"1"}','{"cue":0,"cue":1}']) {
    assert.equal((await page(audio,post(body))).status,400);
    assert.equal((await fetch(base+new URL(audio).pathname,post(body))).status,400);
  }
  assert.equal((await page(audio,post('x'.repeat(33)))).status,413);
  assert.deepEqual(calls,[]);
  for (const cue of [0,1,2,0]) {
    const response = await page(audio,post(JSON.stringify({cue})));
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'audio/wav');
    assert.match(response.headers.get('cache-control')!,/no-store/);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii',0,4),'RIFF');
  }
  assert.deepEqual(calls,data.lines);
  const clock=t.mock.method(Date,'now',()=>start+899000);
  assert.equal((await page(url)).status,200);
  clock.mock.mockImplementation(()=>start+900000);
  assert.equal((await page(url)).status,410);
  assert.equal((await page(audio,post('{"cue":0}'))).status,410);
  assert.deepEqual(calls,data.lines);
});
