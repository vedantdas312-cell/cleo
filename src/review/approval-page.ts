import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {screen,portrait} from './card-layout.ts';

const client=readFileSync(new URL('./approval-client.js',import.meta.url),'utf8');
export function approvalPage(){
  const nonce=randomBytes(18).toString('base64');
  const policy=`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/style; img-src data: https://accounts.google.com`;
  const html=screen('Private review',`
    <div class="kicker" id="stage">Private Messages</div>
    <h1 id="title">Opening your review</h1>
    <p id="caption"></p>
    <section id="panel" hidden>
      <form><label for="code">One-time code</label>
      <input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" required maxlength="8" placeholder="00000000">
      <button class="primary">Continue</button></form>
      <p class="small">Next, check what you’re signing in for and choose your Google account.</p>
    </section>
    <template id="profile"><div class="person"><img width="72" height="72" alt="" src="data:image/jpeg;base64,${portrait}"><div><strong>Jesse Strauss</strong><br>Your Fractional General Counsel</div></div></template>
    <p id="status" role="status" aria-live="polite"></p>
    <script nonce="${nonce}">${client}</script>`,`
      h1{margin-top:14px;font-size:clamp(30px,9vw,40px)}
      input{display:block;width:100%;margin-top:9px;padding:14px;background:var(--rail);border:1px solid #555;color:white;font:22px var(--code);letter-spacing:.18em}
      .kicker,#status{color:#82afff}
      .person{display:flex;align-items:center;gap:14px}.person img{object-fit:cover;border-radius:50%}
      .person strong{font-size:19px}#panel details{margin:12px 0}.private{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55}
      button:disabled{opacity:.5;pointer-events:none}button.primary:after{content:"→"}
      :focus-visible{outline:2px solid white;outline-offset:3px}`);
  return {html,policy};
}
