export type Mark = {
  op: string;
  id: string;
  at?: [number, number];
  to?: [number, number];
  pts?: [number, number][];
  size?: [number, number];
  r?: number;
  text?: string;
  color?: string;
  band?: boolean;
  target?: string;
};

export type Board = { beats: { line: string; commands: Mark[] }[] };

const WIDTH = 360;
const HEIGHT = 420;
const COLORS = new Set(['blue', 'mint', 'gold', 'white', 'pink', 'iris']);
const OPS = new Set(['label', 'box', 'circle', 'arrow', 'line', 'stroke', 'highlight', 'move', 'erase', 'clear']);
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
// Tabs and line terminators are part of the transport; all other controls and
// bidi/zero-width formatting characters are rejected before tokenization.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;

function fail(message: string): never { throw new Error(`Invalid board script: ${message}`); }
function number(value: string, name: string): number {
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) fail(`${name} must be a number`);
  const n = Number(value);
  if (!Number.isFinite(n)) fail(`${name} is not finite`);
  return n;
}
function point(value: string, name: string): [number, number] {
  const parts = value.split(',');
  if (parts.length !== 2) fail(`${name} must be x,y`);
  const p: [number, number] = [number(parts[0], name), number(parts[1], name)];
  if (p[0] < 0 || p[0] > WIDTH || p[1] < 0 || p[1] > HEIGHT) fail(`${name} is outside the board`);
  return p;
}
function points(value: string, name: string): [number, number][] {
  const result = value.split(';').map((part, i) => point(part, `${name}[${i}]`));
  if (result.length < 2 || result.length > 64) fail(`${name} must contain 2-64 points`);
  return result;
}
function tokens(line: string): string[] {
  const result: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++;
    if (i >= line.length) break;
    const start = i;
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t' && line[i] !== '=') i++;
    if (line[i] === '=') {
      const key = line.slice(start, i);
      i++;
      if (line[i] !== '"') {
        const valueStart = i;
        while (i < line.length && line[i] !== ' ' && line[i] !== '\t') i++;
        if (i === valueStart) fail('empty argument');
        result.push(line.slice(start, i));
      } else {
        i++;
        let value = '';
        let closed = false;
        while (i < line.length) {
          const c = line[i++];
          if (c === '\\' && i < line.length && (line[i] === '"' || line[i] === '\\')) value += line[i++];
          else if (c === '"') { closed = true; break; }
          else value += c;
        }
        if (!closed) fail('unterminated quote');
        result.push(`${key}=${value}`);
      }
    } else {
      if (i === start) { i++; continue; }
      result.push(line.slice(start, i));
    }
  }
  return result;
}
function args(parts: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of parts) {
    const at = part.indexOf('=');
    if (at <= 0 || at === part.length - 1) fail('arguments must be key=value');
    const key = part.slice(0, at).toLowerCase();
    if (!/^[a-z][a-z0-9_-]*$/.test(key) || out.has(key)) fail('invalid or duplicate argument');
    out.set(key, part.slice(at + 1));
  }
  return out;
}

const allowed: Record<string,string[]> = {
  label:['at','text','color'], box:['at','size','color'], circle:['at','r','color'],
  line:['at','to','color'], arrow:['at','to','color'], stroke:['pts','color'],
  highlight:['target','color'], move:['to'], erase:[],
};

// Match the renderer's center anchors and first-point translation for strokes.
export function checkBounds(mark:Mark, destination?:[number,number]) {
  const origin=mark.at ?? mark.pts?.[0];
  if (!origin) return;
  const [x,y]=destination ?? origin;
  const [w,h]=mark.size ?? (mark.text ? [Math.max(34,mark.text.length*8+18),30] : [2*(mark.r??0),2*(mark.r??0)]);
  if (x<w/2 || x>WIDTH-w/2 || y<h/2 || y>HEIGHT-h/2) fail('shape outside board');
  for (const [px,py] of mark.pts ?? (mark.to ? [mark.to] : [])) {
    const tx=px-origin[0]+x, ty=py-origin[1]+y;
    if (tx<0 || tx>WIDTH || ty<0 || ty>HEIGHT) fail('path outside board');
  }
}

