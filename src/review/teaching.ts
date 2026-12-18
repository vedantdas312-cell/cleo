import type { Scene, Citation } from './scene.ts';
import type { ShareIssue } from '../investigation/calculations.ts';

export function safe(text:string) {
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&#39;');
}
const blue='#579bff',mint='#62edba',gold='#ffd363',pink='#ff8278',iris='#bb9aff';
const fmt=(n:number)=>n.toLocaleString('en-US');
const ink='#0b111c';
const label=(x:number,y:number,text:string,size=13,color='white',anchor='middle')=>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" fill="${color}">${safe(text)}</text>`;
const canvas=(desc:string,art:string,h=185)=>
  `<svg class="chalk" viewBox="0 0 340 ${h}" role="img" aria-label="${safe(desc)}">${art}</svg>`;
const line=(d:string,c:string)=>`<path class="trace" d="${d}" pathLength="1" stroke="${c}" stroke-width="2" fill="none"/>`;
const arrow=(x:number,y:number,c:string)=>`<path d="M${x-6} ${y-5}l6 5-6 5" fill="none" stroke="${c}" stroke-width="2"/>`;
const count=(n:number,fn:(i:number)=>string)=>Array.from({length:n},(_,i)=>fn(i)).join('');
const teach=(copy:string)=>'<p class="teach">'+copy+'</p>';
export function switcher(id:string,first:string,last:string,body:string,after=false) {
  return `<div class="experiment">
    <input type="radio" name="${id}" id="${id}A" class="choice start" ${after?'':'checked'}>
    <input type="radio" name="${id}" id="${id}B" class="choice end" ${after?'checked':''}>
    <div class="options"><label for="${id}A">${safe(first)}</label><label for="${id}B">${safe(last)}</label></div>
    ${body}</div>`;
}

export function shares({existing,added}:ShareIssue,index:number) {
  const total=existing+added;
  const ratio=added/total;
  if(![existing,added,total].every(n=>Number.isSafeInteger(n)&&n>0)||ratio<.0001||ratio>.9999)return '';
  const fraction=(n:number)=>n.toLocaleString('en-US',{style:'percent',maximumFractionDigits:2});
  const old=fraction(existing/total),part=fraction(ratio);
  const stack=(x:number,y:number,color:string)=>`<g transform="translate(${x} ${y})">${count(3,i=>
    `<path d="M-14 ${8-i*5}l14 -7 14 7-14 7z" fill="${color}" stroke="${ink}" stroke-width="1.5"/>`)}</g>`;
  const ring=canvas('Existing block of '+fmt(existing)+' shares with an optional '+fmt(added)+' new shares',
    `<circle cx="92" cy="96" r="77" fill="none" stroke="#88acfa77" stroke-dasharray="1 5"/>
     <g transform="rotate(-90 92 96)" fill="none" stroke-width="27">
     <circle cx="92" cy="96" r="56" stroke="${blue}"/>
     <circle class="slice" cx="92" cy="96" r="56" stroke="${gold}" pathLength="100" stroke-dasharray="100 100" stroke-dashoffset="${100-ratio*100}"/>
     </g>`+
     label(92,81,'TOTAL SHARES',10,'#c7cee1')+
     `<g class="was">${label(92,108,fmt(existing),Math.min(23,136/fmt(existing).length))}</g>
      <g class="now">${label(92,108,fmt(total),Math.min(23,136/fmt(total).length))}</g>`+
     stack(198,46,blue)+label(220,51,'Existing',15,'white','start')+
     label(186,79,fmt(existing)+' shares',13,blue,'start')+
     `<g class="now">${stack(198,116,gold)}${label(220,121,'New issue',15,'white','start')}
      ${label(186,149,'+ '+fmt(added)+' shares',13,gold,'start')}</g>`+
     `<g class="was">${line('M189 127H297',gold)}${arrow(297,127,gold)}${label(188,151,'Try issuing shares',13,gold,'start')}</g>`,190);
  return switcher('issue'+index,'Before','Issue shares',ring+
    '<div class="was">'+teach('The existing shares make up <b>100%</b> of this starting total.')+'</div>'+
    '<div class="now">'+teach('The new shares account for <em>'+part+'</em>. The original '+fmt(existing)+' shares now represent <b>'+old+'</b>.')+'</div>',true);
}

