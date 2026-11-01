import { createHash } from 'node:crypto';

// This page has no desktop capture, microphone, private context, links or third-party assets.
// Its only input is a short-lived, server-gated public document frame.
const script = `
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const root = document.getElementById('document');
const status = document.getElementById('status');
let expires = 0, busy = false, current = '';
function blank() { current = ''; root.replaceChildren(); status.textContent = 'Presentation paused'; }
function text(tag, value, parent, className) {
  const element = document.createElement(tag); element.textContent = value;
  if (className) element.className = className;
  parent.append(element); return element;
}
async function refresh() {
  if (busy) return; busy = true;
  try {
    const response = await fetch('/meeting/presentation-data', {headers: {Authorization: 'Bearer ' + token}, cache: 'no-store', signal: AbortSignal.timeout(700)});
    if (!response.ok) throw new Error('closed');
    const frame = await response.json();
    if (!frame.active || !frame.document) throw new Error('closed');
    expires = performance.now() + 750;
    const fingerprint = JSON.stringify(frame);
    if (fingerprint === current) return;
    current = fingerprint;
    const document = frame.document;
    root.replaceChildren();
    text('h1', document.title, root);
    if (document.redlines.length) {
      const redline = document.redlines.find(r => r.id === frame.selectedRedlineId) || document.redlines[0];
      text('p', 'Proposed change · subject to approval', root, 'eyebrow');
      const columns = text('div', '', root, 'columns');
      const before = text('section', '', columns); text('h2', 'Current wording', before); text('p', redline.original, before, 'original');
      const after = text('section', '', columns); text('h2', 'Proposed wording', after); text('p', redline.replacement, after, 'replacement');
    } else {
      text('p', 'Contract wording', root, 'eyebrow');
      for (const paragraph of document.paragraphs.slice(0, 3)) text('p', paragraph.text, root);
    }
    status.textContent = 'Cleo · public contract view';
  } catch { expires = 0; blank(); }
  finally { busy = false; }
}
setInterval(() => { if (performance.now() > expires) blank(); }, 50);
setInterval(refresh, 250); refresh();
addEventListener('pagehide', blank);
`;
export const presentationCsp = `default-src 'none'; script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
export const presentationHtml = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Cleo public contract view</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f4ef;color:#222;font:22px/1.45 Georgia,serif;padding:42px 56px;width:100vw;height:100vh;overflow:hidden}header{font:14px/1.2 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#6b655b;margin-bottom:24px}h1{font-size:30px;font-weight:500;margin:0 0 12px}h2{font:15px system-ui,sans-serif;color:#666;margin:0 0 16px}.eyebrow{font:15px system-ui,sans-serif;margin:0 0 24px}.columns{display:grid;grid-template-columns:1fr 1fr;gap:32px}section{background:#fff;border-top:3px solid #b9b1a3;padding:24px;max-height:530px;overflow:auto}section p{white-space:pre-wrap;margin:0}.replacement{color:#185a43}.original{color:#66574f}#document>p{white-space:pre-wrap}footer{position:fixed;bottom:16px;font:13px system-ui,sans-serif;color:#777}
</style><header>Cleo / Contract discussion</header><main id="document"></main><footer id="status">Presentation paused</footer><script>${script}</script></html>`;
