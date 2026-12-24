import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { syncKeiki, revisionConfig, agentId } from '../scripts/sync-keiki.mjs';
import { target } from '../scripts/deploy-maritime.mjs';
const commit = 'a'.repeat(40);
const definition = { name: 'create_legal_draft', path: '/tools/create_legal_draft', description: 'Use saved drafts.', input_schema: { type: 'object', properties: { draft_id: { type: 'string' } } } };
const desired = { prompt: 'Current instructions.', tools: [definition] };
function harness(options = {}) {
  let config = { agent_id: agentId, name: 'Teya', system_prompt: 'Old instructions.', model: 'keep-model', api_key: 'synthetic-secret', features: { memory: true } };
  let tools = [{ id: 'tool-1', dev_agent_id: agentId, name: definition.name, webhook_url: target.origin + definition.path, execution_type: 'webhook', description: 'Old description.', input_schema: { type: 'object' }, enabled: true, timeout: 120000 }];
  if (options.current) { config.system_prompt = desired.prompt; tools[0].description = definition.description; tools[0].input_schema = definition.input_schema; }
  if (options.wrongAgent) config.agent_id = 'other';
  if (options.wrongUrl) tools[0].webhook_url = 'https://other.example/tools/create_legal_draft';
  if (options.missing) tools = [];
  if (options.extra) tools.push({ ...tools[0], id: 'retired', name: 'retired_tool', webhook_url: target.origin + '/tools/retired_tool' },
    { ...tools[0], id: 'unrelated', name: 'calendar', webhook_url: 'https://calendar.example/tool' });
  if (options.duplicate) tools.push({ ...tools[0], id: 'duplicate' });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname, method = init.method ?? 'GET'; calls.push({ path, method });
    if (path === '/health') { assert.equal(init.headers?.Authorization, undefined); return Response.json({ ok: true, service: 'cleo-redlines', legalHarness:options.legalHarness, realtimeVoice: !options.noVoice, revision: options.staleHealth ? 'b'.repeat(40) : commit }); }
    assert.equal(init.headers.Authorization, 'Bearer synthetic-key');
    assert.equal(init.redirect, 'error');
    if (method === 'GET') return Response.json(path.endsWith('/config') ? config : { tools });
    if (options.failPatch) throw Error('secret-bearing transport detail');
    const body = JSON.parse(init.body);
    if (path.endsWith('/config')) {
      config.system_prompt = body.system_prompt;
      if(body.features && !options.ignoreFeatures)config.features={...config.features,...body.features};
      if (options.mutateModel) config.model = 'unexpected';
    } else if (!options.ignoreToolWrite) {
      let tool = tools.find(t => path.endsWith('/' + t.id));
      if (method === 'POST') { tool = { id: 'new-'+tools.length, dev_agent_id: agentId }; tools.push(tool); }
      for (const [key, value] of Object.entries(body)) {
        if (key === 'agent_id') continue;
        tool[({ inputSchema: 'input_schema', webhookUrl: 'webhook_url', executionType: 'execution_type' })[key] ?? key] = value;
      }
    }
    return Response.json({ ok: true });
  };
  return { calls, get prompt(){return config.system_prompt;}, get features(){return config.features;}, get tools() { return tools; }, args: { apiKey: 'synthetic-key', commit, desired, fetchImpl, report: () => {} } };
}
test('sync verifies instructions and schemas without changing model or unrelated settings', async () => {
  const h = harness(); assert.deepEqual(await syncKeiki(h.args), { commit, tools: 1, changed: 2 });
  assert.equal(h.tools[0].input_schema.properties.draft_id.type, 'string');
  const health = h.calls.findIndex(c => c.path === '/health');
  assert.ok(h.calls.findIndex(c => c.method === 'PATCH') > health);
});
test('preflight and an already matching sync do not write', async () => {
  const preflight = harness(); await syncKeiki({ ...preflight.args, checkOnly: true });
  assert.ok(preflight.calls.every(c => c.method === 'GET' && c.path !== '/health'));
  const current = harness({ current: true }); assert.equal((await syncKeiki(current.args)).changed, 0);
  assert.ok(current.calls.every(c => c.method === 'GET'));
});
test('wrong agent, destination, ambiguous inventory and stale backend stop before mutation', async () => {
  for (const options of [{ wrongAgent: true }, { wrongUrl: true }, { duplicate: true }, { staleHealth: true }]) {
    const h = harness(options); await assert.rejects(syncKeiki(h.args)); assert.ok(h.calls.every(c => c.method === 'GET'));
  }
});
test('adds missing tools and disables only retired tools owned by Teya backend', async () => {
  const missing = harness({ missing: true }); await syncKeiki(missing.args); assert.equal(missing.calls.filter(c => c.method === 'POST').length, 1);
  const h = harness({ extra: true }); const unrelated = structuredClone(h.tools.find(t => t.id === 'unrelated'));
  await syncKeiki(h.args); assert.equal(h.tools.find(t => t.id === 'retired').enabled, false);
  assert.deepEqual(h.tools.find(t => t.id === 'unrelated'), unrelated);
});
test('readback catches dropped tool updates and unintended configuration changes', async () => {
  for (const options of [{ ignoreToolWrite: true }, { mutateModel: true }]) await assert.rejects(syncKeiki(harness(options).args));
});
test('uncertain mutations fail without retrying or reporting transport secrets', async () => {
  const h = harness({ failPatch: true }); await assert.rejects(syncKeiki(h.args), error => error.message.includes('Inspect before retrying') && !error.message.includes('secret-bearing'));
  assert.equal(h.calls.filter(c => c.method !== 'GET').length, 1);
});
test('configuration comes from the exact requested revision including rollback', () => {
  const paths = [], read = path => { paths.push(path); return path.endsWith('.md') ? 'Historical instructions.' : path.endsWith('.json') ? JSON.stringify({ tools: [definition] }) : "const paths = ['/tools/create_legal_draft'];"; };
  assert.equal(revisionConfig(commit, read).prompt, 'Historical instructions.');
  assert.equal(paths.length, 3); assert.throws(() => revisionConfig('main', read));
  assert.throws(() => revisionConfig(commit, path => path.endsWith('.ts') ? 'missing endpoint' : read(path)));
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const actual = revisionConfig(head);
  assert.equal(actual.prompt, execFileSync('git', ['show', `${head}:config/cleo-instructions.md`], { encoding: 'utf8' }).trim());
  assert.ok(actual.tools.some(t => t.name === 'create_legal_draft'));
});

