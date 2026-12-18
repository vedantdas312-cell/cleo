// Opt-in: CHROME_BIN=/path/to/chrome NODE_PATH=/path/to/node_modules (playwright-core)
// node --test test/ownership-player.browser.mjs. All requests intercepted; no provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ownership } from '../src/review/ownership.ts';
import { renderOwnership } from '../src/review/ownership-view.ts';
import { Narration } from '../src/speech/narration.ts';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const data = ownership({ holding: 20, existing: 100, added: 25 });
const url = 'https://example.invalid/examples/demo';

async function open(t, { blocked, initial, reduce, preview } = {}) {
  const policy = blocked ? 'document-user-activation-required' : 'no-user-gesture-required';
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN, args:['--autoplay-policy=' + policy]});
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion:reduce ? 'reduce' : 'no-preference', viewport:{width:390,height:844} });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const deadline = Date.now() + 900000;
  const {html,policy:csp} = renderOwnership(data, deadline);
  const audio = new Narration(async () => {
    const pcm = Buffer.alloc(57600);
    for(let i=0;i<pcm.length;i+=2) pcm.writeInt16LE(Math.round(1000*Math.sin(i/15)),i);
    return pcm;
  });
  const requests = [];
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.url() === url) return route.fulfill({
      contentType:'text/html', headers:{'Content-Security-Policy':csp},
      body:preview ? html.replace('<head>', '<head><meta name="teya-preview" content="1">') : html
    });
    if (request.url() !== url + '/narration' || request.method() !== 'POST') return route.abort();
    const {cue} = request.postDataJSON();
    requests.push(cue);
    return route.fulfill({ contentType:'audio/wav', body:await audio.clip('demo',deadline,cue,data.lines[cue]) });
  });
  await page.addInitScript(state => {
    window.mode = state;
    Object.defineProperty(document,'visibilityState',{get:()=>window.mode === 'hidden' ? 'hidden' : 'visible'});
    Object.defineProperty(document,'prerendering',{get:()=>window.mode === 'prerender'});
    window.contexts = [];
    window.AudioContext = class extends AudioContext {
      constructor() {
        super();
        window.contexts.push(this);
        if (state === 'starting') {
          this.starting = true;
          setTimeout(() => {
            this.starting = false;
            this.dispatchEvent(new Event('statechange'));
          }, 230);
        }
      }
      get state() { return this.starting ? 'suspended' : super.state; }
    };
    const send = window.fetch;
    window.posts = [];
    window.fetch = (...args) => {
      window.posts.push([window.contexts.at(-1)?.state, document.visibilityState, document.prerendering]);
      if (state === 'fetching') {
        return new Promise((_,reject) => args[1].signal.addEventListener('abort', () => {
          window.cancelled = true;
          reject(new Error('aborted'));
        }));
      }
      return send(...args);
    };
    window.paths = new Set();
    document.addEventListener('DOMContentLoaded', () => {
      const path = document.querySelector('[data-count="80"]');
      new MutationObserver(() => window.paths.add(path.getAttribute('d'))).observe(path,{attributes:true});
    });
  },initial);
  await page.goto(url);
  const state = mode => page.evaluate(value => {
    window.mode = value;
    document.dispatchEvent(new Event('visibilitychange'));
  }, mode);
  t.after(() => assert.deepEqual(errors,[]));
  return {page, requests, state};
}

test('visible open draws, speaks in order, pauses and replays from cache', async t => {
  const {page,requests,state} = await open(t);
  await page.getByText('Step 1 of 3').waitFor();
  await page.waitForFunction(() => window.paths.size > 4);
  await page.getByRole('button',{name:'Pause'}).click();
  await page.waitForFunction(() => window.contexts[0].state === 'suspended');
  assert.deepEqual(requests,[0,1]);
  await page.getByText('Resume',{exact:true}).click();
  await page.getByText('Step 2 of 3').waitFor();
  await page.getByText('Step 3 of 3').waitFor();
  assert.equal(await page.locator('.result').innerText(),'16%');
  await page.getByText('Explanation complete.').waitFor();
  await page.getByText('Replay').click();
  await page.getByText('Step 1 of 3').waitFor();
  await page.evaluate(() => {
    const audio = window.contexts[0], suspend = audio.suspend.bind(audio);
    audio.suspend = () => new Promise(resolve => { window.finishPause = () => resolve(suspend()); });
  });
  await state('hidden');
  await state('visible');
  assert.ok(await page.getByText('Resume',{exact:true}).isDisabled());
  await page.evaluate(() => window.finishPause());
  await page.getByText('Resume',{exact:true}).click();
  await page.getByText('Explanation complete.').waitFor();
  assert.deepEqual(requests,[0,1,2]);
  assert.deepEqual(await page.evaluate(()=>window.posts),Array(3).fill(['running','visible',false]));
});

