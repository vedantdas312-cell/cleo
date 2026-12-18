import test from 'node:test';
import assert from 'node:assert/strict';
import {serve} from '../pages/worker.mjs';
import {checkBoardWorker} from '../scripts/check-board-worker.mjs';

test('release probe requires both Worker routes, without backend or audio',async()=>{
  const seen=[];
  await checkBoardWorker((url,init)=>{
    assert.equal(init.method,'HEAD');
    seen.push(new URL(url).pathname.split('/')[1]);
    return serve(new Request(url,init),{},()=>assert.fail('unexpected backend call'));
  });
  assert.deepEqual(seen,['examples','walk']);
  await assert.rejects(checkBoardWorker(async()=>new Response(null,{status:405})),/Worker first/);
});
