// Opt-in: CHROME_BIN and NODE_PATH as for ownership-player.browser.mjs. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {ownership} from '../src/review/ownership.ts';
import {ownershipBoard} from '../src/review/board-director.ts';
import {parseBoard} from '../src/review/board-script.ts';
import {renderBoard} from '../src/review/board-view.ts';
import {Narration} from '../src/speech/narration.ts';
const {chromium}=createRequire(import.meta.url)('playwright-core');
const data=ownershipBoard(ownership({holding:30,existing:150,added:50}),'shares');
const condition=parseBoard(`say 1 "Hey, so here’s how it works. Imagine a payment that depends on approval."
box task at=180,43 size=172,52 color=blue
label line1 at=180,43 text="Work delivered" color=white
say 2 "Delivery starts the review. It does not answer the next question."
arrow a at=180,72 to=180,110 color=blue
stroke gate pts=180,117;276,174;180,231;84,174;180,117 color=gold
label ask at=180,174 text="Approved?" color=gold
say 3 "If the work is approved, the payment clock starts."
stroke yespath pts=84,174;64,174;64,219 color=mint
label yes at=65,242 text="Yes" color=mint
arrow ya at=64,268 to=64,301 color=mint
box pay at=85,338 size=146,58 color=mint
label paid at=85,338 text="Clock starts" color=mint
say 4 "If it is not approved, look for a correction or review period."
stroke nopath pts=276,174;296,174;296,219 color=pink
label no at=296,242 text="No" color=pink
arrow na at=296,268 to=296,301 color=pink
box wait at=275,338 size=146,58 color=pink
label waiting at=275,338 text="Check review" color=pink
say 5 "So the detail to check is what counts as approval, not just when you delivered."
highlight focus target=ask color=gold
stroke emphasis pts=139,194;164,192;204,191;220,193 color=gold`);