test('policy block keeps drawing, only Unmute starts speech, manual controls stop it', async t => {
  const {page,requests} = await open(t,{blocked:true});
  await page.getByText('Unmute Teya (AI voice)').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-step="2"]'));
  assert.ok(await page.evaluate(()=>window.paths.size > 4));
  await page.locator('summary').click();
  assert.deepEqual(requests,[]);
  await page.getByRole('button',{name:/Unmute/}).click();
  await page.getByText('Step 1 of 3').waitFor();
  await page.getByRole('button',{name:/^Mute/}).click();
  await page.locator('label[for=issueB]').click();
  assert.equal(await page.locator('.result').innerText(),'16%');
  assert.deepEqual(requests,[0,1]);
  assert.deepEqual(await page.evaluate(()=>window.posts),Array(2).fill(['running','visible',false]));
});

test('preview never opens audio', async t => {
  const {page,requests} = await open(t,{preview:true});
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(()=>window.contexts.length),0);
  assert.deepEqual(requests,[]);
});

test('slow device startup only posts once the context reports running', async t => {
  const {page,requests} = await open(t,{initial:'starting'});
  await page.getByText('Step 1 of 3').waitFor();
  assert.deepEqual(requests,[0,1]);
  assert.deepEqual(await page.evaluate(()=>window.posts),Array(2).fill(['running','visible',false]));
});

for (const initial of ['starting','fetching']) {
  test('scrolling away cancels automatic audio while ' + initial, async t => {
    const {page,requests} = await open(t,{initial});
    await page.waitForFunction(mode => mode === 'starting' ? window.contexts.length : window.posts.length, initial);
    await page.evaluate(() => {
      document.body.style.paddingBottom = '150vh';
      window.scrollTo(0, document.body.scrollHeight);
    });
    await page.getByText('Unmute Teya (AI voice)').waitFor();
    if (initial === 'fetching') assert.equal(await page.evaluate(()=>window.cancelled),true);
    await page.evaluate(() => window.scrollTo(0,0));
    await page.waitForFunction(() => document.querySelector('[data-step="1"]'));
    assert.equal(await page.evaluate(()=>window.posts.length),initial === 'starting' ? 0 : 1);
    assert.deepEqual(requests,[]);
  });
}

test('external suspension cancels even a pending first clip', async t => {
  const {page} = await open(t,{initial:'fetching'});
  await page.waitForFunction(() => window.posts.length === 1);
  await page.evaluate(() => window.contexts[0].suspend());
  await page.getByRole('button',{name:/Unmute/}).waitFor();
  assert.equal(await page.evaluate(()=>window.cancelled),true);
  await page.waitForFunction(() => document.querySelector('[data-step="1"]'));
  assert.equal(await page.evaluate(()=>window.posts.length),1);
});

test('muting during suspension gates both restart controls until safe', async t => {
  const {page} = await open(t);
  await page.getByText('Step 1 of 3').waitFor();
  await page.evaluate(() => {
    const audio = window.contexts[0], suspend = audio.suspend.bind(audio);
    audio.suspend = () => new Promise(resolve => { window.finishPause = () => resolve(suspend()); });
  });
  await page.getByRole('button',{name:'Pause'}).click();
  await page.getByRole('button',{name:/^Mute/}).click();
  assert.ok(await page.getByRole('button',{name:/Unmute/}).isDisabled());
  assert.ok(await page.getByText('Replay').isDisabled());
  await page.evaluate(() => window.finishPause());
  await page.getByText('Replay').click();
  await page.getByText('Step 2 of 3').waitFor();
  assert.equal(await page.evaluate(()=>window.contexts[0].state),'running');
});

test('external suspension releases the audio clock without retrying', async t => {
  const {page,requests,state} = await open(t);
  await page.getByText('Step 1 of 3').waitFor();
  await page.evaluate(() => window.contexts[0].suspend());
  await page.getByRole('button',{name:/Unmute/}).waitFor();
  await state('hidden');
  await state('visible');
  await page.waitForFunction(() => document.querySelector('[data-step="1"]'));
  assert.deepEqual(requests,[0,1]);
  assert.equal(await page.evaluate(()=>window.contexts[0].state),'suspended');
});

test('hidden and prerender defer, reduced motion stays static, expiry closes audio', async t => {
  const {page,requests,state} = await open(t,{initial:'hidden',reduce:true});
  await page.waitForTimeout(250);
  await state('prerender');
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>window.contexts.length),0);
  assert.deepEqual(requests,[]);
  await state('visible');
  await page.getByText('Step 1 of 3').waitFor();
  assert.ok(await page.evaluate(()=>window.paths.size <= 1));
  await page.evaluate(() => {
    Date.now = () => Number(document.querySelector('[data-expires]').dataset.expires);
    window.dispatchEvent(new Event('pageshow'));
  });
  await page.getByText(/This example expired/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.contexts.map(c=>c.state)),['closed']);
  assert.deepEqual(requests,[0,1]);
});
