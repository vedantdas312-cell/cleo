import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ExamplePages, exampleBoard, exampleLesson } from '../src/review/example.ts';
import { EXAMPLE_TOPICS, templateBoard, type ExampleTopic } from '../src/review/scene-templates.ts';

const direct = { channel: 'imessage', isDirect: true };

// Golden confused-founder questions: the topic Maru should pick and the
// structured facts it passes instead of board DSL. Simple questions are
// deliberately absent: they stay text (asserted in the routing test below).
const golden: { question: string; topic: ExampleTopic; title: string;
  steps: { outcome: string; assumption: string }[]; next: string }[] = [
  { question: "I don't get dilution, show me an example", topic: 'ownership', title: 'Owning less of a bigger pie',
    steps: [{ outcome: 'New shares are issued to someone else.', assumption: 'You receive none of them.' },
      { outcome: 'Your share count stays the same.', assumption: 'The total it is divided by grows.' }],
    next: 'Check who receives new shares.' },
  { question: 'What happens if I leave after two years?', topic: 'vesting', title: 'Leaving after two years',
    steps: [{ outcome: 'Vesting earns shares gradually over time.', assumption: 'A cliff may delay the start.' },
      { outcome: 'Unvested shares may lapse when you leave.', assumption: 'Leaver terms can change this.' }],
    next: 'Check the vesting schedule and leaver terms.' },
  { question: 'Walk me through net-30 payment terms', topic: 'payments', title: 'Getting paid in thirty days',
    steps: [{ outcome: 'You deliver and send the invoice.', assumption: 'Delivery is accepted.' },
      { outcome: 'The payment clock runs for thirty days.', assumption: 'No dispute pauses it.' }],
    next: 'Check when the clock starts.' },
  { question: 'SAFE or convertible note, what is the difference?', topic: 'comparison', title: 'SAFE versus convertible note',
    steps: [{ outcome: 'A SAFE converts into shares later.', assumption: 'A priced round happens.' },
      { outcome: 'A note is debt until it converts.', assumption: 'Its terms allow conversion.' }],
    next: 'Compare cap, discount and maturity.' },
  { question: 'I don\'t get the indemnity cap', topic: 'liability', title: 'How an indemnity cap works',
    steps: [{ outcome: 'A claim creates exposure for one side.', assumption: 'The claim fits the indemnity.' },
      { outcome: 'The cap limits how much is paid.', assumption: 'No carve-out removes the limit.' }],
    next: 'Check the cap and its carve-outs.' },
  { question: 'What does a notice period actually do?', topic: 'timing', title: 'How a notice period runs',
    steps: [{ outcome: 'Notice is given on day one.', assumption: 'It is given the required way.' },
      { outcome: 'The contract ends after the period.', assumption: 'No earlier termination right applies.' }],
    next: 'Check how notice must be given.' },
  { question: 'Show me who has to do what here', topic: 'obligations', title: 'Who must do what',
    steps: [{ outcome: 'Each side has its own duties.', assumption: 'The wording is mandatory.' },
      { outcome: 'Missing a duty can breach the contract.', assumption: 'No excuse or cure period applies.' }],
    next: 'Check deadlines and cure periods.' },
];

const facts = (topic: ExampleTopic) => ({
  topic, title: 'A short example',
  steps: [{ outcome: 'First this happens.', assumption: 'Assuming the terms say so.' },
    { outcome: 'Then that follows.', assumption: 'Unless a carve-out applies.' }],
  question: 'What do your terms say?', next: 'Check the actual wording.',
});

test('every topic has a server template board from structured facts alone', () => {
  const scaffolds = new Set<string>();
  for (const topic of EXAMPLE_TOPICS) {
    const board = templateBoard(facts(topic));
    assert.equal(board.beats.length, 4, topic); // intro + 2 steps + closing
    for (const beat of board.beats) {
      assert.ok(beat.line.length <= 160, `${topic}: ${beat.line}`);
      assert.ok(beat.commands.length >= 1 && beat.commands.length <= 10, topic);
      for (const mark of beat.commands)
        if (mark.text) assert.ok(mark.text.length <= 26, `${topic}: ${mark.text}`);
    }
    assert.match(board.beats[1].line, /First this happens/);
    assert.match(board.beats[1].line, /Assuming the terms say so/);
    assert.match(board.beats[3].line, /What do your terms say/);
    scaffolds.add(board.beats[0].commands.map(m => m.text ?? m.op).join('|'));
  }
  assert.equal(scaffolds.size, EXAMPLE_TOPICS.length, 'each topic draws a distinct scaffold');
  // 1 and 3 steps stay inside the 3-6 beat board contract.
  for (const count of [1, 3]) {
    const input = facts('timing');
    input.steps = Array.from({ length: count }, (_, i) =>
      ({ outcome: `Step ${i + 1} happens.`, assumption: 'On these terms.' }));
    assert.equal(templateBoard(input).beats.length, count + 2);
  }
});

