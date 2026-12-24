import { checkBounds, type Board, type Mark } from './board-script.ts';

// Server-side scene templates, one per example topic, in the spirit of the
// checked `shares` macro in board-director.ts: Maru passes structured facts
// (topic, title, steps, question, next) and the server composes the board.
// Maru no longer has to author board DSL mid-turn, and a missing or invalid
// scene_script degrades to this board instead of failing the turn.
//
// Why this exists (Keiki docs, read 2026-12-24): render_cards is the Cards
// capability's static PNG story deck and, while installed, injects its own
// system-prompt guidance (onkeiki.com/docs/cards.md, /docs/capabilities.md),
// so explanation turns must be routed here in prompt/tool text and Cards
// must stay disabled dashboard-side. Tool schemas over ~2,000 tokens are
// deferred behind search_tools/execute_tools, which match on tool name and
// description (onkeiki.com/docs/harnesses.md), so the tool description
// carries the trigger phrases and this input stays small. App-card
// `presentation` delivery needs Dynamic UI plus an eligible dedicated line
// and a Vault install (onkeiki.com/docs/imessage-apps.md,
// /docs/rich-messages.md); until Teya's line type is confirmed, delivery
// stays the PIN-protected web link with its existing fallback rules.
//
// Templates only draw generic scaffolds (timeline, flow, two options,
// checklist, before/after, vesting bar, exposure/cap). Every factual word
// spoken comes from the caller's title/steps/question/next, which stay
// behind the existing PIN-protected walkthrough page; nothing here crosses
// the instant (PIN-free) boundary, which remains dilution-only.

export const EXAMPLE_TOPICS = [
  'timing', 'ownership', 'payments', 'comparison', 'obligations', 'vesting', 'liability',
] as const;
export type ExampleTopic = typeof EXAMPLE_TOPICS[number];

export type ExampleFacts = {
  topic: ExampleTopic;
  title: string;
  steps: { outcome: string; assumption: string }[];
  question: string;
  next: string;
};

// Narration lines are capped at 160 characters by the board player and cue
// endpoint. Keep the outcome, then as much of the caveat as fits, cutting at
// word boundaries. URLs and addresses are never spoken.
function spoken(text: string, limit: number): string {
  const clean = text
    .replace(/https?:\/\/\S+|www\.\S+/gi, 'the link')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, 'the address')
    .replace(/[<>\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit - 1);
  const at = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf(' '));
  return (at > limit / 2 ? cut.slice(0, at + (cut[at] === '.' ? 1 : 0)) : cut).trim() + '…';
}

function stepLine(step: ExampleFacts['steps'][number]): string {
  const outcome = spoken(step.outcome, 104);
  const caveat = spoken(step.assumption, 152 - outcome.length);
  return caveat ? `${outcome} ${caveat}` : outcome;
}

const label = (id: string, x: number, y: number, text: string, color = 'white'): Mark =>
  ({ op: 'label', id, at: [x, y], text: spoken(text, 26), color });
const box = (id: string, x: number, y: number, w: number, h: number, color: string): Mark =>
  ({ op: 'box', id, at: [x, y], size: [w, h], color });
const circle = (id: string, x: number, y: number, r: number, color: string): Mark =>
  ({ op: 'circle', id, at: [x, y], r, color });
const arrow = (id: string, x: number, y: number, toX: number, toY: number, color = 'white'): Mark =>
  ({ op: 'arrow', id, at: [x, y], to: [toX, toY], color });
const line = (id: string, x: number, y: number, toX: number, toY: number, color: string): Mark =>
  ({ op: 'line', id, at: [x, y], to: [toX, toY], color });
const highlight = (id: string, target: string, color = 'gold'): Mark =>
  ({ op: 'highlight', id, target, color });

const STEP_WORDS = ['First', 'Then', 'Finally'];
const COLORS = ['blue', 'mint', 'gold'];

