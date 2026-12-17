// Fixed fictional teaching example. Do not mix these amounts into matter findings.
const palette = {
  cash:'#6CE8B6', choice:'#C2A4FF', stop:'#FF836F', gold:'#FFD567', ink:'#101013',
};

const styles = `<style>
.deal .sample{display:flex;align-items:center;gap:8px;color:#c4c4c4;font:11px var(--code);text-transform:uppercase;letter-spacing:.05em;margin-bottom:12px}
.deal .sample::before{content:"";width:20px;height:2px;background:var(--blue)}
.deal h1{font-size:clamp(31px,9vw,40px);line-height:1.04}
.deal p{font-size:15px;line-height:1.42}
.deal .diagram{width:100%;margin:16px 0;background:radial-gradient(#303037 .8px,transparent 1px) center/13px 13px,#101013;border:1px solid #25252b}
.deal .diagram text{text-anchor:middle;font:500 14px var(--type);fill:#fff}
.deal .diagram .legend{font:12px var(--code);fill:#ccc}
.deal .diagram .verb{fill:#101013;font:500 24px var(--type);letter-spacing:-.03em}
.deal .diagram .figure{font:500 23px var(--type)}
.deal .mint{color:${palette.cash}}.deal .purple{color:${palette.choice}}.deal .red{color:${palette.stop}}
.deal .route{fill:none;stroke-width:2;stroke-dasharray:4 5;animation:travel .9s linear infinite}
.deal .arrive{transform-box:fill-box;transform-origin:center;animation:resolve .48s .22s var(--ease) backwards}
.deal .later{animation-delay:.65s}
.deal .fork{margin-top:14px}
.deal .fork label{font-size:15px}
.deal .fork #one:checked~label[for=one]{background:#381c16;border-color:${palette.stop};color:${palette.stop}}
.deal .fork #both:checked~label[for=both]{background:#133026;border-color:${palette.cash};color:${palette.cash}}
.deal .fork .diagram{grid-column:span 2;margin:4px 0}
.deal #one:checked~* .paid,.deal #both:checked~* .missed{display:none}
.deal .funded,.deal:has(#both:checked) .shortfall{display:none}
.deal:has(#both:checked) .funded{display:block}
.deal .total{grid-column:span 2;display:flex;justify-content:space-between;align-items:center;gap:8px}
.deal .total strong{font:500 26px var(--type);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.deal .ask blockquote{margin-top:14px;padding-left:13px;border-left:2px solid ${palette.choice};font-size:17px}
.deal summary span{color:var(--blue);font-size:20px}
@keyframes travel{to{stroke-dashoffset:-18}}
@keyframes resolve{from{opacity:0;transform:scale(.75)}}
@media(prefers-reduced-motion:reduce){.deal .route,.deal .arrive{animation:none}}
</style>`;

function controls(step:number, back:string, next:string, action:string) {
  return `<div class="nav">${back?'<label for="'+back+'">Back</label>':'<span class="index">1 / 3</span>'}
    <span class="dots" aria-hidden="true">${[1,2,3].map(i=>'<span class="'+(step===i?'on':'')+'"></span>').join('')}</span>
    <label for="${next}">${action} <span aria-hidden="true">→</span></label></div>`;
}

function note(x:number,y:number) {
  return `<g transform="translate(${x} ${y})">
    <g class="arrive" fill="${palette.cash}" stroke="${palette.ink}" stroke-width="1.5">
      <path d="M-31-10h62v31h-62z" fill="#24865f"/><path d="M-31-15h62v31h-62z" fill="#43ba8c"/>
      <path d="M-31-20h62v31h-62z"/><path d="M-20-15h40q0 6 6 6v9q-6 0-6 6h-40q0-6-6-6v-9q6 0 6-6Z" fill="none"/>
      <circle cy="-4.5" r="10" fill="${palette.ink}"/><path d="M4-9H-1Q-7-9-3-5L2-4Q7-3 3 0H-4M0-12V3" stroke="${palette.cash}" fill="none"/>
    </g></g>`;
}

function stop(x:number,y:number) {
  return `<g transform="translate(${x} ${y})"><g class="arrive later">
    <path d="M-9-21H9L21-9V9L9 21H-9L-21 9V-9Z" fill="${palette.stop}"/>
    <path d="M-9 0H9" stroke="${palette.ink}" stroke-width="4"/></g></g>`;
}

function route(d:string, x:number,y:number,color:string) {
  return `<path class="route" d="${d}" stroke="${color}"/>
    <path d="M${x} ${y}l-9-5v10Z" fill="${color}"/>`;
}

function fork() {
  return `<svg class="diagram" viewBox="0 0 340 251" role="img" aria-label="Term sheet says shall, suggesting payment is due. Draft says may, suggesting a choice to pay or decline.">
    <text class="legend" x="61" y="24">Term sheet</text>
    <path d="M20 33h82v46H20z" fill="${palette.gold}"/><text class="verb" x="61" y="64">shall</text>
    ${route('M102 56H246',252,56,palette.cash)}
    ${note(291,56)}<text x="177" y="43">Payment due</text>
    <path d="M15 99H325" stroke="#424248"/>
    <text class="legend" x="61" y="142">New draft</text>
    <path d="M20 151h82v46H20z" fill="${palette.choice}"/><text class="verb" x="61" y="182">may</text>
    <path d="M102 174h33" stroke="${palette.choice}" stroke-width="2"/>
    ${route('M135 174V136H246',252,136,palette.cash)}
    ${route('M135 174V214H246',252,214,palette.stop)}
    <path d="M135 165l9 9-9 9-9-9Z" fill="${palette.choice}"/>
    <text x="195" y="125">Pay</text><text x="195" y="202">Decline</text>
    ${note(291,136)}${stop(291,214)}
  </svg>`;
}

