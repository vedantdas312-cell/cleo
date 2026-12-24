import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import { DraftSkillGate, type DraftSkillCaller } from '../src/draft-skill-gate.ts';
import { LegalSkillLibrary } from '../src/legal-skills.ts';
import type { Review } from '../src/review/index.ts';
import { createApp } from '../src/server.ts';
import type { Store } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';

const signingSecret = 's'.repeat(48);
const config = {
  publicUrl: 'https://test.invalid', webhookKey: 'w'.repeat(32), downloadSecret: 'd'.repeat(32),
  attachmentOrigins: ['https://uploads.invalid'], keikiIdentity: { agentId: 'teya', line: 'teya-line' },
};
const phone = '+64210000001';
const ids = ['cleo-document-drafting', 'anthropic-commercial-nda-review'];
const draft = { title: 'New Zealand One-Way Non-Disclosure Agreement',
  blocks: [{ kind: 'paragraph', text: 'The recipient may use confidential information only to evaluate the proposed AI workflow.' }] };
const standalone = { destination: 'standalone', draft_type: 'nda', draft };

async function setup(t: TestContext, library?: LegalSkillLibrary, review?: Review, harness?:import('../src/harness/service.ts').LegalHarness) {
  type Stored = Parameters<Store['saveDraft']>[0];
  const saved = new Map<string, Stored>();
  const workflow = new Workflow({
    saveSender: async () => {},
    getDraft: async (id: string, owner: string) => saved.get(owner + id),
    saveDraft: async (item: Stored) => { saved.set(item.owner + item.id, item); },
  } as unknown as Store, config);
  const server = createApp(workflow, library, review, signingSecret,undefined,undefined,undefined,harness);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let stamp = Date.now();
  const post = async (tool: string, input: object, {
    from = phone, message = 'private-test-turn', auth = 'signed', direct = true,
  } = {}) => {
    const body = JSON.stringify({ input, context: {
      agentId: config.keikiIdentity.agentId, phone: from,
      channel: { channel: 'sms', isDirect: direct, gateway: config.keikiIdentity.line, userId: from,
        messageId: message, inboundText: 'Private AI project text' },
    } });
    const timestamp = String(stamp++);
    const response = await fetch('http://127.0.0.1:' + (server.address() as { port: number }).port + '/tools/' + tool, {
      method: 'POST', body, headers: { 'content-type': 'application/json', ...(auth === 'signed'
        ? { 'x-keiki-timestamp': timestamp, 'x-keiki-signature': 'sha256=' + createHmac('sha256', signingSecret).update(timestamp + '.' + body).digest('hex') }
        : { 'x-orchid-api-key': config.webhookKey }) },
    });
    return { code: response.status, ...await response.json() };
  };
  return { post, saved };
}

