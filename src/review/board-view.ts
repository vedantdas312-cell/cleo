import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { screen } from './card-layout.ts';
import { styles } from './scene-view.ts';
import { safe } from './teaching.ts';
import type { Board } from './board-script.ts';

const bundled = new URL('./board-player.bundle.js', import.meta.url);
const player = existsSync(bundled) ? readFileSync(bundled,'utf8') :
  await (await import('./build-player.ts')).buildPlayer('board');
const hash = createHash('sha256').update(player).digest('base64');
const policy = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const css = styles + `
.board .chalk{max-height:58svh;margin:0 auto;touch-action:pan-y}
.board .board-surface{position:relative;margin-top:16px}
body:has(.board [data-start]:not([hidden])){cursor:pointer}
.board .board-surface button{position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;color:var(--ink);cursor:pointer}
.board .board-surface button span{background:var(--paper);padding:10px 14px;border:1px solid var(--line)}
.board [hidden]{display:none!important}
.board .teach{min-height:4.15em;text-wrap:pretty}
.board .controls:not([hidden]){display:grid;grid-template-columns:1fr 1fr;gap:8px}
.board button{margin:0;min-height:44px;background:var(--rail);color:var(--ink);border:1px solid var(--line);font:500 15px var(--type)}
.board button.primary{grid-column:1/-1;background:var(--blue);color:var(--paper)}
.board button:disabled{opacity:.42}
.board button:focus-visible{outline:2px solid var(--ink)}
.board .small{margin-top:10px}
.board [data-status]:empty{display:none}`;

export function renderBoard(board:Board,expires:number) {
  const script = safe(JSON.stringify(board));
  const html = screen('Example walkthrough',`<div class="lesson reader board" role="group" tabindex="-1" aria-label="Illustrative example" data-board-player data-expires="${expires}">
    <div class="terms">Illustrative example · AI voice</div>
    <div class="board-surface">
    <svg class="chalk" viewBox="0 0 360 420" role="img" aria-label="Teya’s drawing. Full explanation below."></svg>
      <button type="button" data-start hidden><span>Tap anywhere to start</span></button>
    </div>
    <p class="teach" data-caption aria-live="polite"></p>
    <div class="controls" hidden><button type="button" class="primary" data-voice>Unmute Teya (AI voice)</button>
      <button type="button" data-pause disabled>Pause</button><button type="button" data-replay disabled>Replay</button>
    </div>
    <p class="small" role="status" data-status></p>
    <details><summary>Read the explanation <span>＋</span></summary>
    ${board.beats.map(({line})=>'<p class="teach">'+safe(line)+'</p>').join('')}</details>
    <p class="small">Hypothetical illustration. Check the actual terms and assumptions.</p>
    <div hidden data-script>${script}</div>
  </div>`,css);
  return {html:html.replace('</body>',()=>'<script>'+player+'</script></body>'),policy};
}