export function amounts(s:Extract<Scene,{kind:'bars'}>,refs:Citation[],delta:string) {
  const [a,b]=s.values,hi=Math.max(a,b);
  const days=/^(business)?days?$/.test(s.unit)&&hi<=60&&s.values.every(Number.isSafeInteger);
  const dayLabel=s.unit.startsWith('business')?'business day':'day';
  const zero=days?'Each square is one '+dayLabel+'.':'The same scale applies to both amounts.';
  function plot(value:number,i:number){
    const c=i?gold:mint;
    const blocks=days?count(hi,k=>{
      const x=22+(k%10)*30, y=54+Math.floor(k/10)*28;
      return k<value?`<rect class="appear" style="animation-delay:${k*.018}s" x="${x}" y="${y}" width="24" height="22" rx="3" fill="${c}"/>`:
        `<path d="M${x} ${y}h24v22h-24z m4 18 16 -14" fill="none" stroke="${pink}" stroke-width="1.3"/>`;
    }):`<rect x="22" y="58" width="296" height="30" fill="#263144"/><rect class="grow" x="22" y="58" width="${296*value/hi}" height="30" fill="${c}"/>`;
    const h=days?Math.ceil(hi/10)*28+64:112;
    return canvas(refs[i].focus,label(22,33,refs[i].focus,19,c,'start')+
      label(318,32,'Source '+(i+1),12,'#d2daee','end')+blocks,h);
  }
  if(days)return '<div class="compare-art">'+plot(a,0)+plot(b,1)+'</div>'+teach(zero+' The <i>slashed days</i> disappear in the shorter period.');
  return '<div class="compare-art">'+s.values.map((n,i)=>'<div>'+plot(n,i)+'</div>').join('')+'</div>'+
    teach(days?zero:delta==='Figures as written in each source'?zero:'Each bar starts at zero. Compare where they end.');
}

export function calendarArt(s:Extract<Scene,{kind:'dates'}>){
  if(s.dates.length!==2)return '';
  const [a,b]=s.dates.map(x=>new Date(x.date));
  const gap=(b.getTime()-a.getTime())/86400000;
  const calendar=(x:number,date:Date,c:string)=>`<g transform="translate(${x} 26)">
    <path d="M0 0h86v91H0z" fill="${c}"/><path d="M6 27h74v58H6z" fill="#0c1524"/>
    <path d="M18 -6v12m50 0V-6" stroke="white" stroke-width="4"/>
    ${label(43,20,date.toLocaleString('en-US',{timeZone:'UTC',month:'short'}).toUpperCase(),14,ink)}
    ${label(43,61,String(date.getUTCDate()),33,c)}
    ${label(43,78,String(date.getUTCFullYear()),12,'#dfe5ff')}</g>`;
  return canvas(gap+' calendar days apart',calendar(14,a,mint)+calendar(240,b,iris)+
    line('M110 73H230',gold)+arrow(230,73,gold)+label(170,58,fmt(gap),21,gold)+label(170,95,gap===1?'day apart':'days apart',13),137)+
    teach('That’s the gap in calendar days. Check whether your agreement counts business days.');
}

