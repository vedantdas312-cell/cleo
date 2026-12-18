import test from 'node:test';
import assert from 'node:assert/strict';
import {createBoard} from '../src/review/board-draw.js';
import {parseBoard} from '../src/review/board-script.ts';

test('seeking rebuilds moves, replacements, erasures and clears without mutating earlier frames',t=>{
  class Node {
    children=[]; attrs={};
    appendChild(node){this.append(node);}
    setAttribute(k,v){this.attrs[k]=v;}
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(){this.children=[];}
    get firstChild(){return this.children[0];}
    removeChild(node){this.children.splice(this.children.indexOf(node),1);}
  }
  globalThis.document={createElementNS:()=>new Node()};
  t.after(()=>{delete globalThis.document;});
  const svg=new Node();
  const board=createBoard(svg,parseBoard(`say 1 "Before"
circle item at=40,40 r=15
say 2 "Move"
move item to=130,120
say 3 "Replace"
box item at=160,160 size=60,60
say 4 "Remove"
erase item
say 5 "Start again"
circle fresh at=40,40 r=15
clear`));
  const frame=i=>{board.seek(i,Infinity);return svg.firstChild?.firstChild.attrs;};
  assert.equal(frame(0).cx,'40');
  assert.equal(frame(1).cx,'130');
  assert.equal(frame(2).x,'130');
  assert.equal(frame(3),undefined);
  assert.equal(frame(4),undefined);
  assert.equal(frame(1).cx,'130');
  board.reset();
  assert.equal(svg.firstChild,undefined);
  assert.equal(frame(0).cx,'40');
});