// Each template returns the drawing commands for the intro beat, one beat per
// step, and the closing beat. Geometry is fixed and bounds-checked below.
function scaffold(topic: ExampleTopic, title: string, count: number): Mark[][] {
  const heading = label('heading', 180, 36, title, 'blue');
  const closing = [label('check', 180, 386, 'What to check', 'gold'), highlight('checkHl', 'check')];
  const steps: Mark[][] = [];
  if (topic === 'timing') {
    const xs = count === 1 ? [180] : count === 2 ? [105, 255] : [70, 180, 290];
    for (let i = 0; i < count; i++) {
      steps.push([
        circle(`dot${i}`, xs[i], 205, 17, COLORS[i]),
        label(`when${i}`, xs[i], 248, STEP_WORDS[i], COLORS[i]),
        highlight(`dotHl${i}`, `dot${i}`),
      ]);
    }
    return [[heading, line('timeline', 40, 205, 320, 205, 'white'),
      label('start', 70, 162, 'Start', 'mint'), label('later', 290, 162, 'Later', 'gold')],
      ...steps, [arrow('onward', 180, 292, 180, 340), ...closing]];
  }
  if (topic === 'payments') {
    const ys = count === 1 ? [205] : count === 2 ? [150, 262] : [118, 205, 292];
    for (let i = 0; i < count; i++) {
      steps.push([
        box(`pay${i}`, 180, ys[i], 190, 56, COLORS[i]),
        label(`payLabel${i}`, 180, ys[i], `Payment ${i + 1}`, COLORS[i]),
        ...(i ? [arrow(`flow${i}`, 180, ys[i - 1] + 30, 180, ys[i] - 30)] : []),
        highlight(`payHl${i}`, `pay${i}`),
      ]);
    }
    return [[heading, label('money', 180, 74, 'Money moves in steps', 'mint')], ...steps, closing];
  }
  if (topic === 'comparison') {
    const targets = ['optionA', 'optionB', 'versus'];
    for (let i = 0; i < count; i++) {
      steps.push([
        label(`diff${i}`, 180, 300, i === count - 1 ? 'The difference' : STEP_WORDS[i], COLORS[i]),
        highlight(`diffHl${i}`, targets[Math.min(i, 2)]),
      ]);
    }
    return [[heading,
      box('optionA', 92, 180, 140, 150, 'blue'), label('aLabel', 92, 140, 'Option A', 'blue'),
      box('optionB', 268, 180, 140, 150, 'mint'), label('bLabel', 268, 140, 'Option B', 'mint'),
      label('versus', 180, 205, 'vs', 'gold')],
      ...steps, closing];
  }
  if (topic === 'obligations') {
    const ys = count === 1 ? [205] : count === 2 ? [150, 262] : [118, 205, 292];
    for (let i = 0; i < count; i++) {
      steps.push([
        box(`duty${i}`, 196, ys[i], 220, 56, COLORS[i]),
        label(`dutyLabel${i}`, 196, ys[i], `Must do ${i + 1}`, COLORS[i]),
        { op: 'stroke', id: `tick${i}`, color: 'mint',
          pts: [[52, ys[i]], [66, ys[i] + 14], [92, ys[i] - 16]] },
        highlight(`dutyHl${i}`, `duty${i}`),
      ]);
    }
    return [[heading, label('duties', 180, 74, 'Who must do what', 'mint')], ...steps, closing];
  }
  if (topic === 'vesting') {
    const widths = [90, 170, 250];
    for (let i = 0; i < count; i++) {
      const w = widths[Math.min(i, 2)] * (count === 1 ? 2 : 1);
      steps.push([
        line(`earned${i}`, 55, 250, 55 + Math.min(w, 250), 250, 'mint'),
        label(`earnedLabel${i}`, 180, 292, 'Earned over time', 'mint'),
        highlight(`earnedHl${i}`, `earned${i}`),
      ]);
    }
    return [[heading, line('vestLine', 55, 190, 305, 190, 'white'),
      line('cliff', 120, 158, 120, 222, 'gold'), label('cliffLabel', 120, 132, 'Start', 'gold'),
      label('notYet', 250, 330, 'Not yet earned', 'pink')],
      ...steps, closing];
  }
  if (topic === 'liability') {
    const targets = ['exposure', 'cap', 'whoPays'];
    for (let i = 0; i < count; i++) {
      steps.push([
        label(`risk${i}`, 180, 318, STEP_WORDS[i], COLORS[i]),
        highlight(`riskHl${i}`, targets[Math.min(i, 2)]),
      ]);
    }
    return [[heading,
      box('exposure', 180, 170, 240, 110, 'pink'), label('exposureLabel', 180, 140, 'Exposure', 'pink'),
      line('cap', 60, 225, 300, 225, 'gold'), label('capLabel', 180, 252, 'Limit in the terms?', 'gold'),
      label('whoPays', 180, 96, 'Who pays, how much?', 'blue')],
      ...steps, closing];
  }
  // ownership (non-dilution; unchanged-holder dilution keeps the shares macro)
  const targets = ['beforeBar', 'afterBar', 'afterLabel'];
  for (let i = 0; i < count; i++) {
    steps.push([
      label(`own${i}`, 180, 318, STEP_WORDS[i], COLORS[i]),
      highlight(`ownHl${i}`, targets[Math.min(i, 2)]),
    ]);
  }
  return [[heading,
    label('beforeLabel', 180, 104, 'Before', 'blue'),
    line('beforeBar', 60, 140, 300, 140, 'blue'),
    arrow('change', 180, 168, 180, 208),
    label('afterLabel', 180, 238, 'After', 'mint'),
    line('afterBar', 60, 274, 220, 274, 'mint'),
    line('othersBar', 220, 274, 300, 274, 'gold')],
    ...steps, closing];
}

export function templateBoard(facts: ExampleFacts): Board {
  const drawings = scaffold(facts.topic, facts.title, facts.steps.length);
  const lines = [
    spoken(`Hey, so here's how it works. ${facts.title.replace(/[.?!]+$/, '')}.`, 152),
    ...facts.steps.map(stepLine),
    spoken(`${facts.question} ${facts.next}`, 152),
  ];
  const beats = lines.map((lineText, i) => ({ line: lineText, commands: drawings[i] }));
  // Fixed geometry must never clip; fail loudly in tests, not in production
  // shapes the renderer would silently misplace.
  for (const beat of beats) for (const mark of beat.commands) checkBounds(mark);
  return { beats };
}
