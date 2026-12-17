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
const css=`
:root{color-scheme:light dark;--paper:#fff;--ink:#131925;--muted:#586273;--blue:#204fd1;--line:#e3e7ed;--soft:#f1f5ff;--wash:#f6f7fa;--red:#a12e38;--rose:#ffe8e9;--green:#00694f;--mint:#d7f6eb;--rail:#dae4fc;--accent:#a34a08;--fog:#fff3dc}
@media(prefers-color-scheme:dark){:root{--paper:#101218;--ink:#f2f5ff;--muted:#b3baca;--blue:#99b6ff;--line:#303640;--soft:#1b2844;--wash:#1b1e26;--red:#ffa3a7;--rose:#522634;--green:#75efd1;--mint:#0c3b38;--rail:#303e58;--accent:#ffc777;--fog:#442b16}}
*{box-sizing:border-box}
body{margin:0 auto;max-width:470px;padding:0 clamp(16px,5.6vw,26px) max(20px,env(safe-area-inset-bottom));background:var(--paper);color:var(--ink);font:16px/1.44 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;letter-spacing:-.018em;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
header,.row,summary,.bar,.meter{display:flex;align-items:center;justify-content:space-between;gap:12px}
header{height:60px;color:var(--muted);font-size:13px;font-weight:500;letter-spacing:0;border-bottom:1px solid var(--line);margin-bottom:22px}
.logo{display:flex;align-items:center;color:var(--blue);font:800 30px/.9 "Helvetica Neue",Arial,sans-serif;letter-spacing:-.083em;padding-bottom:5px}
.logo:before{content:"";width:20px;height:20px;background:radial-gradient(currentColor 1.35px,transparent 1.6px) 0 0/5px 5px;transform:skewY(-12deg);margin:5px 7px 0 0}
h1,h2,p,blockquote{margin:0}h1{font-size:clamp(28px,8.2vw,34px);line-height:1.04;font-weight:630;letter-spacing:-.05em;text-wrap:balance}
h2{font-size:17px;font-weight:600;letter-spacing:-.03em}
p{color:var(--muted);font-size:15px;margin-top:8px;line-height:1.42;text-wrap:pretty}
b,strong{font-weight:620}svg{display:block;flex-shrink:0}
main>section{margin:20px 0}
small,.small{font-size:13px;letter-spacing:0;color:var(--muted)}
.kicker{font:600 11px/1.4 ui-monospace,Menlo,monospace;text-transform:uppercase;letter-spacing:.085em;color:var(--muted)}
details{border-top:1px solid var(--line)}summary{min-height:54px;padding:12px 0;font-weight:570;list-style:none;cursor:pointer;line-height:1.25}
summary::-webkit-details-marker{display:none}summary svg{color:var(--blue);margin-left:auto}details[open] summary svg{transform:rotate(45deg)}details p{margin:0 12px 16px 0}
:focus-visible{outline:3px solid var(--blue);outline-offset:3px}
.hint{display:flex;align-items:flex-start;gap:10px;padding:14px 15px;background:var(--soft);border-radius:16px;color:var(--blue);margin-top:16px;font-size:14px;line-height:1.4;font-weight:500}
.hint svg{margin-top:1px;width:18px;height:18px}
blockquote{font-family:Georgia,serif;font-size:clamp(21px,5.9vw,25px);letter-spacing:-.022em;line-height:1.38;margin-top:6px}
.counsel{container-type:inline-size}
.ticket-space{position:relative;padding:16px 3.5% 22px;perspective:1200px;isolation:isolate}
.ticket-space:before{content:"";position:absolute;inset:auto 11% 11px;height:7%;border-radius:50%;background:#54220347;filter:blur(8px);animation:shade 5.2s ease-in-out infinite}
.ticket-float{position:relative;transform-style:preserve-3d;animation:floatTicket 5.2s ease-in-out infinite}
.tilt{will-change:transform;transform-style:preserve-3d;transition:transform 420ms cubic-bezier(.22,1,.36,1);touch-action:pan-y pinch-zoom;user-select:none;-webkit-user-select:none;cursor:grab}
.tilt[data-hover]{transition:none}.tilt:active{cursor:grabbing}
.ticket-space:has([data-hover]) :is(.ticket-float,.pass:before),.ticket-space:has([data-hover]):before{animation-play-state:paused}
@keyframes floatTicket{
  0%,100%{transform:translateY(4px) rotateX(5deg) rotateY(-5deg) rotateZ(-2.2deg)}
  50%{transform:translateY(-8px) rotateX(-4deg) rotateY(5deg) rotateZ(1.6deg)}
}
@keyframes shade{50%{transform:scaleX(.82);opacity:.5}}
.warp,.glare,.pass:before{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.warp{opacity:.83;z-index:-1}
.pass:before{content:"";width:170%;left:-60%;background:radial-gradient(ellipse at 42% 34%,#ffddac,#ff9b59 42%,#ed6418 76%);animation:drift 8s ease-in-out infinite alternate;z-index:-2}
@keyframes drift{to{transform:translateX(26%)}}
.glare{background:var(--glare,transparent)}
@media(prefers-color-scheme:dark){.ticket-space:before{background:#000b}}
@media(prefers-reduced-motion:reduce){.ticket-float,.ticket-space:before,.pass:before{animation:none}.tilt{cursor:auto}}
.pass{position:relative;isolation:isolate;display:grid;grid-template-columns:61% 39%;color:#441f0c;border-radius:3.4cqw;overflow:hidden;background:radial-gradient(ellipse 66% 82% at 42% 32%,#ffd1a6 0%,#ffb676 46%,#ff8b40 81%,#f7772a);-webkit-mask:radial-gradient(circle at 61% 0,transparent 2.65cqw,#000 2.9cqw) top/100% 51% no-repeat,radial-gradient(circle at 61% 100%,transparent 2.65cqw,#000 2.9cqw) bottom/100% 51% no-repeat}
.pass:after{content:"";position:absolute;inset:0 auto 0 61%;width:1px;background:repeating-linear-gradient(#50271099 0 5px,transparent 5px 10px)}
.paper{position:relative;display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start;gap:4cqw;min-height:57.35cqw;padding:6cqw 2cqw 6cqw 5.8cqw;text-transform:uppercase}
.ink{position:absolute;inset:0;width:100%;height:100%;mix-blend-mode:soft-light;opacity:.65;pointer-events:none}
.paper h1{font-size:8.75cqw;line-height:1;font-weight:500;letter-spacing:-.01em;max-width:48cqw}
.paper span{font-size:max(11px,3cqw);font-weight:400;line-height:1.35;letter-spacing:.016em}
.primary{display:block;width:100%;margin:16px 0 0;padding:14px 18px;font:inherit;font-weight:600;letter-spacing:-.02em;color:white;background:#2056da;border:0;border-radius:26px;text-align:center;cursor:pointer;min-height:50px}
.primary:active{transform:scale(.98)}.consent{font-size:13px;text-align:center;margin:10px auto 0}
details.preview{border:0}.preview summary{display:block}.preview summary+p{margin:12px 0}
.pass img{height:100%;min-height:0;object-fit:cover;object-position:44% center;position:absolute;left:61%;width:39%}
.contact{display:flex;align-items:center;gap:10px;padding:17px 0;color:var(--blue);font-size:clamp(14px,4.7cqw,17px);font-weight:550;text-decoration:none;border-bottom:1px solid var(--line)}
.contact svg:last-child{margin-left:auto;transform:rotate(-45deg)}
.fit{margin:18px 0}.fit h2{font-size:23px;letter-spacing:-.04em}.fit p{font-size:16px;line-height:1.45;color:var(--ink)}
.fit mark{background:linear-gradient(transparent 62%,#ffaf5455 62%);color:inherit}
.row{justify-content:flex-start;padding:12px 0;gap:15px}.row+.row{border-top:1px solid var(--line)}
.row svg{color:var(--blue)}.row p{font-size:14px;margin-top:2px}.row b{font-size:16px}
.folder{width:93px;margin-right:-4px;transform:rotate(-8deg)}
.check{display:flex;align-items:center;gap:12px;padding:12px 0;cursor:pointer;min-height:54px;line-height:1.35;font-size:15px}
.check+.check{border-top:1px solid var(--line)}
.check input{width:23px;height:23px;flex-shrink:0;border:1.6px solid var(--muted);border-radius:50%;appearance:none;margin:0;cursor:pointer}
.check input:checked{background:var(--blue);border-color:var(--blue)}
.check input:checked:after{display:block;content:"";margin:4px 7px;width:5px;height:10px;transform:rotate(42deg);border:solid var(--paper);border-width:0 2px 2px 0}
.check input:checked+span{color:var(--muted);text-decoration:line-through}
.meter{justify-content:flex-start;gap:18px}.wheel{position:relative;flex:0 0 108px;display:grid;place-items:center;aspect-ratio:1}
.wheel svg{width:100%;height:100%;position:absolute;inset:0;transform:rotate(-90deg)}
.wheel strong{font-size:26px;letter-spacing:-.05em;font-variant-numeric:tabular-nums}.meter p{margin-top:4px;font-size:14px}
.alert{color:var(--accent);background:var(--fog);margin:12px 0 20px}
@media(max-width:350px){.meter{gap:12px}.wheel{flex-basis:86px}.wheel strong{font-size:23px}.folder{width:76px}header{height:50px;margin-bottom:16px}}

.lesson{--coach:#155ee6;--sky:#e8f0ff;--bold:#193262;--focus:#226df9;--tint:#dceaff;--sheet:#fff;--line2:#c6d6f5;--faint:#526683;position:relative}
body:has(.lesson) header{height:52px;margin-bottom:17px}.lesson h1{font-size:clamp(28px,7.5vw,33px);letter-spacing:-.052em;line-height:1.04}
.lesson .lead{margin:8px 0 14px}.lesson .kicker{color:var(--faint)}
.step{position:absolute;width:1px;height:1px;opacity:0}
.scene{display:none}
#words:checked~.words,#money:checked~.money,#ask:checked~.ask{display:block}
.stage{isolation:isolate;position:relative;padding:16px;border-radius:22px;overflow:hidden;background:radial-gradient(circle,#98bafa60 .8px,transparent 1px) 2px 2px/14px 14px,linear-gradient(145deg,#d9e8ff,#eff6ff 55%,#d1e4ff);color:var(--bold);border:1px solid #d5e4fa}
.sheet{position:relative;background:var(--sheet);border-radius:11px;box-shadow:0 10px 24px #153d8821,0 1px 5px #153d8810;padding:16px 16px 19px}
.sheet+.sheet{margin-top:10px}
.sheet .kicker{display:flex;align-items:center;gap:8px;font-size:10px;letter-spacing:.075em}
.sheet blockquote{font-size:clamp(19px,5.45vw,23px);line-height:1.35;color:#14203b;margin-top:8px}
.sheet mark{position:relative;background:var(--tint);border-radius:4px;color:#0f409c;padding:1px 3px}
.stroke{position:absolute;bottom:-6px;width:117%;left:-9%;height:10px;overflow:visible}
.stroke path,.draw{stroke-dasharray:1;stroke-dashoffset:0;animation:draw .65s ease .18s backwards}
@keyframes draw{from{stroke-dashoffset:1}}
.callout{display:flex;position:relative;width:fit-content;max-width:100%;margin:16px auto 13px;background:var(--coach);color:white;padding:8px 13px;border-radius:14px 14px 14px 4px;box-shadow:0 6px 12px #164cbd37;font-size:14px;font-weight:600;line-height:1.3;letter-spacing:-.018em;animation:floatIn .42s .42s ease backwards}
.callout:after{content:"";position:absolute;bottom:-10px;left:48%;border:5px solid transparent;border-top:8px solid var(--coach)}
@keyframes floatIn{from{opacity:0;transform:translate(6px,6px)}}
.focus{border:1.5px solid #3772f7;box-shadow:0 0 0 4px #367df921,0 8px 18px #204fb51a}
.lesson .explain{margin:16px 0 12px;font-size:16px;line-height:1.45;color:var(--ink);min-height:2em}
.lesson .explain b{color:var(--blue)}
.lesson .nav{display:flex;align-items:center;justify-content:space-between;margin-top:18px;gap:10px}
.nav label{display:flex;min-height:46px;align-items:center;justify-content:center;cursor:pointer;font-weight:600;border-radius:24px;padding:0 17px;font-size:15px;gap:8px}
.nav label:first-child{padding:0 6px;color:var(--muted)}
.nav label:last-child{background:var(--coach);color:white}.nav label:active{transform:scale(.97)}
.dots{display:flex;gap:5px;align-items:center}.dots span{display:block;width:8px;height:8px;background:var(--line);border-radius:8px}.dots span.on{width:24px;background:var(--blue)}
.step:focus-visible~.scene .nav label:last-child{outline:2px solid var(--blue);outline-offset:3px}
.transfer{display:flex;align-items:center;justify-content:center;gap:10px;font-size:15px;font-weight:600}
.transfer .party{white-space:nowrap;display:grid;place-items:center;gap:6px;min-width:56px}
.transfer .party svg{width:47px;height:47px;border-radius:50%;background:#eef4ff;color:#215edf;padding:11px}
.transfer .flow{flex:auto;display:grid;justify-items:center;max-width:126px}
.flow span{font-size:12px;color:var(--faint)}.flow svg{width:100%;height:25px}
.fork{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.fork label{border-radius:13px;border:1px solid var(--line2);text-align:center;cursor:pointer;background:var(--sheet);color:var(--bold);font-weight:600;line-height:44px}
#both:checked~label[for=both],#one:checked~label[for=one]{background:var(--coach);color:white;box-shadow:0 3px 8px #003d9421;border-color:var(--coach)}
.funds{grid-column:span 2;color:var(--bold);padding:14px;background:var(--sheet);border-radius:12px}
.funds strong{font-size:21px;font-variant-numeric:tabular-nums}
.amount{display:flex;gap:4px;margin-top:8px}.amount i{flex:1;background:var(--focus);height:12px;border-radius:4px;transition:background .3s ease}
#one:checked~.funds .amount i+i{background:repeating-linear-gradient(120deg,#cedcff 0 3px,#f6f9ff 3px 7px)}
#one:checked~.funds .all,#both:checked~.funds .only{display:none}
#both:focus-visible~label[for=both],#one:focus-visible~label[for=one]{outline:2px solid var(--blue);outline-offset:3px}
.money .stage,.ask .stage{padding:19px 16px}
.money .callout{margin:14px auto 11px}.money .callout:after{left:48%}
.timeline{padding:1px 0 0 23px;border-left:2px dashed #b6cef7;margin-left:10px}
.timeline .stop{position:relative;padding:0 0 17px}.timeline .stop:last-child{padding:0}
.stop:before{content:"";position:absolute;top:3px;left:-32px;width:10px;height:10px;background:#fff;border:3px solid var(--focus);border-radius:50%}
.stop b{font-size:17px}.stop p{color:var(--faint);margin-top:3px;font-size:14px}
.ask .callout{margin:16px 0 16px 10px}.ask blockquote{margin:0}
.lesson .nav .index{font-size:13px;font-weight:600;color:var(--muted)}
.lesson .nav .index small{font-size:12px}
.lesson details{margin-top:20px}
@media(max-width:350px){.sheet{padding:14px 12px}.stage,.money .stage,.ask .stage{padding:13px}.nav label{font-size:14px;padding:0 12px}.lesson .nav{gap:4px}.transfer{gap:5px}.transfer .party{font-size:13px}.sheet.transfer{padding:10px 6px}}
@media(prefers-color-scheme:dark){.lesson .stage{background:radial-gradient(circle,#719ded5e .8px,transparent 1px) 2px 2px/14px 14px,linear-gradient(145deg,#18335b,#111e3a 75%);border-color:#314a70}.lesson .sheet{--sheet:#182540;--bold:#f5f8ff;--faint:#b9c9eb;color:var(--bold)}.sheet blockquote{color:#f3f6ff}.sheet mark{background:#234c91;color:white}.focus{border-color:#6ea3ff}.lesson .fork{--sheet:#182540;--bold:#f5f8ff;--faint:#b9c9eb;--line2:#364760}.stroke path{stroke:#76a9ff}}
@media(prefers-reduced-motion:reduce){*,*::after{animation:none!important;transition:none!important}}
`;
export function screen(label:string,content:string,extraStyle=""){
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teya · ${label}</title><style>${css}${extraStyle}</style></head>
  <body><header><span class="logo">teya</span>${label}</header><main>${content}</main></body></html>`;
}
const disclosure=(title:string,body:string)=>`<details><summary>${title}${icon('plus')}</summary><p>${body}</p></details>`;
const note=(body:string)=>`<div class="hint">${icon('chat')}<span>${body}</span></div>`;
const folder=`<svg class="folder" viewBox="0 0 114 94" aria-hidden="true">
<path fill="#123dba" d="M7 16Q7 9 14 9H40L52 20H96Q103 20 103 27V80H7Z"/>
<rect fill="#acc6ff" x="19" y="12" width="72" height="65" rx="4" transform="rotate(-8 55 42)"/>
<rect fill="#f3f6ff" stroke="#c6d6ff" x="23" y="15" width="70" height="64" rx="4" transform="rotate(5 58 47)"/>
<path stroke="#b1c8ff" stroke-width="3" d="M33 25l23 2m-23 5 44 4"/>
<path fill="#3269f4" d="M4 35Q4 30 9 30H45L54 37H103Q110 37 109 44L104 78Q103 85 96 85H16Q10 85 9 79Z"/>
<path stroke="#fff" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M55 71V49m-9 9 9-9 9 9"/></svg>`;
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
const underline='<svg class="stroke" viewBox="0 0 70 10" preserveAspectRatio="none" aria-hidden="true"><path d="M2 7 Q24 1 68 4" pathLength="1" stroke="#226df9" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>';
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
<svg viewBox="0 0 100 25" aria-hidden="true"><path class="draw" pathLength="1" d="M3 13 H95 M87 5 L95 13 L87 21" stroke="#2463e9" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg></div>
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
  <section class="meter"><div class="wheel" role="img" aria-label="${pct}% of sections reviewed"><svg viewBox="0 0 110 110" aria-hidden="true" fill="none" stroke-width="9">
  <circle cx="55" cy="55" r="48" stroke="var(--rail)"/>${pct?`<circle cx="55" cy="55" r="48" pathLength="100" stroke="var(--blue)" stroke-linecap="round" stroke-dasharray="${pct} 100"/>`:''}</svg>
  <strong>${p.units?pct+'%':'—'}</strong></div><div><h2>${p.summary}</h2><p>${p.units?p.files+(p.files===1?' file':' files')+' received':'Waiting for the first section'}</p></div></section>
  ${p.issues?`<div class="hint alert">${icon('warn')}<span>${p.issues} ${p.issues===1?'section needs':'sections need'} a clearer copy. Ask me which files to replace.</span></div>`:''}
  <section><div class="kicker">Independent checks</div>
  <div class="row">${icon('eye')}<div><b>${p.checked?p.verified+' of '+p.checked+' findings confirmed':'No findings checked yet'}</b>
  <p>${p.checked>p.verified?'I still need to verify the rest.':'I check conclusions against the original text.'}</p></div></div></section>
  ${disclosure('What does the percentage mean?', 'This measures the sections read so far, including pages, tables and transcripts. Even at 100%, individual conclusions may still need verification.')}
  <p class="small">Snapshot at ${time} UTC · Ask me for a fresh update in Messages.</p>`);
}
