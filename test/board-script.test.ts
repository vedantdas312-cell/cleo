import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBoard } from '../src/review/board-script.ts';

test('parses speech beats, quoted values, and persistent references', () => {
  const board = parseBoard(`say 1 "First"\nbox card at=100,100 size=80,40 color=blue\nsay 2 "Next"\nmove card to=140,120\nhighlight card target=card\nsay 3 "Last"\nerase card`);
  assert.equal(board.beats.length, 3);
  assert.deepEqual(board.beats[1].commands[0], { op: 'move', id: 'card', to: [140, 120] });
  assert.deepEqual(board.beats[0].commands[0], { op: 'box', id: 'card', at: [100, 100], size: [80, 40], color: 'blue' });
});

test('repeated ids replace in their original position and aliases work', () => {
  const board = parseBoard(`say 1 "One"\nlabel title at=10,20 text="Hello" color=iris\nsay 2 "Two"\nlabel title at=20,30 text="Updated"\nsay 3 "Three"\nclear`);
  assert.equal(board.beats[0].commands[0].text, 'Hello');
  assert.deepEqual(board.beats[1].commands[0], { op: 'label', id: 'title', at: [20, 30], text: 'Updated' });
});

test('allows normal unicode punctuation but rejects oversized beats and unsafe input', () => {
  assert.equal(parseBoard(`say 1 "It’s ready"\nlabel a at=1,1 text="Hello world"\nsay 2 "That’s fine"\nclear\nsay 3 "Done"\nclear`).beats[0].commands[0].text, 'Hello world');
  assert.throws(() => parseBoard(`say 1 "x"\n${Array.from({ length: 11 }, (_, i) => `circle c${i} at=1,1 r=1`).join('\n')}\nsay 2 "y"\nclear\nsay 3 "z"\nclear`), /10 commands/);
  assert.throws(() => parseBoard('say 1 "x"\nlabel a at=1,1 text="x"\nsay 2 "y"\nclear\nsay 3 "z"\nclear\n' + 'x'.repeat(6000)), /unsafe script/);
});

for (const [name, script] of [
  ['unsafe markup', 'say 1 "x<script>"\nbox a at=1,1 size=2,2\nsay 2 "y"\nmove a to=2,2\nsay 3 "z"\nclear'],
  ['bad reference', 'say 1 "x"\nhighlight x target=missing\nsay 2 "y"\nclear\nsay 3 "z"\nclear'],
  ['overflow', 'say 1 "x"\nbox a at=999,1 size=2,2\nsay 2 "y"\nclear\nsay 3 "z"\nclear'],
]) test(`rejects ${name}`, () => assert.throws(() => parseBoard(script), /Invalid board script/));