// Illustrate a changed phrase only when the two clauses support the same
// comparison. Original text and the reviewer's caveats stay available.
export function wording(refs:Citation[]) {
  if(refs.length===1){
    const clause=/^(If [^,;.!?]{2,100}), (.{1,140})$/i.exec(refs[0].quote);
    if(!clause)return '';
    const branches=canvas('A condition leads to two questions. Does the stated event happen?',
      '<path d="M170 8l70 30-70 30-70-30z" fill="'+iris+'"/>'+label(170,43,'Condition',14,ink)+
      line('M100 38H69V83m-5 -6 5 6 5 -6',mint)+line('M240 38H271V83m-5 -6 5 6 5 -6',gold)+
      label(69,105,'Met',16,mint)+label(271,105,'Not met',16,gold),122);
    return '<p class="assumption">“'+safe(clause[1])+'…”</p>'+branches+
      switcher('trigger','Met','Not met',
        '<div class="was">'+teach('Here’s what the clause says happens next. “'+safe(clause[2])+'”')+'</div>'+
        '<div class="now">'+teach('This sentence alone doesn’t tell you what happens. Check for an exception or a backup plan.')+'</div>');
  }
  if(refs.length!==2)return '';
  const pair=refs.map(x=>x.focus.toLowerCase());
  if(pair.includes('shall')&&pair.includes('may')&&refs.every(x=>!/(?:may|shall) (?:not|never)\b/i.test(x.quote))){
    return canvas('Shall points to a duty. May opens another path.',
      `<rect x="17" y="13" width="131" height="43" fill="${mint}"/><rect x="191" y="13" width="131" height="43" fill="${iris}"/>`+
      label(82,41,'shall',21,ink)+label(256,41,'may',21,ink)+
      line('M82 56V116m-5 -6 5 6 5 -6',mint)+line('M256 56V69Q256 81 242 81H223Q207 81 207 96V116m-5 -6 5 6 5 -6',iris)+
      line('M256 69Q256 81 271 81H288Q304 81 304 96V116m-5 -6 5 6 5 -6',pink)+
      label(82,141,'Duty',16,mint)+label(207,141,'Act',16,iris)+label(304,141,'Decline',16,pink),160)+
      teach('“Shall” suggests a duty. “May” can leave a choice. Check the surrounding conditions.');
  }
  if(pair.includes('before or')&&pair.includes('')&&refs.every(x=>/\bmust assign inventions created (?:before or )?during the engagement\b/i.test(x.quote))){
    const earlier=pair.indexOf('before or');
    const lineArt=(y:number,i:number)=>{
      const extra=i===earlier;
      return label(14,y-11,'Source '+(i+1),12,'#bec9e5','start')+
        `<path d="M16 ${y+9}h307" stroke="#7186a1" stroke-dasharray="3 4"/>
        <rect class="grow" x="170" y="${y}" width="152" height="18" fill="${blue}"/>`+
        (extra?`<rect class="grow" x="17" y="${y}" width="150" height="18" fill="${gold}"/>`:'');
    };
    return canvas('The wording in source '+(earlier+1)+' also covers time before the engagement.',
      label(86,28,'Earlier work',15,gold)+label(250,28,'During the job',15,blue)+
      lineArt(75,0)+lineArt(134,1)+
      '<path d="M168 43V171" stroke="white" stroke-dasharray="4 3"/><circle cx="168" cy="43" r="4" fill="white"/>'+
      label(168,189,'Start date',12),204)+
      teach('<em>“Before or”</em> pulls earlier work into the wording. Does the agreement exclude any of your projects?');
  }
  return '';
}
export const artStyles=`
.reader .chalk{display:block;width:100%;height:auto;background:radial-gradient(#293248 .85px,transparent 1px) center/13px 13px,linear-gradient(125deg,#101d35,#0f1015);border:1px solid #293142}
.reader .chalk text{font-family:var(--type);font-weight:500;letter-spacing:-.02em}
.reader .compare-art .chalk{border-bottom:0}
.reader .compare-art .chalk:last-child{border-bottom:1px solid #293142}
.reader .teach{font:400 16px/1.38 var(--type);color:#e8eaf3;margin:14px 0}
.reader .teach b{color:#80b5ff}.reader .teach em{font-style:normal;color:#ffd363}.reader .teach i{font-style:normal;color:#ff8278}
.reader .choice{position:absolute;opacity:0;width:1px;height:1px}
.reader .options{display:flex;gap:6px;margin-bottom:8px}
.reader .options label{background:#121623;border:1px solid #232c3f;line-height:44px;text-align:center;flex:1;cursor:pointer}
.reader .start:checked~.options label:first-child,.reader .end:checked~.options label:last-child{border-color:var(--blue);background:#102746;color:#bad7ff}
.reader .choice:focus-visible~.options{outline:2px solid white}
.reader .start:checked~* .now,.reader .start:checked~.now,.reader .end:checked~* .was,.reader .end:checked~.was{display:none}
.reader .slice{transition:stroke-dashoffset .65s var(--ease)}
.reader .start:checked~.chalk .slice{stroke-dashoffset:100}
.reader .end:checked~.chalk .slice{animation:makeSpace .75s var(--ease) backwards}
.reader .appear{animation:reveal .38s var(--ease) backwards}
.reader .grow{transform-box:fill-box;transform-origin:left;animation:stretch .65s var(--ease) backwards}
.reader .trace{stroke-dasharray:1;animation:draw .7s ease backwards}
@keyframes makeSpace{from{stroke-dashoffset:100}}
@media(prefers-reduced-motion:reduce){.reader .chalk *{animation:none!important;transition:none!important}}
`;
