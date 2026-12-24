import type { Lesson, Scene, Citation } from './scene.ts';
import { screen } from './card-layout.ts';

import { safe, amounts, shares, wording, calendarArt, artStyles } from './teaching.ts';
export const styles=artStyles+`
.reader h1{font-size:clamp(29px,9vw,40px);line-height:1.07;margin-top:12px}
.reader .stage{margin:18px 0}.reader .impact{font-size:16px;line-height:1.4;padding-top:12px;border-top:1px solid var(--line)}.reader .impact small{display:block;color:#ffcb78;font-size:14px;line-height:1.45;margin-top:8px}.reader .assumption{font-size:15px;margin-bottom:12px}.reader .stage details{margin-top:8px}.reader .stage .sheet small:before{background:#62edba}.reader .stage .sheet.focus small:before{background:#ffd363}.reader .stage .sheet.focus mark{background:#ffd36330;border-color:#ffd363}
.reader .sheet p{white-space:pre-line;font-size:16px}
.reader .sheet blockquote{font-size:clamp(20px,5.65vw,24px);white-space:pre-wrap}
.reader .sheet small{display:flex;align-items:center;gap:8px;font-size:12px;line-height:1.35;letter-spacing:0;text-transform:none}
.reader .sheet small:before{content:"";width:6px;height:6px;background:var(--blue);flex:none}
.reader .sheet mark{border-bottom:2px solid var(--blue);animation:highlight .48s ease both}
@keyframes highlight{from{background:transparent;border-color:transparent}}
.reader .sheet b{display:block;margin:10.36px 0 0;font-size:23px;letter-spacing:-.02em}
@keyframes stretch{from{transform:scaleX(0)}}
.reader .difference{font-size:18px;margin:12px 0 0}.reader .difference:before{content:"↔"}
.reader .terms{display:flex;align-items:center;gap:10px;font-size:11px}
.reader .terms:before{content:"";background:var(--blue);width:18px;height:2px}
.reader .nav{margin:12px 0}.reader .nav label:first-child{min-width:40px}
.reader .source{min-height:44px;padding:8px 0 16px;color:var(--body);font-size:14px}
.reader .source b{display:block;margin-bottom:7px;color:var(--muted);font:12px/1.35 var(--code)}
.reader details{margin:22px 0 0;border-bottom:1px solid var(--line)}
.reader .ledger-line{padding:14px 0;border-bottom:1px solid var(--line);font:13px/1.45 var(--code);white-space:pre-wrap}
.reader .ledger-line:last-child{border:0}
.reader .ledger-line strong{display:block;color:var(--muted);font:400 14px/1.35 var(--type);margin-bottom:5px}
.reader .ledger-line:last-child strong{color:var(--blue)}
.reader .timeline .stop p{font-size:14px}
.reader .small{margin-top:16px}
.unlock input{color:var(--ink);background:#000;border:1px solid var(--muted);width:100%;border-radius:0;padding:14px;font:23px/1.2 var(--code);margin:10px 0;letter-spacing:.18em}
.unlock label{display:block;margin-top:26.89px}
`;
const location=(s:Citation,version=false)=>safe(s.path)+' · '+(/^(pdf|docx)(-ocr|-mixed)?$/.test(s.kind)?'p. ':'unit ')+s.page+(version?' · version '+safe(s.digest.slice(0,8)):'');
function quote(s:Citation) {
  const pos=s.focus?s.quote.indexOf(s.focus):-1;
  if(pos<0)return safe(s.quote);
  return safe(s.quote.slice(0,pos))+'<mark>'+safe(s.focus)+'</mark>'+safe(s.quote.slice(pos+s.focus.length));
}
const labels={timing:'Timing',ownership:'Ownership',payments:'Money',comparison:'Compare terms',obligations:'Obligations',vesting:'Vesting',liability:'Liability'};
const names={dates:'See the dates',passages:'Read the wording',bars:'Compare values',effect:'What it means',question:'What to ask',calculation:'Check the math'};
function comparison(s:Extract<Scene,{kind:'bars'}>) {
  const [a,b]=s.values;
  const unit=s.unit.replace(/^businessday/,'business day');
  if(!s.values.every(Number.isSafeInteger))return 'Figures as written in each source';
  const difference=Math.abs(a-b);
  const number=difference.toLocaleString('en-US');
  if(['£','$','€'].includes(unit))return 'Difference of '+unit+number;
  const quantity=unit==='%'?'percentage points':unit.replace(/s?$/,'s');
  return 'Difference of '+number+' '+(difference===1?quantity.replace(/s$/,''):quantity);
}
function calculationLine(line:string) {
  // Keep the original numbered operands. Split only the standard workings layout.
  const parts=line.split('  ');
  const body=parts.length===2?'<strong>'+safe(parts[0])+'</strong>'+safe(parts[1]):safe(line);
  return '<div class="ledger-line">'+body+'</div>';
}
function draw(s:Scene,refs:Citation[],index:number,example=false) {
  switch(s.kind){
    case 'passages': return s.sources.map((v,i)=>
      (i?'<div class="callout">Compare this wording</div>':'')+
      `<article class="sheet${i?' focus':''}"><small>${location(v)}</small><blockquote>${quote(v)}</blockquote></article>`).join('');
    case 'bars':return amounts(s,refs,comparison(s))+
      '<div class="callout difference">'+safe(comparison(s))+'</div>';
    case 'dates':return calendarArt(s)+'<article class="sheet"><div class="timeline">'+s.dates.map(({date,source})=>
      `<div class="stop"><b>${safe(date)}</b><small>${location(source)}</small><p>${safe(source.quote)}</p></div>`).join('')+
      '</div></article>';
    case 'calculation': {
      const diagram=s.issue?shares(s.issue,index):'';
      const steps=s.steps.map(calculationLine).join('');
      return '<p class="assumption">'+safe(s.condition)+'</p>'+(diagram?
        diagram+'<details><summary>Check the calculation <span>＋</span></summary>'+steps+'</details>':
        '<article class="sheet"><small>Checked calculation</small>'+steps+'</article>');
    }
    case 'effect': {
      const art=wording(refs);
      if(art)return art+'<div class="impact">'+safe(s.text)+'<small>'+safe(s.caveat)+'</small></div>';
      return `<article class="sheet"><small>${example?'Example':'Preliminary reading'}</small><p>${safe(s.text)}</p></article>
      <div class="callout">What could change that?</div>
      <article class="sheet focus"><p>${safe(s.caveat)}</p></article>`;
    }
    case 'question':return (s.question?`<article class="sheet"><small>Open question</small><blockquote>${safe(s.question)}</blockquote></article>`:'')+
      `<article class="sheet focus"><small>Next step</small><p>${safe(s.action)}</p></article>`;
  }
}
export function renderLesson(lesson:Lesson,example=false) {
  const {scenes}=lesson;
  const refs=scenes.flatMap(s=>s.kind==='passages'?s.sources:[]);
  const show=scenes.map((_,i)=>`#beat${i}:checked~.beat${i}{display:block}`).join('');
  return screen(example?'Example walkthrough':'Document walkthrough',`<div class="lesson reader" role="group" aria-label="${example?'Illustrative example':'Preliminary review'}">
    <div class="terms">${labels[lesson.topic]} · ${example?'Illustrative example':'Preliminary review'}</div><h1>${safe(lesson.title)}</h1>
    ${scenes.map((s,i)=>`<input class="step" type="radio" name="beat" id="beat${i}" aria-label="${i+1}. ${names[s.kind]}" ${i?'':'checked'}>`).join('')}
    ${scenes.map((s,i)=>{
      const next=(i+1)%scenes.length;
      return `<section class="scene beat${i}"><div class="stage">${draw(s,refs,i,example)}</div>
        <div class="nav">${i?`<label for="beat${i-1}">Back</label>`:'<span></span>'}
        <span class="index">${i+1} / ${scenes.length}</span>
        <label for="beat${next}">${next?names[scenes[next].kind]:'Start again'} →</label></div>
      </section>`;
    }).join('')}
    ${example?'':`<details><summary>Check the sources <span>＋</span></summary>
    ${refs.map(s=>`<div class="source"><b>${location(s,true)}</b>“${safe(s.quote)}”</div>`).join('')}</details>`}
    <p class="small">${example?'This is a hypothetical illustration. Check the actual agreement and assumptions.':'This explains one finding. Check the full documents and any amendments with counsel before relying on it.'}</p>
    </div>`,styles+show);
}

export function unlockPage(wrong=false) {
  return screen('Private walkthrough',`<h1>Open your walkthrough</h1>
    <p>Use the one-time code Teya sent separately in your private iMessage thread. Keep it private.</p>
    ${wrong?'<p role="alert">That code didn’t match. Check the latest message.</p>':''}
    <form method="post" class="unlock"><label for="pin">8-digit code</label>
      <input id="pin" type="text" name="pin" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" required>
      <button class="primary">Open walkthrough</button></form>`,styles)
    // The form needs a non-null Origin on navigation POST. Send only the
    // origin as referrer, never the private walkthrough path or code.
    .replace('<head>','<head><meta name="referrer" content="strict-origin">');
}
