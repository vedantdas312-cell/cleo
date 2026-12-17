import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

// Only the public lawyer profile uses JS. Pin the exact local bundle and
// leave the server-rendered, floating ticket intact in script-free viewers.
const bundle = new URL('../../dist/landing/ticket.js', import.meta.url);
const motion = existsSync(bundle) ? readFileSync(bundle, 'utf8').replace(/<\/script/gi,'<\\/script') : '';
const motionHash = createHash('sha256').update(motion).digest('base64');
export function cardPolicy(path: string) {
  const base = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';";
  if (path !== 'lawyer') return base;
  return base + " img-src data:;" + (motion ? ` script-src 'sha256-${motionHash}';` : '');
}

const shapes = {
  arrow:'M4 12h16m-6-6 6 6-6 6',
  mail:'M3 5h18v14H3zm0 1 9 7 9-7',
  page:'M14 3H5v18h14V8zm0 0v5h5M9 12h6m-6 4h4',
  layers:'m3 8 9-5 9 5-9 5zm0 4 9 5 9-5M3 16l9 5 9-5',
  plus:'M5 12h14M12 5v14',
  chat:'M20 15a3 3 0 0 1-3 3H9l-5 3V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3zM8 9h8m-8 4h5',
  eye:'M2 12Q12 -3 22 12 12 27 2 12m13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  warn:'M12 3 2 20h20zM12 9v4m0 3v.2',
};
function icon(name:keyof typeof shapes){
  return `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${shapes[name]}"/></svg>`;
}
const css=readFileSync(new URL('./card.css',import.meta.url),'utf8');
export function screen(label:string,content:string,extraStyle=""){
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teya · ${label}</title><style>${css}${extraStyle}</style></head>
  <body><header><span class="logo">teya</span>${label}</header><main>${content}</main></body></html>`;
}
const disclosure=(title:string,body:string)=>`<details><summary>${title}${icon('plus')}</summary><p>${body}</p></details>`;
const note=(body:string)=>`<div class="hint">${icon('chat')}<span>${body}</span></div>`;
const folder=`<svg class="folder" viewBox="0 0 100 86" fill="none" aria-hidden="true">
<defs><pattern id="grid" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 0H2V2H0Z" fill="#468cff"/></pattern></defs>
<path stroke="#468cff" stroke-width="1.5" d="M5 72V10H37L45 18H86V72Z"/>
<path fill="#0d0d0d" stroke="#b3b3b3" d="M17 56V24L80 8V56Z"/>
<path fill="#0d0d0d" stroke="#fff" d="M22 18L77 24V62H22Z"/>
<path fill="#0a0a0a" d="M5 74L16 34H96L85 74Z"/>
<path fill="url(#grid)" stroke="#468cff" stroke-width="1.5" d="M5 74L16 34H96L85 74Z"/>
<path stroke="#fff" stroke-width="2.25" d="M50 65V44m-8 8 8-8 8 8"/></svg>`;
const checklist=['Signed agreements and amendments','Latest drafts and redlines','Side letters, exhibits and schedules','Approvals and relevant messages'];
const upload=screen('Google Drive',`
<div class="bar"><h1>Ready for<br>review?</h1>${folder}</div>
<p>Add the files that apply to <b>01 Client Documents</b> in your private Drive folder.</p>
<section><div class="kicker">Your checklist</div>
${checklist.map(t=>`<label class="check"><input type="checkbox"><span>${t}</span></label>`).join('')}
<div class="small">Ticks stay on this page. They don’t upload files.</div></section>
${disclosure('Where will my drafts go?', 'Look in 02 Teya Review &amp; Findings for the first pass and 03 Drafts &amp; Revisions for proposed edits. Your originals stay in the first folder.')}
${note('When you’re done in Drive, tell me “All uploaded” in Messages.')}`);
// The portrait travels with the public card, with no third-party image request.
const portrait=readFileSync(new URL('./jesse-strauss.jpg',import.meta.url)).toString('base64');
export function lawyerPage(attached=false) {
  return screen('Lawyer introduction',`
<div class="counsel">
<div class="ticket-space"><div class="ticket-float"><div class="ticket-mount"></div>
<div class="pass">
<svg class="ink" aria-hidden="true"><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch"/></filter><rect width="100%" height="100%" filter="url(#grain)"/></svg>
<div class="paper"><span>Your Fractional<br>General Counsel</span>
<h1>Jesse Strauss</h1><span>Strauss Law PLLC</span></div>
<img src="data:image/jpeg;base64,${portrait}" alt="Jesse Strauss"></div></div></div>
<a class="contact" href="mailto:Jesse@yourfractionalgc.com">${icon('mail')}Jesse@yourfractionalgc.com${icon('arrow')}</a>
</div>
<section class="fit"><h2>Why I’d ask Jesse</h2>
<p>As Common Living’s general counsel, Jesse closed its Series C and D funding rounds.</p>
<p>For a deal paid in stages, he can check <mark>how much equity the investor keeps</mark> if the second payment never arrives.</p></section>
${disclosure('What would Jesse receive?', 'After you approve with Face ID, I’ll introduce you both by email. Jesse gets a separate brief with your questions and my findings, plus 24 hours of viewing access to the entire matter folder, including drafts and new uploads. Downloaded copies can’t be recalled.')}
${attached?'<form method="post"><button class="primary" type="submit" name="request" value="intro">Introduce me</button></form>':
  '<details class="preview"><summary class="primary">Introduce me</summary><p>This is a sample profile. Open the card for your review in Messages to request an introduction.</p></details>'}
<p class="consent">You’ll review the email and approve sharing with Face ID in Messages before anything goes out.</p>
${motion ? `<script>${motion}</script>` : ''}`);
}
const lawyer=lawyerPage();
const underline='<svg class="stroke" viewBox="0 0 70 10" preserveAspectRatio="none" aria-hidden="true"><path d="M2 7 Q24 1 68 4" pathLength="1" stroke="#468CFF" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>';
function controls(n:number,back:string,next:string,title:string){
  return `<div class="nav">${n===1?'<span class="index">1 <small>/ 3</small></span>':`<label for="${back}">Back</label>`}<span class="dots" aria-hidden="true">${[1,2,3].map(i=>'<span class="'+(n===i?'on':'')+'"></span>').join('')}</span>
    <label for="${next}">${title} ${icon('arrow')}</label></div>`;
}
const payment=screen('Clause walkthrough',`
<div class="lesson" role="group" aria-label="Example in three steps">
<input type="radio" class="step" name="slide" id="words" aria-label="1. Read the change" checked>
<input type="radio" class="step" name="slide" id="money" aria-label="2. Follow the money">
<input type="radio" class="step" name="slide" id="ask" aria-label="3. Ask about equity">
<div class="scene words">
<h1>Who decides if<br>you get paid?</h1>
<p class="lead">Watch one word in this example.</p>
<div class="stage">
<div class="sheet"><div class="kicker">${icon('page')} Term sheet</div>
<blockquote>The investor <mark>shall</mark> pay the second tranche.</blockquote></div>
<div class="callout">“Shall” became “may”</div>
<div class="sheet focus"><div class="kicker">${icon('page')} Draft agreement</div>
<blockquote>The investor <mark>may${underline}</mark> pay the second tranche.</blockquote></div>
</div>
<p class="explain"><b>“Shall” suggests a duty.</b> “May” could give the investor a choice. The rest of the agreement matters.</p>
${controls(1,'','money','Follow the money')}</div>
<div class="scene money">
<h1>How much cash<br>can you count on?</h1>
<p class="lead">Example with two $25,000 payments.</p>
<div class="stage">
<div class="sheet transfer"><div class="party">${icon('page')} Investor</div><div class="flow"><span>$25k paid</span>
<svg viewBox="0 0 100 25" aria-hidden="true"><path class="draw" pathLength="1" d="M3 13 H95 M87 5 L95 13 L87 21" stroke="#468CFF" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg></div>
<div class="party">${icon('layers')} Company</div></div>
<div class="callout">What about the next $25k?</div>
<div class="fork">
<input type="radio" class="step" name="payout" id="both" aria-label="Second payment made">
<input type="radio" class="step" name="payout" id="one" aria-label="Second payment missed" checked>
<label for="both">Paid</label><label for="one">Unpaid</label>
<div class="funds"><div class="bar"><span class="kicker">Cash received</span><strong><span class="only">$25,000</span><span class="all">$50,000</span></strong></div>
<div class="amount"><i></i><i></i></div></div></div>
</div>
<p class="explain"><b>Check the trigger.</b> Once you hit the milestone, can the investor still say no?</p>
${controls(2,'words','ask','Check the equity')}</div>
<div class="scene ask">
<h1>When do the<br>shares transfer?</h1>
<p class="lead">Look at both points in the agreement.</p>
<div class="stage">
<div class="sheet"><div class="timeline"><div class="stop"><b>At closing</b><p>Does the first $25k buy all the shares?</p></div><div class="stop"><b>When the rest arrives</b><p>Or does the rest buy more shares?</p></div></div></div>
<div class="callout">Ask before you sign</div>
<div class="sheet focus"><blockquote>“If the second $25k never arrives, how much equity do they keep?”</blockquote></div>
</div>
<p class="explain">Compare the share purchase agreement with the closing schedule.</p>
${controls(3,'money','words','Start again')}</div>
${disclosure('What would settle this?', 'Check whether the term sheet binds the parties, which agreement controls, and whether a side letter changes the funding conditions.')}
</div>`);
const guides=new Map([['upload',upload],['lawyer',lawyer],['payment',payment]]);
export const renderGuide=(name:string)=>guides.get(name);
export function renderProgress(p:{title:string;summary:string;read:number;units:number;files:number;issues:number;verified:number;checked:number;now:number}){
  const pct=p.units?p.read>=p.units?100:Math.min(99,Math.round(p.read*100/p.units)):0;
  const time=new Date(p.now).toISOString().slice(11,16);
  return screen('Review progress',`
  <h1>${p.title}</h1>
  <section class="meter"><div class="wheel" role="img" aria-label="${pct}% of sections reviewed"><svg viewBox="0 0 110 110" aria-hidden="true" fill="none" stroke-width="5">
  <circle cx="55" cy="55" r="48" stroke="var(--rail)"/>${pct?`<circle cx="55" cy="55" r="48" pathLength="100" stroke="var(--blue)" stroke-linecap="butt" stroke-dasharray="${pct} 100"/>`:''}</svg>
  <strong>${p.units?pct+'%':'—'}</strong></div><div><h2>${p.summary}</h2><p>${p.units?p.files+(p.files===1?' file':' files')+' received':'Waiting for the first section'}</p></div></section>
  ${p.issues?`<div class="hint alert">${icon('warn')}<span>${p.issues} ${p.issues===1?'section needs':'sections need'} a clearer copy. Ask me which files to replace.</span></div>`:''}
  <section><div class="kicker">Independent checks</div>
  <div class="row">${icon('eye')}<div><b>${p.checked?p.verified+' of '+p.checked+' findings confirmed':'No findings checked yet'}</b>
  <p>${p.checked>p.verified?'I still need to verify the rest.':'I check conclusions against the original text.'}</p></div></div></section>
  ${disclosure('What does the percentage mean?', 'This measures the sections read so far, including pages, tables and transcripts. Even at 100%, individual conclusions may still need verification.')}
  <p class="small">Snapshot at ${time} UTC · Ask me for a fresh update in Messages.</p>`);
}
