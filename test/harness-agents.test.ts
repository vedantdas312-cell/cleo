import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionCreateParamsStreaming } from 'openai/resources/beta/agents/sessions';
import { createAgentsRunner } from '../src/harness/agents.ts';

const apiKey = 'synthetic-hosted-agents-test-key';
const endpoint = '/v1/agents/sessions';
const input = {system: 'Synthetic worker instructions.', prompt: '{"task":"Synthetic request"}'};
const jobError = /Hosted Agents did not complete the job/u;
const turnId = 'turn_test';
const sessionId = 'sess_test';

function session(id = sessionId, status = 'idle') {
  return {id, status, required_actions: []};
}

function turn(id = sessionId, status = 'completed', subagentId: string | null = null) {
  return {id: subagentId ? 'turn_child' : turnId, session_id: id, status, subagent_id: subagentId, error: null};
}

function item(text: string, fields: Record<string, unknown> = {}) {
  return {type: 'message', role: 'assistant', id: 'item_final', turn_id: turnId,
    status: 'completed', phase: 'final_answer', content: [{type: 'output_text', text}], ...fields};
}

function start(id = sessionId) {
  return [
    {type: 'agent.session.created', session: session(id, 'in_progress')},
    {type: 'agent.session.turn.created', turn: turn(id, 'in_progress'), turn_id: turnId},
  ];
}

function itemDone(message: object, outputIndex = 0) {
  return {type: 'agent.session.turn.item.done', item: message, output_index: outputIndex};
}

function finish(id = sessionId) {
  return [
    {type: 'agent.session.turn.completed', turn: turn(id), turn_id: turnId},
    {type: 'agent.session.idle', session: session(id)},
  ];
}