test('the private introduction card replaces the old approval tools',async()=>{
  const {readFileSync}=await import('node:fs');
  const current=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  assert.ok(!current.tools.some(t=>['approve_review_action','offer_review_link','prepare_handoff'].includes(t.name)));
  assert.match(current.prompt,/Introduce us.*until the client revokes/);
  assert.doesNotMatch(current.prompt,/Face ID|passkey|24 hours/i);
});

test('Keiki receives ordered voice preferences before delegation and retains safe delivery rules', async () => {
  const { readFileSync } = await import('node:fs');
  const current = revisionConfig(commit, path => readFileSync(path, 'utf8'));
  const h = harness();
  await syncKeiki({ ...h.args, desired: { prompt: current.prompt, tools: [definition] } });
  const [routing, instructions] = h.prompt.split('<!-- shared-policy:start -->');
  const rules = routing.split('\n').filter(line => /^\d+\. /.test(line));
  assert.equal(rules.length, 4);
  assert.match(rules[0], /Choose text.*reply in text.*voice note.*no-audio.*unreadable.*Never render/);
  assert.match(rules[0], /in writing instead of audio.*incompatible reply format.*specific details in writing is compatible/);
  assert.match(rules[0], /audio attachment, audio link or call rather than a native voice note, use text/);
  assert.match(rules[1], /reply by voice and text me the deadline.*one native voice reply.*deadline only in a separate text/);
  assert.match(rules[1], /explicitly asks.*typed message.*privacy, approvals/);
  assert.match(rules[2], /only a current voice note identified by Keiki.*transcript alone.*forwarded recording.*never triggers/);
  assert.match(rules[3], /text for a typed message.*after audio/);
  assert.match(routing, /Pass the chosen format.*worker.*Only for a selected native voice reply.*no voice permission/);
  assert.doesNotMatch(routing, /When asked for audio or a voice note|explicit format request always wins|sends a voice note, delegate immediately/i);
  assert.match(routing, /including groups.*Never use private chats/);
  assert.match(routing, /worker uses render_voice_note and download_url.*returns the saved sandbox path.*Only the front agent calls send_file once.*voice=true in the same chat/);
  assert.match(instructions, /worker must return the saved sandbox path.*never call send_file or reply.*Only the front agent calls send_file once/);
  assert.match(instructions, /proactive voice updates in verified direct chats only/);
  assert.match(current.tools.find(t => t.name === 'render_voice_note').description,
    /Only the front agent calls send_file once with that path and voice=true in this same direct or group iMessage/);
  assert.match(instructions, /never opts the client into future updates or approves an action/);
  assert.match(instructions, /Only for a selected native voice reply.*render_voice_note once/);
  assert.match(instructions, /figures, deadlines, document links.*separate text/);
  assert.doesNotMatch(instructions, /no caption or accompanying text/i);
});

