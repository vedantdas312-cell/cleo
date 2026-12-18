/* Tiny, deterministic SVG renderer for Teachy's 2-D board script. */
const NS = 'http://www.w3.org/2000/svg';
const W = 360, H = 420;
const COLORS = { blue:'#579bff', mint:'#62edba', gold:'#ffd363', white:'#fff', pink:'#ff8278', iris:'#bb9aff' };
const el = (name, attrs = {}) => {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};
const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const ease = t => t * t * (3 - 2 * t);
const point = p => [Number(p?.[0]) || 0, Number(p?.[1]) || 0];
const colour = name => COLORS[name] || name || COLORS.blue;
const centre = (mark, fallback = [W / 2, H / 2]) => mark.at ? point(mark.at) : fallback;
const esc = value => String(value ?? '');

function commandProgress(index, count, elapsed) {
  // A short overlap keeps the board feeling drawn, while a beat stays under ~2s.
  const start = index * 190;
  return clamp((elapsed - start) / 420);
}

function pathFor(mark) {
  const pts = (mark.pts || []).map(point);
  if (!pts.length) return '';
  return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(' ');
}

function roughPath(mark, progress) {
  const pts = (mark.pts || []).map(point);
  if (pts.length < 2) return pathFor(mark);
  const lengths = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  let left = total * clamp(progress), out = [pts[0]];
  for (let i = 0; i < lengths.length && left > 0; i++) {
    const a = pts[i], b = pts[i + 1], take = Math.min(left, lengths[i]);
    const f = lengths[i] ? take / lengths[i] : 0;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    left -= take;
  }
  return out.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(' ');
}

function bounds(mark) {
  const [x, y] = centre(mark);
  if (mark.op === 'label') { const width = Math.max(34, esc(mark.text).length * 8 + 18); return [x - width / 2, y - 15, width, 30]; }
  if (mark.op === 'box') { const [w, h] = mark.size || [80, 48]; return [x - w / 2, y - h / 2, w, h]; }
  if (mark.op === 'circle') { const r = Number(mark.r) || 24; return [x - r, y - r, r * 2, r * 2]; }
  if (mark.op === 'stroke') { const ps = (mark.pts || []).map(point); if (ps.length) { const xs = ps.map(p => p[0]), ys = ps.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; } }
  if (mark.op === 'arrow' || mark.op === 'line') { const to = point(mark.to || [x + 50, y]); return [Math.min(x, to[0]), Math.min(y, to[1]), Math.abs(to[0] - x), Math.abs(to[1] - y)]; }
  return [x - 30, y - 17, 60, 34];
}

