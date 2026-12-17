import type { Lesson, Scene, Citation } from './scene.ts';
import { screen } from './card-layout.ts';

function safe(text:string) {
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&#39;');
}
const styles=`
.reader h1{font-size:clamp(24px,7vw,32px);line-height:1.13}
.reader .stage{margin:18px 0}
.reader .sheet{margin:10px 0 0}.reader .sheet:first-child{margin:0}
.reader .sheet p{color:inherit;white-space:pre-line}
.reader .sheet blockquote{font-size:20px;white-space:pre-wrap}
.reader .sheet small{display:block;color:var(--faint);font-size:12px;line-height:1.35}
.reader .sheet mark{box-decoration-break:clone;-webkit-box-decoration-break:clone;border-bottom:2px solid #6798ff}
.reader .sheet b{display:block;margin-top:6px}
.reader .barline{margin:12px 0 4px;background:var(--rail);border-radius:8px;overflow:hidden}
.reader .barline i{display:block;height:16px;background:#316ef6;animation:stretch .48s both;transform-origin:left}
@keyframes stretch{from{transform:scaleX(0)}}
.reader .terms{font-size:13px;font-weight:600;letter-spacing:0;color:var(--blue)}
.reader .nav{margin:12px 0}.reader .nav label:first-child{min-width:40px}
.reader .source{min-height:44px;padding:9px 0;color:var(--muted);font-size:14px}
.reader .source b{display:block;color:var(--ink)}.reader details{margin:12px 0}
.reader .ledger-line{padding:9px 0;border-bottom:1px solid var(--line);font-size:15px;white-space:pre-wrap}
.reader .ledger-line:last-child{border:0}
.reader .timeline .stop p{color:var(--faint)}
.reader .nav .kicker{color:var(--muted)}
.reader .sr-only{position:absolute;clip-path:inset(100%);height:1px;width:1px}
.unlock input{color:var(--ink);background:var(--wash);border:1px solid var(--line);width:100%;border-radius:12px;padding:14px;font-size:23px;margin:12px 0;letter-spacing:.18em}
.unlock label{display:block;margin-top:18px}
`;
const location=(s:Citation)=>safe(s.path)+' · '+(/^(pdf|docx)(-|$)/.test(s.kind)?'p. ':'unit ')+s.page+' · '+'version '+safe(s.digest.slice(0,8));
function quote(s:Citation) {
  const pos=s.focus?s.quote.indexOf(s.focus):-1;
  if(pos<0)return safe(s.quote);
  return safe(s.quote.slice(0,pos))+'<mark>'+safe(s.focus)+'</mark>'+safe(s.quote.slice(pos+s.focus.length));
}
const labels={timing:'Timing',ownership:'Ownership',payments:'Money',comparison:'Compare terms',obligations:'Obligations'};
const names={dates:'See the dates',passages:'Read the wording',bars:'Compare values',effect:'What it means',question:'What to ask',calculation:'Check the math'};
function draw(s:Scene,refs:Citation[]) {
  switch(s.kind){
    case 'passages': return s.sources.map((v,i)=>
      (i?'<div class="callout">Compare this wording</div>':'')+
      `<article class="sheet${i?' focus':''}"><small>${location(v)}</small><blockquote>${quote(v)}</blockquote></article>`).join('');
    case 'bars':return s.values.map((n,i)=>`<article class="sheet"><small>${location(refs[i])}</small>
      <b>${safe(refs[i].focus)}</b><div class="barline"><i style="width:${n/Math.max(...s.values)*100}%"></i></div></article>`).join('')+
      '<div class="callout">Figures from the two passages</div>';
    case 'dates':return '<article class="sheet"><div class="timeline">'+s.dates.map(({date,source})=>
      `<div class="stop"><b>${safe(date)}</b><small>${location(source)}</small><p>${safe(source.quote)}</p></div>`).join('')+
      '</div></article><div class="callout">Dates mentioned, in calendar order</div>';
    case 'calculation':return '<article class="sheet"><small>Checked calculation</small><b>'+safe(s.condition)+'</b>'+
      s.steps.map(l=>`<div class="ledger-line">${safe(l)}</div>`).join('')+'</article>';
    case 'effect':return `<article class="sheet"><small>Preliminary reading</small><p>${safe(s.text)}</p></article>
      <div class="callout">What could change that?</div>
      <article class="sheet focus"><p>${safe(s.caveat)}</p></article>`;
    case 'question':return (s.question?`<article class="sheet"><small>Open question</small><blockquote>${safe(s.question)}</blockquote></article>`:'')+
      `<article class="sheet focus"><small>Next step</small><p>${safe(s.action)}</p></article>`;
  }
}
export function renderLesson(lesson:Lesson) {
  const {scenes}=lesson;
  const refs=scenes.flatMap(s=>s.kind==='passages'?s.sources:[]);
  const show=scenes.map((_,i)=>`#beat${i}:checked~.beat${i}{display:block}`).join('');
  return screen('Document walkthrough',`<div class="lesson reader" role="group" aria-label="Preliminary review">
    <div class="terms">${labels[lesson.topic]} · Preliminary review</div><h1>${safe(lesson.title)}</h1>
    ${scenes.map((s,i)=>`<input class="step" type="radio" name="beat" id="beat${i}" aria-label="${i+1}. ${names[s.kind]}" ${i?'':'checked'}>`).join('')}
    ${scenes.map((s,i)=>{
      const next=(i+1)%scenes.length;
      return `<section class="scene beat${i}"><div class="stage">${draw(s,refs)}</div>
        <div class="nav">${i?`<label for="beat${i-1}">Back</label>`:'<span></span>'}
        <span class="index">${i+1} / ${scenes.length}</span>
        <label for="beat${next}">${next?names[scenes[next].kind]:'Start again'} →</label></div>
      </section>`;
    }).join('')}
    <details><summary>Check the sources <span>＋</span></summary>
    ${refs.map(s=>`<div class="source"><b>${location(s)}</b>“${safe(s.quote)}”</div>`).join('')}</details>
    <p class="small">This explains one finding. Check the full documents and any amendments with counsel before relying on it.</p>
    </div>`,styles+show);
}

export function unlockPage(wrong=false) {
  return screen('Private walkthrough',`<h1>Open your walkthrough</h1>
    <p>Use the one-time code Teya sent separately in your private iMessage thread. Keep it private.</p>
    ${wrong?'<p role="alert">That code didn’t match. Check the latest message.</p>':''}
    <form method="post" class="unlock"><label for="pin">8-digit code</label>
      <input id="pin" type="text" name="pin" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" required>
      <button class="primary">Open walkthrough →</button></form>`,styles);
}
