import test from 'node:test';
import assert from 'node:assert/strict';
import {setup} from './handoff-fixture.ts';
import {Dispatch} from '../src/review/dispatch.ts';
import {Runner} from '../src/review/runner.ts';
import {budgetPolicy} from '../src/review/budget.ts';

const costs={compute:1,extraction:5,model:10,memory:2,storage:3,messaging:2,matter:11,monthly:11};
test('missing or unsafe limits are rejected when budget control is configured',()=>{
  assert.equal(budgetPolicy(),undefined);
  for(const input of [{},{...costs,model:-1},{...costs,monthly:0},{...costs,compute:0},{...costs,model:0.1}])
    assert.throws(()=>budgetPolicy(JSON.stringify(input)));
});
test('replicas reserve before scheduling and preserve paused work until more budget is available',
  {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
    const f=await setup();t.after(f.close);
    const {db,pool,m,owner,review}=f;
    const calls:string[]=[];
    const create=(limit:number)=>new Dispatch(pool,new Runner(db,{} as Runner['services']),{
      TRIGGER_SECRET_KEY:'test',CLEO_TASK_SECRET:'x'.repeat(32),
      CLEO_REVIEW_BUDGET_MICROS:JSON.stringify({...costs,matter:limit,monthly:limit})
    },async(_,req)=>{calls.push(JSON.parse(String(req?.body)).payload.id);return Response.json({id:'job'});});
    await db.tx(async q=>{for(const ref of ['one','two'])await db.enqueue(q,m,'analyze',ref);});
    await Promise.all([create(11).tick(),create(11).tick()]);
    assert.equal(calls.length,1);
    assert.ok((await review.status(owner,m.id)).budget_paused);
    const {rows:[r]}=await pool.query('SELECT breakdown,amount FROM cr_reservations');
    assert.equal(r.breakdown.model,10);assert.equal(r.breakdown.compute,1);assert.equal(Number(r.amount),11);
    await pool.query("UPDATE cr_jobs SET due=now() WHERE state='budget'");
    const noPolicy=create(22);noPolicy.policy=undefined;
    await noPolicy.tick();assert.equal(calls.length,1);
    await create(22).tick();assert.equal(new Set(calls).size,2);
    assert.equal((await review.status(owner,m.id)).budget_paused,false);
    await pool.query("UPDATE cr_jobs SET until_at=now()-interval '1 minute' WHERE state='pending'");
    await create(22).tick();assert.equal(calls.length,2);
    assert.equal((await pool.query('SELECT * FROM cr_reservations')).rowCount,2);
  });
