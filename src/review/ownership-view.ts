import { createHash } from 'node:crypto';
import { screen } from './card-layout.ts';
import { playerBundle } from './ownership-bundle.ts';
import type { Ownership } from './ownership.ts';
import { styles } from './scene-view.ts';
import { safe, switcher } from './teaching.ts';

const style=styles+`
.ownership .controls{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0}
.ownership button:not(.primary){min-height:44px;background:#121623;border:1px solid #232c3f;font:inherit;flex:1;cursor:pointer}
.ownership .primary{margin:0}.ownership button:disabled{opacity:.55;cursor:default}
.ownership [role=status]{min-height:1.4em}
.ownership .ledger-line,.ownership .teach{overflow-wrap:anywhere}
.ownership[data-step="2"] .result{border-bottom:2px solid var(--blue)}
.ownership .controls[hidden]{display:none}
`;
const fmt=(n:number)=>n.toLocaleString('en-US');

function diagram({holding,existing,added,before,after}:Ownership){
  const total=existing+added;
  // As in shares(), avoid a misleading ring when a segment is subpixel.
  if([holding,existing-holding,added].some(n=>n>0 && n/total<.0001)) return '';
  const label=(n:number)=>`<text x="92" y="108" text-anchor="middle" font-size="${Math.min(23,136/fmt(n).length)}" fill="white">${fmt(n)}</text>`;
  const legend=(y:number,name:string,n:number,color:string)=>`
    <circle cx="198" cy="${y}" r="6" fill="${color}"/>
    <text x="212" y="${y+5}" font-size="14" fill="white">${name}</text>
    <text x="212" y="${y+24}" font-size="14" fill="${color}">${fmt(n)}</text>`;
  // Static, exact endpoints remain usable when JavaScript is unavailable.
  const ring=(sum:number)=>`<g transform="rotate(-90 92 96)" fill="none" stroke-width="27">
    <circle cx="92" cy="96" r="56" stroke="#ffd363"/>
    <circle cx="92" cy="96" r="56" stroke="#62edba" pathLength="100" stroke-dasharray="${existing/sum*100} 100"/>
    <circle cx="92" cy="96" r="56" stroke="#579bff" pathLength="100" stroke-dasharray="${holding/sum*100} 100"/>
    </g>`;
  return `<svg class="chalk" viewBox="0 0 340 190" role="img" aria-label="You keep ${fmt(holding)} shares. Issuing ${fmt(added)} takes the total from ${fmt(existing)} to ${fmt(total)} and your stake from ${safe(before)} to ${safe(after)}.">
    <circle cx="92" cy="96" r="77" fill="none" stroke="#88acfa77" stroke-dasharray="1 5"/>
    <g data-still><g class="was">${ring(existing)}</g><g class="now">${ring(total)}</g></g>
    <g transform="translate(92 96)" data-ring>
      <path data-count="${holding}" fill="#579bff"/><path data-count="${existing-holding}" fill="#62edba"/><path data-count="${added}" fill="#ffd363"/>
    </g>
    <text x="92" y="81" text-anchor="middle" font-size="10" fill="#c7cee1">TOTAL SHARES</text>
    <g class="was">${label(existing)}</g><g class="now">${label(total)}</g>
    ${legend(30,'Your shares',holding,'#579bff')}${legend(80,'Other original',existing-holding,'#62edba')}
    <g class="now">${legend(130,'New issue',added,'#ffd363')}</g>
    <g class="was"><path d="M189 127H297" stroke="#ffd363"/><text x="188" y="151" font-size="13" fill="#ffd363">Try issuing shares</text></g>
  </svg>`;
}

export function renderOwnership(data:Ownership,expires:number):{html:string;policy:string}{
  const {holding,existing,added,before,after}=data;
  const count=fmt(holding), total=fmt(existing+added);
  const panel=switcher('issue','Before','Issue shares',diagram(data)+`
    <div class="was"><p class="teach">You own <b>${count} of ${fmt(existing)}</b> shares. That’s <b>${safe(before)}</b>.</p></div>
    <div class="now"><p class="teach">You still own <b>${count}</b>. The company issued <em>${fmt(added)}</em> more to someone else. With ${total} shares in total, your stake falls from ${safe(before)} to <b class="result">${safe(after)}</b>.</p></div>`);
  const html=screen('Example walkthrough',`<div class="lesson reader ownership" role="group" aria-label="Illustrative example" data-ownership-player data-expires="${expires}">
    <div class="terms">Ownership · Illustrative example</div><h1>How new shares change your percentage</h1>
    <div class="stage">${panel}
      <details><summary>Check the calculation <span>＋</span></summary>
        <div class="ledger-line"><strong>Before</strong>${count} / ${fmt(existing)} → ${safe(before)}</div>
        <div class="ledger-line"><strong>After issuing ${fmt(added)} more</strong>${count} / ${total} → ${safe(after)}</div>
      </details>
      <div class="controls" hidden><button class="primary" type="button" data-voice>Unmute Teya (AI voice)</button>
        <button type="button" data-pause disabled>Pause</button><button type="button" data-replay disabled>Replay</button>
      </div>
      <p class="small" role="status" data-status></p>
    </div><p class="small">Hypothetical illustration. Assumes equal share rights and that you receive no new shares.</p>
  </div>`,style);
  const hash=createHash('sha256').update(playerBundle).digest('base64');
  return {html:html.replace('</body>',()=>`<script>${playerBundle}</script></body>`),policy:`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`};
}