function transfers() {
  return `<div class="fork" role="group" aria-label="Try both outcomes for the second payment">
    <input type="radio" class="step" name="payout" id="both" aria-label="Second payment made">
    <input type="radio" class="step" name="payout" id="one" aria-label="Second payment missed" checked>
    <label for="both">Paid</label><label for="one">Unpaid</label>
    <svg class="diagram" viewBox="0 0 340 187" role="img" aria-label="Two possible $25,000 transfers from the investor to the company">
      <text x="48" y="25">Investor</text><text x="290" y="25">Company</text>
      <g fill="${palette.choice}" stroke="#101013" stroke-width="2">
        <circle cx="48" cy="90" r="17"/><path d="M20 136q0-29 28-29t28 29Z"/>
      </g>
      <g fill="#468cff" stroke="#101013" stroke-width="2">
        <path d="M264 139V77l31-10v72Z"/><path fill="#9dc7ff" d="M295 91h22v48h-22Z"/>
        <path d="M271 90h15m-15 10h15m-15 10h15m16-9h8m-8 9h8m-34 28v-15h9v15" fill="none"/>
      </g>
      <text class="legend" x="169" y="48">First $25k</text>
      ${route('M69 82H246',252,82,palette.cash)}${note(169,82)}
      <g class="paid">${route('M82 130H246',252,130,palette.cash)}${note(169,130)}</g>
      <g class="missed">${route('M82 130H132',138,130,palette.stop)}${stop(169,130)}
        <path d="M201 130H252" stroke="#6b6868" stroke-dasharray="3 5"/></g>
      <text class="legend" x="169" y="172">Second $25k</text>
    </svg>
    <div class="total" aria-live="polite"><span>Cash received</span><strong><span class="missed">$25,000</span><span class="paid mint">$50,000</span></strong></div>
  </div>`;
}

function shares(full=false) {
  // Eight tiles represent the negotiated block, never the entire company.
  const tiles=(y:number,count:number)=>Array.from({length:8},(_,i)=>
    `<rect x="${19+i*38}" y="${y}" width="34" height="33" fill="${i<count?palette.choice:'none'}" stroke="${i<count?palette.choice:'#9085a7'}" stroke-dasharray="${i<count?'none':'3 3'}"/>`
  ).join('');
  return `<svg class="diagram" viewBox="0 0 340 192" role="img" aria-label="Two possible deals. All agreed shares upfront, or half per payment. ${full?'Both payments made.':'Only one payment made.'}">
    <text x="88" y="29">All shares up front</text><text class="figure" x="291" y="31">100%</text>
    <g class="arrive">${tiles(44,8)}</g>
    <path d="M18 96H322" stroke="#424248"/>
    <text x="102" y="123">Half per payment</text><text class="figure" x="296" y="125">${full?'100':'50'}%</text>
    <g class="arrive later">${tiles(138,full?8:4)}</g>
  </svg>`;
}

export function paymentGuide():string {
  return `${styles}<div class="lesson deal" role="group" aria-label="Example in three steps">
    <div class="sample">Fictional example · Funding</div>
    <input class="step" type="radio" name="slide" id="words" aria-label="1. Read the change" checked>
    <input class="step" type="radio" name="slide" id="money" aria-label="2. Follow the money">
    <input class="step" type="radio" name="slide" id="ask" aria-label="3. Check the equity">
    <div class="scene words">
      <h1>Who decides if you get paid?</h1>
      <p>One word changed in this example. “The investor <b class="purple">may</b> pay the second $25,000.”</p>
      ${fork()}
      <p>“Shall” suggests a duty. With <b class="purple">“may,”</b> the investor could have a choice even if you hit the milestone.</p>
      ${controls(1,'','money','Follow the money')}
    </div>
    <div class="scene money">
      <h1>Will you get the full $50,000?</h1>
      <p>The first $25,000 landed. Try changing what happens to the second payment.</p>
      ${transfers()}
      <p class="shortfall">If you budgeted for the whole deal, you’re <b class="red">$25,000 short</b>.</p>
      <p class="funded">Both payments arrived. You have the <b class="mint">full $50,000</b> to work with.</p>
      ${controls(2,'words','ask','Check the equity')}
    </div>
    <div class="scene ask">
      <div class="funded"><h1>Both payments landed.</h1>
      <p>These two approaches now give the investor the same shares. The timing was different.</p>
      ${shares(true)}</div>
      <div class="shortfall"><h1>What if they only pay half?</h1>
      <p>They’ve paid $25,000. How many of their shares do they get? It depends on when you issue them.</p>
      ${shares()}</div>
      <p>Each row shows <b class="purple">the shares you promised the investor</b>. They might own a much smaller part of the company.</p>
      <blockquote>“If the investor stops at $25,000, how many shares can they keep?”</blockquote>
      ${controls(3,'money','words','Start again')}
    </div>
    <details><summary>What would settle this? <span aria-hidden="true">+</span></summary>
      <p>Check which agreement controls, when payment becomes mandatory and when shares transfer. Ask counsel whether any side letter or buyback right changes that outcome.</p>
    </details>
  </div>`;
}