async function open(t,board,blocked=false,preview=false,reduced=false){
  // Keep the blocked-policy cases independent of Chromium's media engagement
  // exceptions. The player still has to unlock real audio on a trusted gesture.
  const args=blocked?['--autoplay-policy=document-user-activation-required',
    '--disable-features=PreloadMediaEngagementData,MediaEngagementBypassAutoplayPolicies']:
    ['--autoplay-policy=no-user-gesture-required'];
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args});
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:true,viewport:{width:390,height:844},serviceWorkers:'block',reducedMotion:reduced?'reduce':'no-preference'});
  page.setDefaultTimeout(16000);
  const errors=[],posts=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  const deadline=Date.now()+900000;
  const {html,policy}=renderBoard(board,deadline);
  const voice=new Narration(async()=>{
    const pcm=Buffer.alloc(60000);
    for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE(Math.round(600*Math.sin(i/15)),i);
    return pcm;
  });
  const url='https://example.invalid/examples/board';
  await page.route('**/*',async r=>{
    if(r.request().url()===url)return r.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':policy},body:preview?html.replace('<head>','<head><meta name="teya-preview" content="1">'):html});
    if(r.request().url()!==url+'/narration')return r.abort();
    const {cue}=JSON.parse(r.request().postData());
    posts.push(cue);
    const body=await voice.clip('fixture',deadline,cue,board.beats[cue].line);
    await r.fulfill({body,contentType:'audio/wav'});
  });
  await page.addInitScript(()=>{
    window.framesSeen=[];
    new MutationObserver(()=>{
      const svg=document.querySelector('svg.chalk');
      if(!svg)return;
      const count=svg.querySelectorAll('g').length;
      if(window.framesSeen.at(-1)!==count)window.framesSeen.push(count);
    }).observe(document,{subtree:true,childList:true});
  });
  await page.bringToFront();
  if(blocked){
    // Playwright's Chromium function calls set userGesture. An early locator
    // can unlock Web Audio before the player checks autoplay. Observe the
    // real prompt from inside the page before making any locator calls.
    await page.addInitScript(()=>{
      const observer=new MutationObserver(()=>{
        if(!document.querySelector('[data-start]:not([hidden])'))return;
        observer.disconnect();
        console.debug('board awaiting gesture');
      });
      observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
    });
    try{
      await Promise.all([
        page.waitForEvent('console',message=>message.text()==='board awaiting gesture'),
        page.goto(url),
      ]);
      await page.locator('[data-start]').waitFor();
    }catch(error){
      t.diagnostic(JSON.stringify({posts,errors,board:await page.evaluate(()=>({
        focused:document.hasFocus(),visibility:document.visibilityState,
        activated:navigator.userActivation.hasBeenActive,
        status:document.querySelector('[data-status]')?.textContent,
        bounds:document.querySelector('svg.chalk')?.getBoundingClientRect().toJSON(),
      }))}));
      throw error;
    }
  }else await page.goto(url);
  return {page,posts};
}
test('opens blank, draws to the audio clock, pauses and replays without another POST',async t=>{
  const {page,posts}=await open(t,data);
  await page.getByText('Step 1 of 4',{exact:true}).waitFor();
  await page.click('[data-pause]');
  await page.getByText('Paused.',{exact:true}).waitFor();
  await page.click('[data-pause]');
  await page.getByText('Explanation complete.',{exact:true}).waitFor();
  assert.deepEqual(posts,[0,1,2,3]);
  const frames=await page.evaluate(()=>window.framesSeen);
  assert.equal(frames[0],0);
  assert.ok(frames.length>6);
  assert.match(await page.locator('svg.chalk').textContent(),/15%/);
  if(process.env.BOARD_CAPTURE)await page.screenshot({path:process.env.BOARD_CAPTURE+'/shares.png',fullPage:true});
  await page.click('[data-replay]');
  await page.getByText('Step 1 of 4',{exact:true}).waitFor();
  await page.getByText('Explanation complete.',{exact:true}).waitFor();
  assert.deepEqual(posts,[0,1,2,3]);
});
test('blocked autoplay keeps the board blank until a tap outside the prompt',async t=>{
  const {page,posts}=await open(t,condition,true);
  await page.getByRole('button',{name:'Tap anywhere to start'}).waitFor();
  await page.click('summary');
  await page.click('summary');
  await page.evaluate(async()=>{
    for (const selector of ['[data-start]','[data-voice]','[data-replay]','[data-pause]'])
      document.querySelector(selector).dispatchEvent(new MouseEvent('click',{bubbles:true}));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await page.locator('[data-start]').isVisible(),true);
  assert.equal(await page.locator('svg.chalk g').count(),0);
  assert.equal(await page.locator('[data-caption]').textContent(),'');
  assert.equal(await page.locator('.controls').isVisible(),false);
  assert.deepEqual(posts,[]);
  await page.click('.terms');
  await page.getByText('Step 1 of 5',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-start]').isVisible(),false);
  assert.equal(posts[0],0);
  await page.waitForFunction(()=>document.querySelector('[data-board-id="emphasis"] path')?.getTotalLength()>77,null,{timeout:30000});
  assert.deepEqual(posts,[0,1,2,3,4]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  if(process.env.BOARD_CAPTURE)await page.screenshot({path:process.env.BOARD_CAPTURE+'/approval.png',fullPage:true});
});
test('the start surface matches the SVG in portrait and short landscape',async t=>{
  const {page,posts}=await open(t,data,true);
  await page.locator('[data-start]').waitFor();
  for(const [width,height] of [[390,844],[844,390]]) {
    await page.setViewportSize({width,height});
    const board=await page.locator('svg.chalk').boundingBox();
    const prompt=await page.locator('[data-start]').boundingBox();
    for(const key of ['x','y','width','height'])assert.ok(Math.abs(board[key]-prompt[key])<1,key);
    assert.equal(await page.locator('[data-start]').evaluate(el=>getComputedStyle(el).textTransform),'none');
  }
  assert.deepEqual(posts,[]);
});
test('a touchscreen tap on the blank board starts speech and drawing together',async t=>{
  const {page,posts}=await open(t,data,true);
  const prompt=page.locator('[data-start]');
  await prompt.waitFor();
  assert.deepEqual(posts,[]);
  assert.equal(await page.locator('svg.chalk g').count(),0);
  await prompt.tap({position:{x:24,y:30}});
  await page.getByText('Step 1 of 4',{exact:true}).waitFor();
  await page.locator('svg.chalk g').first().waitFor();
  assert.equal(posts.filter(n=>n===0).length,1);
});
test('keyboard activation starts a blocked board once',async t=>{
  const {page,posts}=await open(t,data,true);
  const start=page.getByRole('button',{name:'Tap anywhere to start'});
  await start.waitFor();
  const gate=Promise.withResolvers();
  await page.route('**/narration',async route=>{await gate.promise;await route.fallback();});
  await start.press('Enter');
  try {
    assert.equal(await page.locator('[data-board-player]:focus').count(),1);
    await page.locator('[data-voice]').waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('[data-voice]:focus').count(),1);
  } finally { gate.resolve(); }
  await page.getByText('Step 1 of 4',{exact:true}).waitFor();
  assert.equal(posts.filter(n=>n===0).length,1);
});
test('a link preview never starts drawing or speech',async t=>{
  const {page,posts}=await open(t,data,false,true);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.deepEqual(posts,[]);
  assert.equal(await page.locator('svg.chalk g').count(),0);
  assert.equal(await page.locator('.controls').isVisible(),false);
});
test('reduced motion settles each beat and leaving the viewport pauses automatic audio',async t=>{
  const {page,posts}=await open(t,data,false,false,true);
  await page.getByText('Step 1 of 4',{exact:true}).waitFor();
  assert.match(await page.locator('svg.chalk').textContent(),/150 total/);
  await page.evaluate(()=>document.querySelector('svg.chalk').setAttribute('style','transform:translateY(2000px)'));
  await page.getByText('Paused.',{exact:true}).waitFor();
  assert.ok(posts.length<=2);
  await page.evaluate(()=>{Date.now=()=>Number.MAX_SAFE_INTEGER; document.dispatchEvent(new Event('visibilitychange'));});
  await page.getByText('This example expired.',{exact:false}).waitFor();
  assert.equal(await page.locator('svg.chalk').count(),0);
});