function drawMark(mark, progress, state) {
  if (mark.op === 'erase' || mark.op === 'clear' || progress <= 0) return null;
  const g = el('g', { 'data-board-id': mark.id || '' });
  const ink = colour(mark.color);
  const stroke = { fill:'none', stroke:ink, 'stroke-width':2.4, 'stroke-linecap':'round', 'stroke-linejoin':'round' };
  const [x, y] = centre(mark);
  if (mark.op === 'label') {
    const text = esc(mark.text);
    const width = Math.max(34, text.length * 8 + 18);
    const bg = el('rect', { x:x - width / 2, y:y - 15, width, height:30, rx:15, fill:ink, opacity:.18 });
    const t = el('text', { x, y:y + 5, fill:ink, 'font-size':14, 'font-family':'ui-rounded, system-ui, sans-serif', 'font-weight':600, 'text-anchor':'middle' });
    // Reveal from the left without shifting the baseline as characters appear.
    t.textContent = text;
    if (progress < 1) {
      const clip = el('clipPath', {id:'ink-' + mark.id});
      clip.append(el('rect',{x:x-width/2, y:y-18, width:width*progress, height:36}));
      g.append(clip);
      t.setAttribute('clip-path','url(#ink-' + mark.id + ')');
      bg.setAttribute('opacity', String(.18 * progress));
    }
    g.append(bg, t);
  } else if (mark.op === 'box') {
    const [w, h] = mark.size || [80, 48];
    g.append(el('rect', { x:x - w / 2, y:y - h / 2, width:w, height:h, rx:8, ...stroke, 'stroke-dasharray':`${2 * (w + h)}`, 'stroke-dashoffset':`${2 * (w + h) * (1 - progress)}` }));
  } else if (mark.op === 'circle') {
    const r = Number(mark.r) || 24;
    g.append(el('circle', { cx:x, cy:y, r, ...stroke, 'stroke-dasharray':`${2 * Math.PI * r}`, 'stroke-dashoffset':`${2 * Math.PI * r * (1 - progress)}` }));
  } else if (mark.op === 'arrow' || mark.op === 'line') {
    const to = point(mark.to || [x + 50, y]);
    const p = progress < 1 ? [x + (to[0] - x) * progress, y + (to[1] - y) * progress] : to;
    if (mark.band) {
      const width = Math.max(0, p[0] - x);
      g.append(el('rect', { x, y:y-12, width, height:24, fill:ink, opacity:.22 }));
      let d = 'M'+x+' '+(y-12)+'h'+width+'M'+x+' '+(y+12)+'h'+width;
      for (let i=0; i<width; i+=6)
        d += 'M'+(x+i)+' '+(y+11)+'l'+Math.min(5,width-i)+' -22';
      g.append(el('path',{ d, ...stroke, 'stroke-width':2 }));
    } else g.append(el('line', { x1:x, y1:y, x2:p[0], y2:p[1], ...stroke }));
    if (progress < 1) g.append(el('circle',{cx:p[0],cy:p[1],r:4,fill:ink}));
    if (progress > .82 && mark.op === 'arrow') {
      const angle = Math.atan2(to[1] - y, to[0] - x), size = 8;
      const a = [to[0] - size * Math.cos(angle - .55), to[1] - size * Math.sin(angle - .55)];
      const b = [to[0] - size * Math.cos(angle + .55), to[1] - size * Math.sin(angle + .55)];
      g.append(el('path', { d:`M${a[0]},${a[1]} L${to[0]},${to[1]} L${b[0]},${b[1]}`, ...stroke }));
    }
  } else if (mark.op === 'stroke') {
    g.append(el('path', { d:roughPath(mark, progress), ...stroke, 'stroke-width':3.2 }));
  } else if (mark.op === 'highlight') {
    const target = state.get(mark.target);
    if (!target) return null;
    const [bx, by, bw, bh] = bounds(target);
    const cx=bx+bw/2, cy=by+bh/2, rx=bw/2+8, ry=bh/2+6;
    const loop = `M${cx-rx},${cy} C${cx-rx},${cy-ry*1.35} ${cx+rx},${cy-ry*1.32} ${cx+rx},${cy} S${cx-rx},${cy+ry*1.32} ${cx-rx},${cy-3}`;
    g.append(el('path', { d:loop, ...stroke, pathLength:1, 'stroke-dasharray':'1 1', 'stroke-dashoffset':1-progress }));
  } else return null;
  return g;
}

export function createBoard(svg, board) {
  if (!svg || !board || !Array.isArray(board.beats)) throw new TypeError('createBoard needs an SVG and a Board');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  let lastFrame = null;
  const reset = () => { lastFrame = null; svg.replaceChildren(); };
  const seek = (index, elapsedMs = 0) => {
    const i = Math.max(-1, Math.min(board.beats.length - 1, Number(index))), time = elapsedMs === Infinity ? Infinity : Math.max(0, elapsedMs);
    const duration = 420 + 190 * ((board.beats[i]?.commands.length || 1) - 1);
    const frameKey = `${i}:${Math.min(time,duration)}`;
    if (frameKey === lastFrame) return;
    lastFrame = frameKey;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (i < 0) return;
    const state = new Map();
    for (let beat = 0; beat <= i; beat++) {
      const commands = board.beats[beat]?.commands || [];
      for (let n = 0; n < commands.length; n++) {
        const command = commands[n], p = beat < i || time === Infinity ? 1 : commandProgress(n, commands.length, time);
        if (command.op === 'clear') { if (p >= 1) state.clear(); continue; }
        if (command.op === 'erase') { if (p >= 1) state.delete(command.id); continue; }
        if (command.op === 'move') {
          const mark = state.get(command.id);
          if (mark && p > 0) {
            const origin = mark.at || mark.pts?.[0];
            if (!origin) continue;
            const dx = (command.to[0] - origin[0]) * ease(p);
            const dy = (command.to[1] - origin[1]) * ease(p);
            const translate = ([x,y]) => [x + dx, y + dy];
            if (mark.at) mark.at = translate(mark.at);
            if (mark.to) mark.to = translate(mark.to);
            if (mark.pts) mark.pts = mark.pts.map(translate);
          }
          continue;
        }
        if (p > 0) state.set(command.id, { ...command, at: command.at ? point(command.at) : command.at, _progress:p });
      }
    }
    for (const mark of state.values()) {
      const node = drawMark(mark, mark._progress ?? 1, state);
      if (node) svg.appendChild(node);
    }
  };
  reset();
  return { seek, reset };
}