test('golden confused-founder questions issue PIN-protected template boards', async t => {
  const pages = new ExamplePages('https://example.test');
  const backend = createServer(async (req, res) => {
    if (!await pages.handle(req, res, new URL(req.url!, 'https://example.test'))) res.writeHead(404).end();
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  t.after(() => { backend.close(); });
  const base = 'http://127.0.0.1:' + (backend.address() as { port: number }).port;
  for (const item of golden) {
    const input = { topic: item.topic, title: item.title, steps: item.steps,
      question: item.question, next: item.next };
    assert.equal(exampleLesson(input).topic, item.topic, item.question);
    const issued = pages.issue(input, direct); // no scene_script at all
    assert.ok('unlock_code' in issued, item.question);
    assert.match(issued.web_url, /^https:\/\/pages\.teyalaw\.com\/walk\/[A-Za-z0-9_-]{43}$/);
    const path = new URL(issued.web_url).pathname;
    const locked = await (await fetch(base + path)).text();
    assert.doesNotMatch(locked, /data-board-player/, 'board stays behind the PIN');
    const opened = await fetch(base + path, { method: 'POST',
      headers: { origin: 'https://example.test', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'pin=' + issued.unlock_code });
    const html = await opened.text();
    assert.match(html, /data-board-player/, item.question);
    assert.ok(html.includes(item.steps[0].outcome), item.question);
  }
});

test('missing or invalid scene_script degrades to the template, never fails the turn', () => {
  const pages = new ExamplePages('https://example.test');
  const input = facts('payments');
  for (const scene_script of [undefined, '', 'template', 'payments',
    'say 1 "broken', 'not a board at all', 'say 1 "x"\nbox a at=999,1 size=2,2',
    42, null, 'x'.repeat(6001)]) {
    const issued = pages.issue({ ...input, scene_script }, direct);
    assert.ok('unlock_code' in issued, String(scene_script).slice(0, 30));
    const board = exampleBoard(input, scene_script);
    assert.match(board.beats[1].line, /First this happens/);
  }
  // A valid authored script still wins over the template.
  const authored = 'say 1 "Custom opener."\nbox a at=180,100 size=100,40 color=blue\n'
    + 'say 2 "Custom middle."\nhighlight h target=a\nsay 3 "Custom close."\nclear';
  assert.equal(exampleBoard(input, authored).beats[0].line, 'Custom opener.');
  // Dilution with a broken script keeps the checked shares fallback.
  const dilution = pages.issue({ topic: 'ownership', scene_script: 'garbage',
    dilution: { holding: 20, existing: 100, added: 25 } }, direct);
  assert.ok('access' in dilution && dilution.access === 'instant');
  assert.match(dilution.answer, /20% to 16%/);
});

test('template narration is bounded and never speaks links or addresses', () => {
  const board = templateBoard({ topic: 'obligations', title: 'Long '.repeat(30).trim(),
    steps: [{ outcome: 'See https://example.com/terms or mail founder@example.com. ' + 'word '.repeat(80),
      assumption: 'caveat '.repeat(60) }],
    question: 'q'.repeat(300), next: 'n'.repeat(300) });
  for (const beat of board.beats) {
    assert.ok(beat.line.length <= 160, beat.line);
    assert.doesNotMatch(beat.line, /https?:|@example\.com/);
  }
});

test('routing config makes the example tool the easy default and keeps simple questions text', () => {
  const prompt = readFileSync(new URL('../config/cleo-instructions.md', import.meta.url), 'utf8');
  const config = JSON.parse(readFileSync(new URL('../config/cleo-skill-tools.json', import.meta.url), 'utf8'));
  const tool = config.tools.find((t: any) => t.name === 'show_context_example');
  // Trigger phrases in the description are what search_tools matches on when
  // schemas are deferred (Keiki harnesses docs); keep them up front.
  assert.match(tool.description, /^Show me an example, walk me through it, explain visually, I don't get it/);
  assert.match(tool.description, /omit scene_script and the server draws the topic template board/);
  assert.match(tool.description, /simple factual questions and greetings stay text/);
  assert.match(tool.description, /No render_cards on these turns, including on failure/);
  assert.deepEqual(tool.input_schema.properties.topic.enum, [...EXAMPLE_TOPICS]);
  assert.match(tool.input_schema.properties.scene_script.description, /^Optional; omit it/);
  assert.match(config.legal_harness.instructions, /continuing confusion \("show me", "I don't get it"\) use show_context_example/);
  assert.match(config.legal_harness.instructions, /use show_context_example, omitting scene_script/);
  assert.ok(config.legal_harness.instructions.length <= 8192, 'harness instructions stay within their limit');
  assert.match(prompt, /“Show me”, “give me an example”, “walk me through it” and “I don't get it” mean this tool, not a text explanation or render_cards/);
  assert.match(prompt, /Do not compose scene_script or board drawing commands/);
  assert.doesNotMatch(prompt, /Compose the script yourself|On each qualifying show_context_example, include scene_script/);
  assert.doesNotMatch(prompt, /render_cards image decks may be useful/);
  assert.match(prompt, /A short acknowledgment, greeting, simple factual answer or request for text only does not require a page/);
  assert.match(prompt, /vesting or liability lesson use show_context_example/);
});
