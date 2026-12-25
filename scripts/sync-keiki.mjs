import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { promptOnly, target } from './deploy-maritime.mjs';

export const agentId = '5e748718-9073-464f-96af-8ebfffd13a29';
const origin = 'https://onkeiki.com/api/v1/developer/';
export function revisionConfig(commit, read = (path) => execFileSync('git', ['show', `${commit}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) {
  assert.match(commit ?? '', /^[a-f0-9]{40}$/, 'Use a full checked revision.');
  // Read the deployment target, not the runner checkout: rollbacks need their own instructions.
  const prompt = read('config/cleo-instructions.md').trim();
  const { tools, code_tools: codeTools = [], legal_harness: harness } = JSON.parse(read('config/cleo-skill-tools.json'));
  const server = read('src/server.ts');
  assert.ok(prompt && Array.isArray(tools) && tools.length, 'Missing revision configuration.');
  const names = new Set(), paths = new Set();
  for (const tool of tools) {
    assert.match(tool.name, /^[a-z][a-z0-9_]+$/);
    assert.equal(tool.path, `/tools/${tool.name}`);
    assert.ok(!names.has(tool.name) && !paths.has(tool.path), 'Duplicate tool definition.');
    assert.ok(server.includes(`'${tool.path}'`), 'Tool is absent from the target server.');
    assert.ok(tool.description && tool.input_schema?.type === 'object', 'Invalid tool definition.');
    if(tool.name==='approve_review_action'){
      assert.ok(tool.policy?.approval==='ask' && tool.policy.approvalProof==='verified' &&
        tool.policy.approvalFallback===(server.includes("'/tools/offer_review_link'")?'tool':'refuse') && tool.policy.preflight===true &&
        tool.policy.card?.blocks?.[1]?.fields?.[0]?.value==='$.details','Missing verified review approval policy.');
    }
    names.add(tool.name); paths.add(tool.path);
  }
  // Earlier rollback revisions have only Maritime webhooks. Never load code from
  // the runner checkout or execute the target revision during a release.
  for (const { name, description, input_schema, timeout } of codeTools) {
    assert.ok(['prepare_voice_note', 'show_teya_card'].includes(name) && !names.has(name) &&
      description && input_schema?.type === 'object' && timeout === 30000,
      'Invalid Keiki code tool configuration.');
    const code = read(`config/${name}.mjs`);
    assert.ok(code.includes('export async function __run('), 'Missing Keiki code tool entry point.');
    tools.push({ name, description, input_schema, timeout, code });
    names.add(name);
  }
  if(harness){
    const tool=harness.tool;
    assert.ok(harness.instructions && tool?.name==='manage_legal_work' && tool.path==='/tools/manage_legal_work' &&
      !names.has(tool.name) && tool.input_schema?.type==='object' && server.includes("'"+tool.path+"'"),'Invalid legal workflow.');
  }
  return { prompt, tools, ...(harness?{harness}:{}) };
}
function owned(tool) {
  return typeof tool.webhook_url === 'string' && tool.webhook_url.startsWith(`${target.origin}/tools/`);
}
function inventory(config, live, desired) {
  assert.equal(config.agent_id, agentId, 'Wrong Keiki agent.');
  assert.equal(config.name, 'Teya', 'Wrong Keiki agent name.');
  assert.ok(Array.isArray(live), 'Missing Keiki tool inventory.');
  const names = new Set(), ids = new Set();
  for (const tool of live) {
    assert.equal(tool.dev_agent_id, agentId, 'Wrong tool owner.');
    assert.ok(tool.id && !ids.has(tool.id) && !names.has(tool.name), 'Ambiguous Keiki tool inventory.');
    ids.add(tool.id); names.add(tool.name);
    const definition = desired.tools.find(t => t.name === tool.name);
    if ((tool.name === 'prepare_voice_note' && desired.tools.some(t => t.name === 'render_voice_note')) || definition?.code) {
      assert.ok(tool.execution_type === 'code' && !tool.webhook_url && !tool.authored_source && !tool.policy,
        'Unexpected Keiki code tool configuration; inspect before syncing.');
    } else if (definition) {
      assert.equal(tool.webhook_url, target.origin + definition.path, 'Unexpected tool destination; inspect before syncing.');
      assert.equal(tool.execution_type, 'webhook', 'Unexpected tool execution type.');
    }
  }
}
function matches(tool, definition) {
  return tool?.enabled === true && tool.description === definition.description &&
    isDeepStrictEqual(tool.input_schema, definition.input_schema) &&
    (!definition.policy || isDeepStrictEqual(tool.policy, definition.policy)) &&
    (!definition.code || (tool.code === definition.code && tool.timeout === definition.timeout));
}
// Enable exactly one standalone path. An older release or a disabled backend
// must retain its own original prompt and tool definitions, including on rollback.
export function activeLegalConfig({prompt, tools, harness}) {
  if (harness.exclusive_standalone) {
    prompt = prompt.split('\n').map(line => {
      if (line.startsWith('For a new standalone document only,')) {
        return 'For private standalone documents, call manage_legal_work first, including before a poll. Keep full review drafts in their private Drive matter.';
      }
      if (line.startsWith('Before writing a standalone document,')) {
        return 'For private standalone drafts, manage_legal_work loads the required skills and handles review and delivery. Never write a parallel draft, generate a file in the sandbox or paste a substitute. Keep work and question IDs private.';
      }
      if (line.startsWith('For a standalone edit or new draft,')) {
        return line.replace('For a standalone edit or new draft,', 'For a redline of an existing original,')
          .replace('For a new document use create_legal_draft only after the standalone checks below. ', '');
      }
      if (line.startsWith('In a verified private iMessage turn, save each new document')) {
        return line.replace('save each new document or revision', 'save each redline')
          .replace('standalone Word drafts or redlines', 'redlines')
          .replace('create_legal_draft or redline_contract', 'redline_contract');
      }
      return line;
    }).join('\n');
    assert.ok(!prompt.includes('destination=standalone'), 'Conflicting standalone tool instruction.');
    tools = tools.map(tool => {
      if (tool.name === 'list_review_skills') return {...tool, description:
        'Find skills for review by task, document type or jurisdiction. Standalone drafting is handled by manage_legal_work.'};
      if (tool.name === 'get_review_skill') return {...tool, description:
        'Load one review workflow and its references, provenance and mandatory boundaries. No execution, installation or external access.'};
      if (tool.name !== 'create_legal_draft') return tool;
      const schema = structuredClone(tool.input_schema);
      schema.properties.destination = {type:'string', enum:['matter']};
      for (const field of ['draft_type','draft_skill_receipts','drive_scope']) delete schema.properties[field];
      schema.required = [...new Set([...schema.required, 'matter_id','draft_token','sources'])];
      return {...tool, input_schema:schema, description:
        'Only for a completed private Drive review. Use destination=matter, matter_id, draft_token from this turn’s review_evidence recall and exact source quotes. Publish only to 03 Drafts & Revisions. Respect skip_drive. Resolve revise_draft or refresh_draft internally. No legal clearance. For a standalone document use manage_legal_work.'};
    });
  }
  return {prompt:harness.instructions+'\n\n'+prompt, tools:[...tools,harness.tool]};
}

export async function syncKeiki({ apiKey, commit, backend = commit, eventName, desired = revisionConfig(commit), checkOnly = false, fetchImpl = fetch, report = console.log }) {
  assert.ok(apiKey, 'Set KEIKI_DEPLOY_KEY in GitHub secrets.');
  assert.match(commit ?? '', /^[a-f0-9]{40}$/);
  async function api(path, method = 'GET', body) {
    let response;
    try {
      response = await fetchImpl(origin + path, { method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch { throw new Error('Keiki request could not be confirmed. Inspect before retrying.'); }
    if (!response.ok) throw new Error(`Keiki ${method} failed (HTTP ${response.status}).`);
    try { return await response.json(); } catch { throw new Error('Keiki returned an invalid response.'); }
  }
  const before = await api(`config?agent_id=${agentId}`);
  const live = (await api(`tools?agent_id=${agentId}`)).tools;
  inventory(before, live, desired);
  if (checkOnly) {
    report(`Keiki credential, agent and tool destinations verified for ${commit}; no settings changed.`);
    return;
  }
  // An output from another step is not proof of equivalence. Recheck both the
  // complete Git diff and the live revision immediately before any mutation.
  assert.ok(backend === commit || promptOnly(backend, commit, eventName), 'Unverified backend revision; Keiki settings unchanged.');
  const health = await fetchImpl(`${target.origin}/health`, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  assert.ok(health.ok, 'Backend is not healthy; Keiki settings unchanged.');
  const state = await health.json();
  assert.ok(state.ok === true && state.service === 'cleo-redlines' && state.revision === backend, 'Backend revision mismatch; Keiki settings unchanged.');
  if(state.legalHarness===true){
    assert.ok(desired.harness,'Missing matching legal workflow configuration.');
    desired=activeLegalConfig(desired);
    inventory(before,live,desired);
  }
  const realtime = desired.tools.some(t => t.name === 'render_voice_note');
  if (realtime) assert.equal(state.realtimeVoice, true, 'Realtime voice is not configured. Keiki unchanged.');
  let changed = 0;
  for (const definition of desired.tools) {
    const old = live.find(t => t.name === definition.name);
    if (matches(old, definition)) continue;
    // No blind retries: even a lost response to tool creation can have succeeded.
    await api(old ? `tools/${encodeURIComponent(old.id)}` : 'tools', old ? 'PATCH' : 'POST', {
      agent_id: agentId, name: definition.name, description: definition.description, inputSchema: definition.input_schema,
      ...(definition.policy?{policy:definition.policy}:{}),
      enabled: true,
      ...(definition.code
        ? { executionType: 'code', code: definition.code, timeout: definition.timeout }
        : { executionType: 'webhook', webhookUrl: target.origin + definition.path, timeout: old?.timeout ?? 120000 }),
    });
    changed++;
  }
  // Retire only this service's webhook tools. Keep unrelated integrations untouched.
  const retired = live.filter(t => owned(t) && !desired.tools.some(d => d.name === t.name));
  for (const tool of retired.filter(t => t.enabled)) {
    await api(`tools/${encodeURIComponent(tool.id)}`, 'PATCH', { agent_id: agentId, enabled: false }); changed++;
  }
  const cards = desired.tools.some(t => t.name === 'show_review_card' || (t.name === 'approve_review_action' && t.policy?.approvalProof === 'verified'));
  const voice = realtime || desired.tools.some(t => t.name === 'prepare_voice_note' && t.code);
  const requested = {
    ...(cards ? { dynamicUi: true } : {}),
    ...((cards || voice) ? { media: true, auto: true } : {}),
    ...(voice ? { sandbox: true } : {}),
  };
  const updateFeatures = Object.keys(requested).some(k => before.features?.[k] !== true);
  if (before.system_prompt?.trim() !== desired.prompt.trim() || updateFeatures) {
    await api('config', 'PATCH', { agent_id: agentId, system_prompt: desired.prompt,
      ...(updateFeatures ? { features: requested } : {}) }); changed++;
  }
  // Retire only Teya's former sandbox generator, after switching the prompt.
  if (realtime) {
    const prior = live.find(t => t.name === 'prepare_voice_note');
    if (prior?.enabled) {
      await api(`tools/${encodeURIComponent(prior.id)}`, 'PATCH', { agent_id: agentId, enabled: false });
      retired.push(prior);
      changed++;
    }
  }
  const after = await api(`config?agent_id=${agentId}`), afterTools = (await api(`tools?agent_id=${agentId}`)).tools;
  inventory(after, afterTools, desired);
  assert.equal(after.system_prompt?.trim(), desired.prompt.trim(), 'Keiki instructions did not match after syncing.');
  for (const key of Object.keys(before).filter(k => !['system_prompt', 'updated_at'].includes(k))) {
    if (key === 'features' && updateFeatures) continue;
    assert.ok(isDeepStrictEqual(after[key], before[key]), 'Unexpected Keiki configuration change.');
  }
  if (cards || voice) assert.ok(isDeepStrictEqual(after.features, { ...before.features, ...requested }), 'Keiki did not confirm Dynamic UI or voice settings, or changed unrelated features.');
  assert.equal(afterTools.length, live.length + desired.tools.filter(d => !live.some(t => t.name === d.name)).length, 'Tool inventory changed unexpectedly.');
  for (const definition of desired.tools) {
    const tool = afterTools.find(t => t.name === definition.name);
    if(definition.policy)assert.ok(isDeepStrictEqual(tool?.policy,definition.policy),'Keiki did not confirm the approval policy.');
    assert.ok(matches(tool, definition), 'Keiki tool did not match after syncing.');
  }
  for (const old of live) {
    const updated = afterTools.find(t => t.id === old.id);
    assert.ok(updated, 'An existing tool disappeared.');
    const managed = desired.tools.find(d => d.name === old.name), removed = retired.some(t => t.id === old.id);
    if (removed) assert.equal(updated.enabled, false, 'Retired tool is still enabled.');
    const allowed = ['updated_at', ...(managed?.policy ? ['policy'] : []), ...(managed?.code ? ['code', 'timeout'] : []), ...(managed ? ['description', 'input_schema', 'enabled'] : removed ? ['enabled'] : [])];
    for (const key of Object.keys(old).filter(k => !allowed.includes(k))) assert.ok(isDeepStrictEqual(updated[key], old[key]), 'Unexpected tool configuration change.');
  }
  report(`Verified Keiki instructions and ${desired.tools.length} tools at revision ${commit}; ${changed} settings updated.`);
  return { commit, tools: desired.tools.length, changed };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const backend = process.env.CLEO_BACKEND_COMMIT ?? process.env.CLEO_DEPLOY_COMMIT;
    const result = await syncKeiki({ apiKey: process.env.KEIKI_DEPLOY_KEY, commit: process.env.CLEO_DEPLOY_COMMIT,
      backend, eventName: process.env.GITHUB_EVENT_NAME, checkOnly: process.argv.includes('--check') });
    if (result && process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `Verified Keiki instructions and ${result.tools} tools from \`${result.commit}\` against healthy backend \`${backend}\`.\n`);
  } catch {
    // Provider errors/assertion values can contain keys, prompts or private URLs.
    console.error('Keiki sync could not be verified. Deployment is incomplete; inspect configuration before retrying. No automatic rollback or retry was performed.');
    process.exitCode = 1;
  }
}