test('voice-only reply policy covers both iMessage reproductions and survives sync', async () => {
  const { readFileSync } = await import('node:fs');
  const current = revisionConfig(commit, path => readFileSync(path, 'utf8'));
  const render = current.tools.find(t => t.name === 'render_voice_note');
  const h = harness();
  await syncKeiki({ ...h.args, desired: { prompt: current.prompt, tools: [definition, render] } });

  const [routing, instructions] = h.prompt.split('<!-- shared-policy:start -->');
  const [format, dispatch] = routing.split('## Interactive explanation dispatch');
  assert.match(format, /before any client-visible reply or delegation/i);
  assert.match(format, /no acknowledgement, progress update, filler, placeholder, caption or written answer/i);
  assert.match(format, /before delegation, during work or after the send/i);
  assert.match(format, /explicitly asks.*typed message/);
  assert.match(format, /A typed follow-up grouped with that identified voice note does not by itself switch the turn to text/);
  assert.match(format, /independent typed turn.*stays text/);
  for (const example of [/whether they can send voice notes/i, /SAFE versus convertible note without asking for audio/i]) {
    const exampleLine = format.split('\n').find(line => example.test(line));
    assert.ok(exampleLine, 'missing a voice-note reproduction in routing policy');
    assert.match(exampleLine, /one native voice bubble, no progress text and no written duplicate/i);
  }
  assert.match(dispatch, /assign voice rendering and download to one worker.*Only that worker may render/i);
  assert.match(dispatch, /a worker's answer text and saved path are internal/i);
  assert.match(dispatch, /only the front agent calls send_file once/i);
  assert.match(instructions, /successful native send completes the conversational answer.*no final text/i);
  assert.match(instructions, /one short text answer only when.*definitively rejected without delivery/i);
  assert.match(instructions, /queued, unknown.*do not retry.*do not send a substitute answer/i);
  assert.match(instructions, /approval cards, unlock codes and document delivery on their existing secure paths/i);
  const syncedRender = h.tools.find(t => t.name === render.name);
  assert.match(syncedRender.description, /No progress or user-visible reply/);
  assert.match(syncedRender.description, /Success is terminal for the conversational answer/);
  assert.deepEqual(syncedRender.input_schema, render.input_schema);
});

test('Realtime requires a ready backend before switching tools and retiring the former generator', async () => {
  const { readFileSync } = await import('node:fs');
  const current = revisionConfig(commit, path => readFileSync(path, 'utf8'));
  const voice = current.tools.find(t => t.name === 'render_voice_note');
  assert.deepEqual(voice.input_schema.required, ['spoken']);
  assert.match(current.prompt, /send_file.*voice=true/);
  assert.doesNotMatch(current.prompt, /prepare_voice_note|Kokoro/);
  const plan = { prompt: current.prompt, tools: [definition, voice] };
  const missing = harness({ noVoice: true });
  await assert.rejects(syncKeiki({ ...missing.args, desired: plan }), /Realtime voice/);
  assert.ok(missing.calls.every(c => c.method === 'GET'));
  const h = harness({ current: true });
  const old = { id: 'old', name: 'prepare_voice_note', dev_agent_id: agentId, execution_type: 'code', enabled: true };
  h.tools.push(old);
  const args = { ...h.args, desired: plan };
  await syncKeiki(args);
  assert.equal(old.enabled, false);
  assert.equal(h.tools.find(t => t.name === voice.name).webhook_url, target.origin + voice.path);
  assert.equal(h.features.sandbox, true);
  assert.equal((await syncKeiki(args)).changed, 0);
});

test('the live card tool is versioned and readback rejects a dropped code update', async () => {
  const { readFileSync } = await import('node:fs');
  const current = revisionConfig(commit, path => readFileSync(path, 'utf8'));
  const scripts = current.tools.filter(t => t.code);
  assert.deepEqual(scripts.map(t => t.name).sort(), ['show_teya_card']);
  const card = scripts.find(t => t.name === 'show_teya_card');
  assert.equal(card.code, readFileSync('config/show_teya_card.mjs', 'utf8'));
  const h = harness({ current: true, ignoreToolWrite: true });
  h.tools.push({ id: 'existing', name: card.name, dev_agent_id: agentId, execution_type: 'code',
    description: card.description, input_schema: card.input_schema, enabled: true, timeout: card.timeout, code: 'stale' });
  await assert.rejects(syncKeiki({ ...h.args, desired: { ...desired, tools: [definition, card] } }), /did not match/);
});

test('checklists give guidance only and sign-in follow-ups use a single same-matter upload URL',async()=>{
  const {readFileSync}=await import('node:fs');
  const {__run}=await import('../config/show_teya_card.mjs');
  const current=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  const invite=current.tools.find(t=>t.name==='review_invitation');
  assert.deepEqual(invite.input_schema.required,['matter_id']);
  assert.match(invite.description,/without email.*only upload when connected=true/);
  assert.match(current.prompt,/no upload button.*Never call open_review again.*same verified matter_id only, without email/);
  for(const delivery of ['web','vault']){
    const guide=await __run({topic:'upload',delivery});
    assert.match(guide.instruction,/No code or uploads/);
    assert.equal(guide.unlock_code,undefined);
    assert.equal(guide.upload,undefined);
  }
});

test('delegated upload follow-ups can recover an existing review without a link or new sign-in',async()=>{
  const {readFileSync}=await import('node:fs');
  const current=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  const tool=name=>current.tools.find(t=>t.name===name);
  assert.ok(!tool('review_status').input_schema.required?.includes('matter_id'));
  for(const name of ['open_review','review_uploads','review_invitation'])
    assert.match(tool(name).description,/review_status without matter_id/);
  for(const name of ['review_uploads','review_invitation','review_answer','review_updates','show_review_card','revoke_handoff'])
    assert.ok(tool(name).input_schema.required.includes('matter_id'));
  assert.equal(tool('review_uploads').input_schema.properties.resume_blocked_reads.type,'boolean');
  assert.match(current.prompt,/resume_blocked_reads=true/);
  assert.match(current.prompt,/Never extract an ID from a link/);
});

test('only an opted-in matching backend enables the legal worker without replacing hosted Maru',async()=>{
  const {readFileSync}=await import("node:fs");
  const {harness:legal,tools}=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  const config={...desired,tools:tools.filter(t=>t.name==='create_legal_draft'),harness:legal};
  const off=harness();
  await syncKeiki({...off.args,desired:config});
  assert.equal(off.prompt,desired.prompt);
  assert.equal(off.tools.length,1);
  const on=harness({legalHarness:true});
  await syncKeiki({...on.args,desired:config});
  assert.ok(on.prompt.startsWith(legal.instructions));
  assert.equal(on.tools[1].name,'manage_legal_work');
  assert.equal(on.tools[1].webhook_url,target.origin+'/tools/manage_legal_work');
  assert.deepEqual(on.features,{memory:true});
  const missing=harness({legalHarness:true});
  await assert.rejects(syncKeiki(missing.args),/Missing matching legal workflow/);
  assert.equal(missing.calls.some(c=>c.method!=='GET'),false);
});

test('live private intake removes contradictory standalone instructions and preserves matter and redline tools',async()=>{
  const {readFileSync}=await import('node:fs');
  const actual=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  const original=structuredClone(actual);
  const on=harness({legalHarness:true});
  await syncKeiki({...on.args,desired:actual});
  assert.deepEqual(actual,original);
  assert.doesNotMatch(on.prompt,/destination=standalone|Before writing a standalone document|For a new document use create_legal_draft/);
  assert.match(on.prompt,/before questions or answers, including privacy-policy poll requests/);
  assert.match(on.prompt,/call manage_legal_work with work_id/);
  assert.match(on.prompt,/No placeholder progress/);
  assert.match(on.prompt,/Use create_legal_draft destination=matter/);
  assert.match(on.prompt,/Call redline_contract with exact source_id/);
  const matter=on.tools.find(t=>t.name==='create_legal_draft');
  assert.deepEqual(matter.input_schema.properties.destination.enum,['matter']);
  for(const field of ['matter_id','draft_token','sources','draft'])assert.ok(matter.input_schema.required.includes(field));
  assert.equal(matter.input_schema.properties.draft_skill_receipts,undefined);
  assert.deepEqual(on.tools.find(t=>t.name==='redline_contract').input_schema,original.tools.find(t=>t.name==='redline_contract').input_schema);
  const off=harness();
  await syncKeiki({...off.args,desired:actual});
  assert.equal(off.prompt,original.prompt);
  assert.deepEqual(off.tools.find(t=>t.name==='create_legal_draft').input_schema.properties.destination.enum,['standalone','matter']);
  const historic=harness({legalHarness:true});
  delete original.harness.exclusive_standalone;
  await syncKeiki({...historic.args,desired:original});
  assert.equal(historic.prompt,original.harness.instructions+'\n\n'+original.prompt);
});

test('synced legal handoff requires verified intake and bounded private recovery',async()=>{
  const {readFileSync}=await import('node:fs');
  const actual=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  const on=harness({legalHarness:true});
  await syncKeiki({...on.args,desired:actual});
  const tool=on.tools.find(t=>t.name==='manage_legal_work');
  assert.ok(tool);
  assert.match(on.prompt,/call manage_legal_work silently before any user-facing acknowledgment/i);
  assert.match(on.prompt,/worker must call immediately.*verbatim tool result privately/i);
  assert.match(on.prompt,/Correct invalid arguments once privately on this turn, preserving IDs\/restrictions/i);
  assert.match(on.prompt,/If still unverified, say recording could not be confirmed/i);
  assert.match(on.prompt,/Do not ask the client to say proceed or offer a draft/i);
  assert.match(on.prompt,/Ask only the specific question returned by the tool/i);
  assert.match(on.prompt,/fast conversational path for greetings, thanks, basic definitions and simple questions/i);
  assert.match(on.prompt,/status_only=true/);
  assert.match(on.prompt,/reply_to/);
  assert.match(tool.description,/Retry a validation error once privately/i);
  const schema=tool.input_schema;
  assert.deepEqual(schema.required,['workflow']);
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.properties.workflow.enum,['legal-v1']);
  for(const field of ['work_id','reply_to','source_id','draft_id'])
    assert.equal(schema.properties[field].pattern,'^[a-f0-9]{64}$');
  assert.equal(schema.properties.new_work.type,'boolean');
  assert.equal(schema.properties.status_only.type,'boolean');
  assert.equal(schema.properties.task,undefined);
});