test('signed Keiki worker must retrieve actual drafting style and NDA topic before saving any standalone draft', async t => {
  const logger = t.mock.method(console, 'info', (..._args: unknown[]) => {});
  const { post, saved } = await setup(t);
  const route = await post('list_review_skills', { draft_type: 'nda' });
  assert.equal(route.status, 'draft_skill_route');
  assert.deepEqual(route.required_skill_ids, ids);
  assert.equal(route.draft_skill_receipt, undefined);
  const blocked = await post('create_legal_draft', standalone);
  assert.equal(blocked.status, 'draft_skills_required');
  assert.deepEqual(blocked.required_skill_ids, ids);
  assert.match(blocked.instruction, /get_review_skill/);
  assert.equal(blocked.download_url, undefined);
  assert.equal(saved.size, 0);
  assert.equal((await post('create_legal_draft', { ...standalone, destination: undefined })).status, 'refresh_draft');

  const receipts: string[] = [];
  for (const skill_id of ids) {
    const result = await post('get_review_skill', { skill_id });
    assert.equal(result.id, skill_id);
    assert.ok(result.references[0].content.length > 100);
    assert.match(result.draft_skill_receipt, /^v1\./);
    receipts.push(result.draft_skill_receipt);
  }
  assert.equal((await post('get_review_skill', { skill_id: ids[1] }, { direct: false })).code, 401);
  for (const draft_skill_receipts of [ids, [receipts[0]], [receipts[1], receipts[1]], [receipts[0], receipts[1].slice(0, -1) + (receipts[1].endsWith('0') ? '1' : '0')]]) {
    assert.equal((await post('create_legal_draft', { ...standalone, draft_skill_receipts })).status, 'draft_skills_required');
  }
  const input = { ...standalone, draft_skill_receipts: receipts };
  for (const context of [{ from: '+64210000002' }, { message: 'another-turn' }, { auth: 'webhook' }]) {
    assert.equal((await post('create_legal_draft', input, context)).status, 'draft_skills_required');
  }
  assert.equal((await post('create_legal_draft', { ...input, draft_type: 'msa' })).status, 'draft_type_unresolved');
  assert.equal((await post('create_legal_draft', {
    ...input, draft_type: 'msa', draft: { ...draft, title: 'Master Services Agreement' },
  })).status, 'draft_skills_required');
  assert.equal((await post('create_legal_draft', { ...input, draft_type: 'other' })).status, 'draft_type_unsupported');
  assert.equal((await post('create_legal_draft', { ...input, matter_id: 'cannot-use-here' })).status, 'refresh_draft');
  assert.equal((await post('create_legal_draft', { ...input, draft: { ...draft, blocks: [{ kind: 'paragraph', text: '[Insert governing law]' }] } })).status, 'revise_draft');
  assert.equal(saved.size, 0);

  const generated = await post('create_legal_draft', { ...input, skip_drive: true });
  assert.equal(generated.status, 'generated_draft');
  assert.match(generated.download_url, /\/drafts\//);
  assert.equal(generated.checks.legal_accuracy, 'not_verified');
  assert.notEqual(generated.drive_save?.status, 'saved');
  assert.equal(saved.size, 1);
  const entries = logger.mock.calls.map(call => JSON.parse(String(call.arguments[0])));
  assert.ok(entries.some(event => event.outcome === 'retrieved' && event.skill_id === ids[1]));
  assert.ok(entries.some(event => event.outcome === 'blocked'));
  assert.ok(entries.some(event => event.outcome === 'verified'));
  const logged = JSON.stringify(entries);
  for (const privateValue of [phone, 'private-test-turn', 'Private AI project text', draft.title, ...receipts]) {
    assert.ok(!logged.includes(privateValue));
  }
});

test('missing catalog is actionable and does not issue evidence; matter still goes to its protected handler', async t => {
  const matterCalls: unknown[][] = [];
  const review = {
    handle: async () => false,
    tool: async (...args: unknown[]) => { matterCalls.push(args); return { status: 'matter_handler_called' }; },
  } as unknown as Review;
  const { post, saved } = await setup(t, new LegalSkillLibrary(new URL('./not-a-skill-library/', import.meta.url).pathname), review);
  const missing = await post('get_review_skill', { skill_id: ids[1] }, { auth: 'webhook' });
  assert.equal(missing.status, 'draft_skill_unavailable');
  assert.match(missing.instruction, /Retry get_review_skill/);
  assert.equal(missing.draft_skill_receipt, undefined);
  assert.equal((await post('create_legal_draft', standalone, { auth: 'webhook' })).status, 'draft_skills_required');
  const matter = { destination: 'matter', matter_id: 'matter-1', draft_token: 'review-token', sources: [{ page_id: 'page-1', quote: 'Quoted matter source' }], draft };
  assert.equal((await post('create_legal_draft', matter)).status, 'matter_handler_called');
  assert.equal(matterCalls.length, 1);
  assert.deepEqual(matterCalls[0].slice(1, 3), ['review_draft', matter]);
  assert.equal(saved.size, 0);
});

test('all supported routes return complete references and receipts', async t => {
  const {post}=await setup(t);
  for (const draft_type of ["nda","msa","dpa","privacy_policy","employment_offer","employment_policy","ai_governance_policy","convertible_note","seed_equity"]) {
    const route=await post('list_review_skills',{draft_type});
    assert.ok(route.required_skill_ids.length>=2,draft_type);
    for (const skill_id of route.required_skill_ids) {
      const result=await post('get_review_skill',{skill_id});
      assert.ok(result.draft_skill_receipt,skill_id);
      assert.ok(result.references.length && result.references.every((r:{content:string})=>r.content.trim()));
    }
  }
});

test('expired receipts fail closed even for the same caller and turn', async () => {
  let now = 1_800_000_000_000;
  const gate = new DraftSkillGate(config.downloadSecret, () => now);
  const caller: DraftSkillCaller = { owner: 'owner', agent: 'teya', line: 'line', auth: 'signed', messageId: 'turn' };
  const receipts = await Promise.all(ids.map(async id => {
    const loaded = await gate.retrieve(id, caller, async () => ({ id, references: [{ content: 'verified fixture' }] }));
    assert.ok('draft_skill_receipt' in loaded);
    return loaded.draft_skill_receipt;
  }));
  assert.equal(gate.check('nda', draft.title, receipts, caller), null);
  for (const title of ['Accordo di riservatezza','Confidential Information Exchange Agreement','NDA for MSA']) {
    assert.equal(gate.check('nda',title,receipts,caller),null);
  }
  const id=ids[0];
  const incomplete=await gate.retrieve(id,caller,async()=>({id,references:[{content:'first'},{content:'  '}]}));
  assert.ok(!('draft_skill_receipt' in incomplete));
  for (const messageId of [null,'','  ']) {
    const missing={...caller,messageId};
    const result=await gate.retrieve(id,missing,async()=>({id,references:[{content:'first'}]}));
    assert.ok(!('draft_skill_receipt' in result));
    assert.equal(gate.check('nda',draft.title,receipts,missing)?.status,'draft_turn_required');
  }
  now += 10 * 60_000;
  assert.equal(gate.check('nda', draft.title, receipts, caller)?.status, 'draft_skills_required');
});

test('the legal worker requires a private authenticated marked turn and prevents standalone bypass', async t=>{
  const received:DraftSkillCaller[]=[];
  const harness={submit:async(caller:DraftSkillCaller,_input:unknown,text:string)=>{
    received.push(caller);
    assert.equal(text,'Private AI project text');
    return {status:'queued'};
  }} as unknown as import('../src/harness/service.ts').LegalHarness;
  const {post,saved}=await setup(t,undefined,undefined,harness);
  const marker={workflow:'legal-v1'};
  assert.equal((await post('manage_legal_work',marker)).status,'queued');
  assert.equal(received[0].messageId,'private-test-turn');
  assert.equal(received[0].auth,'signed');
  assert.equal((await post('manage_legal_work',{})).code,401);
  assert.equal((await post('list_review_skills',marker)).code,401);
  assert.notEqual((await post('manage_legal_work',marker,{direct:false})).status,'queued');
  assert.equal((await post('manage_legal_work',marker,{message:''})).code,401);
  assert.equal(received.length,1);
  const blocked=await post('create_legal_draft',standalone);
  assert.match(JSON.stringify(blocked),/manage_legal_work/);
  assert.equal(saved.size,0);
  const original=await setup(t);
  assert.equal((await original.post('manage_legal_work',marker)).code,404);
});

test('private handoff diagnoses a rejection without logging message text, IDs or arbitrary errors',async t=>{
  const {harnessUnverifiedReasons}=await import('../src/harness/reasons.ts');
  const {mkdtemp,readFile,readdir,rm,stat}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const original=process.env.TMPDIR;
  const dir=await mkdtemp(join(tmpdir(),'teya-route-test-'));
  t.after(async()=>{
    if(original===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=original;
    await rm(dir,{recursive:true,force:true});
  });
  process.env.TMPDIR=dir;
  const valid=Array.from(harnessUnverifiedReasons)[0];
  const harness={submit:async(_caller:unknown,_input:unknown,text:string,report:(value:string)=>void)=>{
    report(valid);
    return {status:'unverified',instruction:'Please restate the request.'};
  }};
  const {post}=await setup(t,undefined,undefined,harness as unknown as import('../src/harness/service.ts').LegalHarness);
  const marker={workflow:'legal-v1',new_work:true};
  const response=await post('manage_legal_work',marker);
  assert.deepEqual(response,{code:200,status:'unverified',instruction:'Please restate the request.'});
  const entries=(await readdir(dir)).filter(n=>n.startsWith('teya-routing-'));
  assert.equal(entries.length,1);
  const path=join(dir,entries[0],'recent.json');
  assert.equal((await stat(path)).mode&0o777,0o600);
  const stages=JSON.parse(await readFile(path,'utf8'));
  assert.equal(stages.at(-1).reason,valid);
  assert.equal(stages.at(-2).stage,'submitted');
  assert.equal(typeof stages.at(-1).attempt,'number');
  assert.equal(stages.at(-2).attempt,stages.at(-1).attempt);
  harness.submit=async(_caller,_input,text,report)=>{
    report(text);
    return {status:'unverified',instruction:'Please restate the request.'};
  };
  await post('manage_legal_work',marker);
  const raw=await readFile(path,'utf8');
  assert.doesNotMatch(raw,/Private AI project text|private-test-turn|64210000001|Please restate/);
  assert.equal(JSON.parse(raw).at(-1).reason,undefined);
});

test('signed iMessage provider reference records the corresponding history row and stops after a correction',async t=>{
  const {LegalHarness}=await import('../src/harness/service.ts');
  const {History}=await import('../src/handoff/history.ts');
  const history=new History('synthetic',config.keikiIdentity.line,async()=>phone);
  const now=Date.now();
  const current={id:'1234567',text:'Private AI project text',direction:'inbound' as const,createdAt:new Date(now-3000).toISOString()};
  const rows=[current];
  history.messages=async()=>[...rows];
  const recorded:string[]=[];
  const ledger={
    workForOwner:async()=>[],
    read:async()=>({revision:0,state:{},stateVersion:0}),
    jobOutcome:async()=>({status:'queued',taskContinuityFailed:false}),
    update:async(_owner:string,_work:string,id:string)=>{recorded.push(id);return 'duplicate';},
  };
  const harness=new LegalHarness({history,ledger} as unknown as ConstructorParameters<typeof LegalHarness>[0]);
  const {post}=await setup(t,undefined,undefined,harness);
  const marker={workflow:'legal-v1',new_work:true};
  const turn={message:'A1F682D1-5573-4AFE-9001-31DFFD20EADC'};
  assert.equal((await post('manage_legal_work',marker,turn)).status,'recorded');
  rows.push({...current,id:'1234568',text:'Pause the draft.',createdAt:new Date(now).toISOString()});
  assert.equal((await post('manage_legal_work',marker,turn)).status,'unverified');
  assert.deepEqual(recorded,[current.id]);
});
