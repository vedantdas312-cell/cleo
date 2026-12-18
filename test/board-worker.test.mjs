import test from 'node:test';
import assert from 'node:assert/strict';
import {serve} from '../pages/worker.mjs';
import {checkBoardWorker} from '../scripts/check-board-worker.mjs';
import {checkedTarget,deploymentOutputs} from '../scripts/ci-deploy-target.mjs';
import {readFileSync} from 'node:fs';

test('manual redeploy of board main is gated, pre-board rollback remains available',()=>{
  const main='a'.repeat(40), old='f801d9f501d757aa3058a368a65068fe2bae85c2';
  for(const [eventName,target] of [['workflow_dispatch',main],['workflow_dispatch',old],['workflow_run',main]]){
    const commit=checkedTarget({repository:'vedantdas312-cell/cleo',main,checkout:main,eventName,
      rollbackCommit:target,runCommit:main,isAncestor:()=>true,
      runs:sha=>[{head_sha:sha,head_branch:'main',event:'push',conclusion:'success'}]});
    const outputs=deploymentOutputs(commit,(...args)=>{
      assert.deepEqual(args,['ls-tree','--name-only',target,'--','src/review/board-player.js']);
      return target===old?'':'src/review/board-player.js';
    });
    assert.ok(outputs.includes('board='+String(target!==old)+'\n'));
  }
  assert.throws(()=>deploymentOutputs(main,()=>{throw Error('tree unavailable');}),/tree unavailable/);
  const workflow=readFileSync(new URL('../.github/workflows/deploy.yml',import.meta.url),'utf8');
  assert.ok(workflow.includes("if: steps.target.outputs.deploy == 'true' && steps.target.outputs.board == 'true'\n        run: node scripts/check-board-worker.mjs"));
});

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
