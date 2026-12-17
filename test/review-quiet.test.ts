import test from 'node:test';
import assert from 'node:assert/strict';
import {quietHours,resumeAt} from '../src/review/quiet.ts';
import {Runner} from '../src/review/runner.ts';
import {setup} from './handoff-fixture.ts';

test('local quiet hours include overnight and daylight-saving transitions',()=>{
  const quiet=quietHours({zone:'America/New_York',from:21,until:8});
  assert.equal(resumeAt(quiet,new Date('2026-03-08T04:00Z'))?.toISOString(),'2026-03-08T12:00:00.000Z');
  assert.equal(resumeAt(quiet,new Date('2026-11-01T04:00Z'))?.toISOString(),'2026-11-01T13:00:00.000Z');
  assert.equal(resumeAt(quiet,new Date('2026-11-01T13:00Z')),undefined);
  assert.throws(()=>quietHours({zone:'missing',from:21,until:8}));
  assert.throws(()=>quietHours({zone:'UTC',from:8,until:8}));
});
test('deferred notifications survive a restart and do not consume a voice attempt',{skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const f=await setup();t.after(f.close);
  const {db,pool,owner,m}=f;
  const hour=new Date().getUTCHours();
  await db.setUpdates(owner,m.id,true,true,false,{zone:'UTC',from:hour,until:(hour+2)%24});
  await db.tx(q=>db.enqueue(q,m,'notice','reviewed'));
  let count=0;
  const run=async()=>{
    const runner=new Runner(db,{notify:async()=>{count++;return 'queued';},voiceAvailable:true,
      extract:async function*(){},review:async()=>[],analyze:async()=>[],verify:async({finding})=>finding});
    const {rows:[j]}=await pool.query("UPDATE cr_jobs SET lease=gen_random_uuid(),due=now() WHERE kind='notice' AND ref='reviewed' RETURNING id,lease");
    await runner.run(j.id,j.lease);
  };
  await run();
  assert.equal(count,0);
  assert.equal((await pool.query('SELECT FROM cr_contact_slots')).rowCount,0);
  assert.equal((await pool.query("SELECT FROM cr_jobs WHERE kind='notice' AND due>now() AND state='pending' AND attempts=0")).rowCount,1);
  await db.setUpdates(owner,m.id,true,true,false,null);
  await run();assert.equal(count,1);
});