const sse = (events: object[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
const stream = (...events: object[]) => new Response(sse(events), {headers: {'Content-Type': 'text/event-stream'}});
const deleted = () => Response.json({deleted: true, id: sessionId, object: 'agent.session.deleted'});

type TransportRequest = {method: string; url: URL; headers: Headers; redirect: RequestRedirect;
  signal: AbortSignal; body: unknown};

function mockTransport(handle: (request: TransportRequest) => Response | Promise<Response>) {
  const requests: TransportRequest[] = [];
  const testFetch: typeof fetch = async (target, options) => {
    const request = new Request(target, options);
    const recorded = {
      method: request.method, url: new URL(request.url), headers: request.headers,
      redirect: request.redirect, signal: request.signal,
      body: request.body ? await request.json() as unknown : undefined,
    };
    requests.push(recorded);
    return handle(recorded);
  };
  return {requests, testFetch};
}

test('Hosted Agents fixes the API destination and passes the full skill as user reference data', async t => {
  const legacyBase = process.env.OPENAI_BASE_URL;
  const legacyHeaders = process.env.OPENAI_CUSTOM_HEADERS;
  process.env.OPENAI_BASE_URL = 'https://unused.invalid/v1';
  process.env.OPENAI_CUSTOM_HEADERS = 'Authorization: unrelated\nOpenAI-Project: unrelated';
  t.after(() => {
    if (legacyBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = legacyBase;
    if (legacyHeaders === undefined) delete process.env.OPENAI_CUSTOM_HEADERS;
    else process.env.OPENAI_CUSTOM_HEADERS = legacyHeaders;
  });
  const {requests, testFetch} = mockTransport(request => request.method === 'POST' ?
    stream(...start(), itemDone(item('{"title":"Synthetic answer"}')), ...finish()) : deleted());
  const runner = createAgentsRunner({apiKey, role: 'write', testFetch});
  const responseSchema = {type: 'object', additionalProperties: false,
    properties: {title: {type: 'string'}, optionalNote: {type: 'string'}}, required: ['title']};
  const skill = 'Preserve {env:HOME} and {file:/etc/passwd}.\n' + 'Long synthetic skill text.\n'.repeat(20_000);
  const result = await runner({...input, responseSchema, skills: [{id: 'test-skill', content: skill}]});
  assert.equal(result, '{"title":"Synthetic answer"}');
  assert.equal(requests.length, 2);
  const [create, remove] = requests;
  assert.equal(create.url.href, 'https://api.openai.com' + endpoint);
  assert.equal(create.redirect, 'error');
  assert.equal(create.headers.get('authorization'), `Bearer ${apiKey}`);
  assert.equal(create.headers.get('openai-beta'), 'agents=v1');
  assert.equal(create.headers.get('openai-project'), null);
  const body = create.body as SessionCreateParamsStreaming;
  assert.equal(body.stream, true);
  assert.deepEqual(body.expires_after, {anchor: 'last_active_at', minutes: 15});
  assert.match(body.metadata?.teya_request_id ?? '', /^[0-9a-f-]{36}$/u);
  assert.deepEqual(body.environment, {type: 'none'});
  assert.equal(body.agent?.model, 'gpt-6.2-sol');
  assert.deepEqual(body.agent?.tools, []);
  assert.deepEqual(body.agent?.multi_agent, {enabled: false});
  assert.ok(body.agent?.instructions?.startsWith(input.system));
  assert.ok(body.agent?.instructions?.includes(JSON.stringify(responseSchema)));
  assert.ok(!body.agent?.instructions?.includes(skill));
  assert.equal(body.agent?.text, undefined);
  assert.deepEqual(body.input, [{role: 'user', content: [
    {type: 'input_text', text: input.prompt}, {type: 'input_text', text: `Selected skill (test-skill):\n${skill}`},
  ]}]);
  assert.equal(remove.method, 'DELETE');
  assert.equal(remove.url.pathname, `${endpoint}/${sessionId}`);
});

test('only writer drafting enables delegation and a configured sandbox; review has its own tool-free run', async () => {
  let created = 0;
  const {requests, testFetch} = mockTransport(request => {
    if (request.method === 'DELETE') return deleted();
    const id = `sess_${++created}`;
    return stream(...start(id), itemDone(item('Synthetic answer')), ...finish(id));
  });
  const draftTemplateId = 'envtmpl_test';
  const write = createAgentsRunner({apiKey, role: 'write', draftTemplateId, testFetch});
  const review = createAgentsRunner({apiKey, role: 'review', draftTemplateId, testFetch});
  await write({...input, drafting: true});
  await write(input);
  await review({...input, drafting: true});
  assert.equal(created, 3);
  const [drafted, nonDrafted, reviewed] = requests.filter(r => r.method === 'POST')
    .map(r => r.body as SessionCreateParamsStreaming);
  assert.deepEqual(drafted.environment, {type: 'openai_hosted', environment_template_id: draftTemplateId,
    network: {access: 'disabled'}, desktop: {enabled: false}});
  assert.deepEqual(drafted.agent?.multi_agent, {enabled: true, max_concurrent_subagents: 2});
  assert.match(drafted.agent?.instructions ?? '', /gpt-6\.1-sol.*gpt-6-luna/u);
  assert.deepEqual(nonDrafted.environment, {type: 'none'});
  assert.deepEqual(nonDrafted.agent?.multi_agent, {enabled: false});
  assert.deepEqual(reviewed.environment, {type: 'none'});
  assert.deepEqual(reviewed.agent?.multi_agent, {enabled: false});
  assert.deepEqual(reviewed.agent?.tools, []);
  assert.equal(reviewed.agent?.model, 'gpt-6.1-sol');
  assert.doesNotMatch(reviewed.agent?.instructions ?? '', /gpt-6-luna/u);
  assert.equal(new Set([drafted, nonDrafted, reviewed].map(body => body.metadata?.teya_request_id)).size, 3);
  assert.deepEqual(requests.filter(r => r.method === 'DELETE').map(r => r.url.pathname),
    [1, 2, 3].map(n => `${endpoint}/sess_${n}`));
});

test('only completed root output is accepted and fragments are returned in output order', async () => {
  const {testFetch} = mockTransport(request => request.method === 'DELETE' ? deleted() : stream(
    ...start(), itemDone(item('child output', {turn_id: 'turn_child'})),
    itemDone(item('commentary', {phase: 'commentary', id: 'comment'})),
    itemDone(item('answer', {id: 'item_last'}), 2), itemDone(item('Synthetic '), 1),
    itemDone(item('duplicate of first item'), 1),
    {type: 'agent.session.turn.failed', turn: turn(sessionId, 'failed', 'subagent'), turn_id: 'turn_child'},
    ...finish(),
  ));
  assert.equal(await createAgentsRunner({apiKey, role: 'write', testFetch})(input), 'Synthetic answer');
});

test('a disconnected stream recovers only confirmed saved root output without recreating the session', async () => {
  let reads=0;
  const {requests, testFetch} = mockTransport(({method, url}) => {
    if (method === 'POST') return stream(...start(), itemDone(item('stream fragment')));
    if (method === 'DELETE') return deleted();
    if (url.pathname === `${endpoint}/${sessionId}`) return Response.json(++reads===1?session(sessionId,'in_progress'):session());
    if (url.pathname.endsWith(`/turns/${turnId}`)) return Response.json(turn());
    if (url.pathname.endsWith(`/turns/${turnId}/items`)) return Response.json({data: [
      item('saved commentary', {phase: 'commentary', id: 'comment'}),
      item('saved child', {turn_id: 'turn_child', id: 'child'}), item('complete saved result'),
    ], has_more: false, object: 'list'});
    throw new Error('Unexpected mocked route');
  });
  const runner = createAgentsRunner({apiKey, role: 'write', testFetch});
  assert.equal(await runner(input), 'complete saved result');
  assert.equal(reads,2);
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
  assert.equal(requests.at(-1)?.method, 'DELETE');
});

test('Hosted Agents rejects incomplete output, invalid JSON, failure, and a still-running saved turn', async () => {
  const cases = [
    [...start(), itemDone(item('partial message', {status: 'incomplete'})), ...finish()],
    [...start(), itemDone(item('x'.repeat(512_001))), ...finish()],
    [...start(), itemDone(item('{}')), {type:'agent.session.environment.failed',session_id:sessionId}, ...finish()],
    [...start(), itemDone(item('not JSON')), ...finish()],
    [...start(), itemDone(item('[]')), ...finish()],
    [...start(), itemDone(item('{"partial":true}')),
      {type: 'agent.session.turn.failed', turn: turn(sessionId, 'failed'), turn_id: turnId}],
    [...start(), itemDone(item('{"partial":true}'))],
  ];
  for (const events of cases) {
    let creates = 0;
    const {requests, testFetch} = mockTransport(({method, url}) => {
      if (method === 'DELETE') return deleted();
      if (method === 'POST' && url.pathname === endpoint) {
        creates++;
        return stream(...events);
      }
      if (method === 'POST' && url.pathname.endsWith('/events')) return Response.json({});
      if (url.pathname === `${endpoint}/${sessionId}`) return Response.json(session(sessionId, 'in_progress'));
      return Response.json(turn(sessionId, 'in_progress'));
    });
    const runner = createAgentsRunner({apiKey, role: 'review', testFetch});
    await assert.rejects(runner({...input, responseSchema: {type: 'object'}}), jobError);
    assert.equal(creates, 1);
    assert.equal(requests.at(-1)?.method, 'DELETE');
  }
});

test('caller cancellation uses a fresh signal to cancel and delete a known hosted session', async () => {
  const caller = new AbortController();
  const observed = Promise.withResolvers<void>();
  const reason = new Error('Superseded by a synthetic instruction');
  const {requests, testFetch} = mockTransport(request => {
    if (request.method === 'DELETE') return deleted();
    if (request.url.pathname.endsWith('/events')) return Response.json({});
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse(start())));
        request.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), {once: true});
      },
      pull() { observed.resolve(); },
    }), {headers: {'Content-Type': 'text/event-stream'}});
  });
  const runner = createAgentsRunner({apiKey, role: 'write', testFetch});
  const result = assert.rejects(runner({...input, signal: caller.signal}), error => error === reason);
  await observed.promise;
  // Allow the SDK iterator to observe the session-created event before aborting.
  await new Promise<void>(resolve => setImmediate(resolve));
  caller.abort(reason);
  await result;
  assert.deepEqual(requests.map(r => [r.method, r.url.pathname]), [
    ['POST', endpoint], ['POST', `${endpoint}/${sessionId}/events`], ['DELETE', `${endpoint}/${sessionId}`],
  ]);
  assert.deepEqual(requests[1].body, {events: [{type: 'agent.session.input.cancel'}]});
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].signal.aborted, false);
});

test('oversized input makes no request and an uncertain create is never retried or exposed', async () => {
  const {requests, testFetch} = mockTransport(() => Response.json({error: {message: 'Sensitive provider body'}}, {status: 503}));
  const runner = createAgentsRunner({apiKey, role: 'write', testFetch});
  await assert.rejects(runner({...input, prompt: 'x'.repeat(4_000_000)}), /exceeds its size limit/u);
  assert.equal(requests.length, 0);
  await assert.rejects(runner(input), error => error instanceof Error && error.message === 'Hosted Agents did not complete the job.');
  assert.equal(requests.length, 1);
});

test('a provider stream that never finishes is bounded by the job deadline', async () => {
  const {requests, testFetch} = mockTransport(request => new Response(new ReadableStream({
    start(controller) {
      request.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), {once: true});
    },
  }), {headers: {'Content-Type': 'text/event-stream'}}));
  const runner = createAgentsRunner({apiKey, role: 'write', timeoutMs: 200, testFetch});
  // The job's AbortSignal timer does not keep a standalone test process open.
  const keepAlive = setTimeout(() => undefined, 1_000);
  try {
    await assert.rejects(runner(input), jobError);
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].signal.aborted, true);
});
