import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {screen} from './card-layout.ts';

const bundle=readFileSync(new URL('../../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js',import.meta.url),'utf8');
const client=readFileSync(new URL('./approval-client.js',import.meta.url),'utf8');
export function approvalPage(){
  const nonce=randomBytes(18).toString('base64');
  const policy=`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/style; img-src data: https://accounts.google.com`;
  const html=screen('Private approval',`
    <div class="kicker" id="stage">Private Messages</div>
    <h1 id="title">Check your<br>request</h1>
    <p id="caption">Enter the 8-digit code Teya sent separately in your private iMessage thread. This request expires after 15 minutes.</p>
    <section id="panel">
      <form><label for="code">One-time code</label>
      <input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" required maxlength="8" placeholder="00000000">
      <button class="primary">Continue</button></form>
      <p class="small">Next, check what you’re signing in for and choose your Google account.</p>
    </section>
    <p id="status" role="status" aria-live="polite"></p>
    <script nonce="${nonce}">${bundle.replace(/<\/script/gi,'<\\/script')}</script>
    <script nonce="${nonce}">${client}</script>`,`
      h1{margin-top:14px;font-size:clamp(30px,9vw,40px)}
      input{display:block;width:100%;margin-top:9px;padding:14px;background:var(--rail);border:1px solid #555;color:white;font:22px var(--code);letter-spacing:.18em}
      .kicker,#status{color:#82afff}#details{white-space:pre-wrap;overflow-wrap:anywhere;border-block:1px solid var(--line);padding:20px 0;font-size:16px;line-height:1.55}
      .primary.decline{background:var(--paper);color:var(--ink);border:1px solid #888;transition:none}
      .primary.decline:hover,.primary.decline:active{background:#292929;color:white}
      button:disabled{opacity:.5;pointer-events:none}button.primary:after{content:"→"}.primary.decline:after{content:"×"}
      :focus-visible{outline:2px solid white;outline-offset:3px}`);
  return {html,policy};
}
