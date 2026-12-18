import type { Ownership } from './ownership.ts';
import { parseBoard, checkBounds, type Board } from './board-script.ts';

// A macro in the spirit of Teachy's SceneParts: convert facts to marks, not
// pre-rendered SVG. Keep one scale so the unchanged holding stays the same size.
function sharesScript({existing,holding,added}:Ownership) {
  const scale = 284 / (existing + added);
  if ([holding,existing-holding,added].some(n=>n>0 && n*scale<1)) {
    return `say 1 "start"
label heading at=180,34 text="holding" color=blue
label scale at=180,75 text="scale" color=white
label original at=180,115 text="existing" color=mint
say 2 "before"
label initial at=180,162 text="before" color=blue
highlight first target=initial color=blue
say 3 "issue"
arrow down at=180,196 to=180,224 color=white
label issue at=180,253 text="added" color=gold
label same at=180,296 text="unchanged" color=blue
say 4 "result"
label total at=180,337 text="total" color=mint
label answer at=180,384 text="after" color=blue
highlight emphasis target=answer color=blue`;
  }
  const x = (n:number) => Math.round((38 + n * scale) * 100) / 100;
  const mine = x(holding), old = x(existing);
  return `say 1 "start"
label heading at=180,34 text="holding" color=blue
line own at=38,79 to=${mine},79 color=blue
line rest at=${mine},79 to=${old},79 color=mint
label original at=180,115 text="existing" color=mint
say 2 "before"
label initial at=180,162 text="before" color=blue
stroke underline pts=138,181;158,179;180,178;201,178;222,180 color=blue
say 3 "issue"
arrow down at=180,196 to=180,224 color=white
line keep at=38,252 to=${mine},252 color=blue
line other at=${mine},252 to=${old},252 color=mint
line extra at=${old},252 to=322,252 color=gold
label issue at=180,287 text="added" color=gold
say 4 "result"
label total at=180,329 text="total" color=mint
label answer at=180,381 text="after" color=blue
highlight emphasis target=answer color=blue`;
}

export function ownershipBoard(data:Ownership,script:string):Board {
  const {holding,existing,added,before,after,lines} = data;
  const labels = new Map(Object.entries({
    holding: holding + ' yours', existing: existing + ' total', added: '+' + added + ' new',
    total: (existing+added) + ' total', before, after,
    unchanged:'Same holding', larger:'Larger total', others:'Other holders',
    scale:'Counts only · not to scale',
  }));
  const required = ['holding','before','added','after'];
  const keys = ['start','before','issue','result'];
  const speech = [
    "Hey, so here’s how it works. " + lines[0].replace(/^Hey! /,''),
    'That is your stake before the issue. Assume all shares have equal rights.',
    lines[1],lines[2],
  ];
  function resolve(source:string, measured=false) {
    const {beats}=parseBoard(source);
    if (beats.length!==4) throw Error('Expected four ownership sentences.');
    const ids=new Map<string,string>();
    const id=(key:string) => {
      if (!ids.has(key)) ids.set(key,'m'+ids.size);
      return ids.get(key)!;
    };
    const active=new Map<string,typeof beats[number]['commands'][number]>();
    return {beats:beats.map(({line,commands},i)=>{
      if (line!==keys[i] || !commands.some(m=>m.op==='label' && m.text===required[i]))
        throw Error('Missing ownership fact.');
      return {line:speech[i],commands:commands.map(m=>{
        // Discard model identifiers. Only server-owned labels and speech survive.
        const mark={...m,id:id(m.id)};
        if (m.target) mark.target=id(m.target);
        if (measured && m.op==='line') mark.band=true;
        if (m.op==='label') {
          const label=labels.get(m.text!);
          if (!label) throw Error('Unapproved label.');
          mark.text=label;
          checkBounds(mark);
        }
        if (m.op==='move') checkBounds(active.get(mark.id)!,mark.to);
        else if (m.op==='clear') active.clear();
        else if (m.op==='erase') active.delete(mark.id);
        else if (m.op!=='highlight') active.set(mark.id,mark);
        return mark;
      })};
    })};
  }
  if (script !== 'shares') {
    try { return resolve(script); } catch { /* use trusted geometry and counts */ }
  }
  return resolve(sharesScript(data), true);
}