export function parseBoard(script: string): Board {
  if (typeof script !== 'string' || script.length > 6_000 || CONTROL.test(script) || /<[^>]*>|(?:https?:\/\/|www\.|javascript:|data:)|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/i.test(script)) fail('unsafe script');
  const beats: Board['beats'] = [];
  const active = new Map<string, { beat: number; command: number }>();
  let current: Board['beats'][number] | undefined;
  let sayCount = 0;
  for (const raw of script.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length > 160) fail('line exceeds 160 characters');
    if (!line.startsWith('say ')) {
      if (!current) fail('commands must follow say');
      const ts = tokens(line);
      const rawOp = ts.shift()!;
      const op = ({ ring: 'circle', ellipse: 'circle', rect: 'box', polyline: 'stroke', remove: 'erase' } as Record<string, string>)[rawOp] ?? rawOp;
      if (!OPS.has(op)) fail(`unknown command ${rawOp}`);
      if (op === 'clear') {
        if (ts.length) fail('clear takes no arguments');
        if (current.commands.length >= 10) fail('beat exceeds 10 commands');
        current.commands.push({ op, id: 'clear' }); active.clear(); continue;
      }
      const id = ts.shift();
      if (!id || !ID.test(id)) fail('invalid id');
      const a = args(ts);
      for (const [canonical, aliases] of [['at', ['position', 'center', 'from']], ['r', ['radius']], ['pts', ['points', 'path']], ['color', ['colour']]] as const) {
        for (const alias of aliases) if (a.has(alias)) {
          if (a.has(canonical)) fail('duplicate alias');
          a.set(canonical, a.get(alias)!);
          a.delete(alias);
        }
      }
      for (const key of a.keys()) if (!allowed[op].includes(key)) fail('unexpected argument');
      const mark: Mark = { op, id };
      const get = (key: string) => a.get(key);
      if (get('color') !== undefined) { if (!COLORS.has(get('color')!)) fail('invalid color'); mark.color = get('color'); }
      if (op === 'label') { const at = get('at'), text = get('text'); if (!at || !text || text.length > 26 || CONTROL.test(text)) fail('label needs bounded at and text'); mark.at = point(at, 'at'); mark.text = text; }
      else if (op === 'box') { const at = get('at'), size = get('size'); if (!at || !size) fail('box needs at and size'); mark.at = point(at, 'at'); const s = size.split(',').map((x, i) => number(x, `size[${i}]`)); if (s.length !== 2 || s.some(x => x <= 0 || x > 360)) fail('invalid size'); mark.size = [s[0], s[1]]; }
      else if (op === 'circle') { const at = get('at'), r = get('r'); if (!at || !r) fail('circle needs at and r'); mark.at = point(at, 'at'); mark.r = number(r, 'r'); if (mark.r <= 0 || mark.r > 210) fail('invalid radius'); }
      else if (op === 'arrow' || op === 'line') { const at = get('at'), to = get('to'); if (!at || !to) fail(`${op} needs at and to`); mark.at = point(at, 'at'); mark.to = point(to, 'to'); }
      else if (op === 'stroke') { const pts = get('pts'); if (!pts) fail('stroke needs pts'); mark.pts = points(pts, 'pts'); }
      else if (op === 'highlight') { const target = get('target'); if (!target || !ID.test(target) || !active.has(target)) fail('highlight target must be active'); mark.target = target; }
      else if (op === 'move') { const to = get('to'); if (!to || !active.has(id)) fail('move needs active id and to'); mark.to = point(to, 'to'); }
      else if (op === 'erase') { if (ts.length || !active.has(id)) fail('erase needs an active id'); }
      if (op==='move') {
        const ref=active.get(id)!;
        checkBounds(beats[ref.beat].commands[ref.command], mark.to);
      } else checkBounds(mark);
      if (current.commands.length >= 10) fail('beat exceeds 10 commands');
      const index = current.commands.length;
      current.commands.push(mark);
      if (op === 'erase') active.delete(id);
      else if (op !== 'move' && op !== 'highlight') active.set(id, { beat: beats.length - 1, command: index });
      continue;
    }
    const m = /^say\s+([1-9]\d*)\s+"([^"\\]*(?:\\.[^"\\]*)*)"$/.exec(line);
    if (!m) fail('say must be say N "sentence"');
    const sentence = m[2].replace(/\\(["\\])/g, '$1');
    if (!sentence || sentence.length > 160 || CONTROL.test(sentence)) fail('invalid sentence');
    const n = Number(m[1]);
    if (n !== sayCount + 1) fail('say numbers must be consecutive');
    sayCount++; current = { line: sentence, commands: [] }; beats.push(current);
  }
  if (sayCount < 3 || sayCount > 6) fail('board needs 3-6 say groups');
  if (beats.some(beat => beat.commands.length === 0)) fail('every say needs a drawing command');
  return beats.length ? { beats } : fail('empty board');
}
