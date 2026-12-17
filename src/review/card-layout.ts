import { paymentGuide } from './payment-guide.ts';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

// Both Jesse cards use the exact same local bundle. Pin it on public cards and
// leave the server-rendered, floating ticket intact in script-free viewers.
const bundle = new URL('../../dist/landing/ticket.js', import.meta.url);
export const motion = existsSync(bundle) ? readFileSync(bundle, 'utf8').replace(/<\/script/gi,'<\\/script') : '';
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
const expandable=(title:string,content:string)=>`<details><summary>${title}${icon('plus')}</summary>${content}</details>`;
const disclosure=(title:string,body:string,extra="")=>expandable(title,`<p>${body}</p>${extra}`);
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
export function lawyerCard(attached:boolean) {
  return `
<div class="counsel">
<div class="ticket-space"><div class="ticket-float"><div class="ticket-mount"></div>
<div class="pass">
<svg class="ink" aria-hidden="true"><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch"/></filter><rect width="100%" height="100%" filter="url(#grain)"/></svg>
<div class="paper"><span>Your Fractional<br>General Counsel</span>
<h1>Jesse Strauss</h1><span>Strauss Law PLLC</span></div>
<img src="data:image/jpeg;base64,${portrait}" alt="Jesse Strauss"></div></div></div>
<!--email_off--><a class="contact" href="mailto:Jesse@yourfractionalgc.com">${icon('mail')}Jesse@yourfractionalgc.com${icon('arrow')}</a><!--/email_off-->
</div>
<section class="fit"><h2>Why I’d ask Jesse</h2>
<p>Jesse Strauss is a New York attorney with two decades of experience in business law, corporate transactions and litigation. He began his career working under a federal judge before practicing at two major American law firms.</p>
<p>As Vice President and General Counsel of Common Living, Jesse helped grow the company from 25 to 350 employees across 10 states. He closed <mark><strong>$130 million in financing</strong></mark> and structured over <mark><strong>$100 million in real estate joint ventures.</strong></mark></p>
<p>He later served as General Counsel of Everyrealm and was named one of Crain’s New York Business’s Notable General Counsels in 2024.</p>
<p>Today, through Your Fractional General Counsel, Jesse gives founders and growing businesses access to an experienced in-house lawyer without the expense of hiring one full-time.</p></section>
${expandable('What Jesse can help you with', `<ul>
<li><p><strong>Corporate &amp; business law</strong> — Company formation, founder agreements, shareholder rights and corporate governance.</p></li>
<li><p><strong>Fundraising &amp; equity</strong> — Term sheets, investor agreements, SAFEs, convertible notes, stock options and ownership structures.</p></li>
<li><p><strong>Commercial contracts</strong> — Customer, vendor, partnership, software and licensing agreements.</p></li>
<li><p><strong>Employment law</strong> — Hiring, contractor agreements, compensation, termination and workplace disputes.</p></li>
<li><p><strong>Intellectual property</strong> — Trademarks, copyrights, trade secrets and ownership of your work.</p></li>
<li><p><strong>Mergers &amp; acquisitions</strong> — Buying or selling businesses, due diligence and deal negotiations.</p></li>
<li><p><strong>Real estate</strong> — Commercial leases, property investments, development financing and joint ventures.</p></li>
<li><p><strong>Privacy &amp; regulatory compliance</strong> — Data protection, consumer privacy, payments and securities regulations.</p></li>
<li><p><strong>Litigation &amp; dispute resolution</strong> — Breach of contract, business disputes, arbitration, settlements and appeals.</p></li>
</ul>`)}
${disclosure('What would Jesse receive?', 'When you tap Introduce us on your private card, I’ll introduce you both by email and copy you. Jesse gets my private brief, the full matter text transcript and viewing access to the entire matter folder, including drafts and new uploads. He can view the folder and ask me questions until you revoke access in Messages. Sent and downloaded copies can’t be recalled.',attached?`
<details><summary>Read both emails${icon('plus')}</summary><div class="private" id="emails"></div></details>
<details><summary>Read the transcript${icon('plus')}</summary><div class="private" id="transcript"></div></details>`:'')}
${attached?'<button class="primary" type="button" id="introduce">Introduce us</button>':
  '<details class="preview"><summary class="primary">Introduce us</summary><p>This is a sample profile. Open the card for your review in Messages to request an introduction.</p></details>'}
<p class="consent">One tap on your private card sends both emails, including the transcript to Jesse, and shares the folder until you revoke access.</p>`;
}
const lawyer=screen('Lawyer introduction',lawyerCard(false)+(motion ? `<script>${motion}</script>` : ''));
const payment=screen('Clause walkthrough',paymentGuide());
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
