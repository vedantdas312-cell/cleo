import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBoard } from '../src/review/board-script.ts';
import {ownershipBoard} from '../src/review/board-director.ts';
import {ownership} from '../src/review/ownership.ts';

test('parses speech beats, quoted values, and persistent references', () => {
  const board = parseBoard(`say 1 "First"\nbox card at=100,100 size=80,40 color=blue\nsay 2 "Next"\nmove card to=140,120\nhighlight card target=card\nsay 3 "Last"\nerase card`);
  assert.equal(board.beats.length, 3);
  assert.deepEqual(board.beats[1].commands[0], { op: 'move', id: 'card', to: [140, 120] });
  assert.deepEqual(board.beats[0].commands[0], { op: 'box', id: 'card', at: [100, 100], size: [80, 40], color: 'blue' });
});

test('repeated ids replace in their original position and aliases work', () => {
  const board = parseBoard(`say 1 "One"\nlabel title at=70,20 text="Hello" color=iris\nsay 2 "Two"\nlabel title at=80,30 text="Updated"\nsay 3 "Three"\nclear`);
  assert.equal(board.beats[0].commands[0].text, 'Hello');
  assert.deepEqual(board.beats[1].commands[0], { op: 'label', id: 'title', at: [80, 30], text: 'Updated' });
});

test('allows normal unicode punctuation but rejects oversized beats and unsafe input', () => {
  assert.equal(parseBoard(`say 1 "It’s ready"\nlabel a at=130,40 text="Hello world"\nsay 2 "That’s fine"\nclear\nsay 3 "Done"\nclear`).beats[0].commands[0].text, 'Hello world');
  assert.throws(() => parseBoard(`say 1 "x"\n${Array.from({ length: 11 }, (_, i) => `circle c${i} at=1,1 r=1`).join('\n')}\nsay 2 "y"\nclear\nsay 3 "z"\nclear`), /10 commands/);
  assert.throws(() => parseBoard('say 1 "x"\nlabel a at=1,1 text="x"\nsay 2 "y"\nclear\nsay 3 "z"\nclear\n' + 'x'.repeat(6000)), /unsafe script/);
});

for (const [name, script] of [
  ['unsafe markup', 'say 1 "x<script>"\nbox a at=1,1 size=2,2\nsay 2 "y"\nmove a to=2,2\nsay 3 "z"\nclear'],
  ['bad reference', 'say 1 "x"\nhighlight x target=missing\nsay 2 "y"\nclear\nsay 3 "z"\nclear'],
  ['overflow', 'say 1 "x"\nbox a at=999,1 size=2,2\nsay 2 "y"\nclear\nsay 3 "z"\nclear'],
]) test(`rejects ${name}`, () => assert.throws(() => parseBoard(script), /Invalid board script/));

test('rejects clipped shapes, moves and invalid argument aliases',()=>{
  for (const command of ['box a at=360,420 size=360,360','circle a at=12,23 r=24',
    'label a at=2,20 text="Example"', 'move item to=2,2', 'move item to=100,100 extra=x',
    'box a at=100,100 size=20,20 unexpected=ignored','circle a at=120,120 r=20 radius=30',
    'circle a position=120,120 center=120,120 r=20']) {
    assert.throws(()=>parseBoard('say 1 "Start"\nbox item at=120,120 size=40,40\nsay 2 "Next"\n'+command+'\nsay 3 "Done"\nclear'),/Invalid board/);
  }
});
test('extreme positive segments use exact counts, not invisible bands',()=>{
  for (const holding of [1,999999999]) {
    const data=ownership({holding,existing:1000000000,added:1});
    const marks=ownershipBoard(data,'shares').beats.flatMap(b=>b.commands);
    assert.ok(!marks.some(m=>m.band));
    for (const text of ['Counts only · not to scale',holding+' yours','+1 new',data.before,data.after])
      assert.ok(marks.some(m=>m.text===text),text);
  }
});
