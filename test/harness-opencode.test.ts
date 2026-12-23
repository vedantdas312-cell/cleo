import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createOpenCodeRunner } from '../src/harness/opencode.ts';

const apiKey = 'synthetic-opencode-test-key';
const agentId = 'synthetic-keiki-worker';

async function fakeGateway(onRequest: RequestListener) {
  const server = createServer(onRequest);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address() as AddressInfo;
  return {
    runner: createOpenCodeRunner({apiKey, agentId, testEndpoint: 'http://127.0.0.1:' + port, timeoutMs: 15_000}),
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

function delta(delta: Record<string, unknown>, finish_reason: string | null = null) {
  return 'data: ' + JSON.stringify({
    id: 'completion-test', model: agentId, object: 'chat.completion.chunk', created: 1,
    choices: [{index: 0, delta, finish_reason}],
  }) + '\n\n';
}

test('real OpenCode runs one scoped, tool-free Keiki-style turn with the exact selected skill', async () => {
  const requests: {url?: string; auth?: string; conversation?: string | string[]; body: {
    model: string; stream: boolean; response_format?:unknown; tool_choice: string; tools?: unknown[];
    messages: Array<{role: string; content: string}>;
  }}[] = [];
  await using gateway = await fakeGateway(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      url: request.url, auth: request.headers.authorization,
      conversation: request.headers['x-conversation-id'], body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    response.writeHead(200, {'Content-Type': 'text/event-stream'});
    response.write(delta({role: 'assistant', content: 'Synthetic '}));
    response.write(delta({content: 'answer'}));
    response.end(delta({}, 'stop') + 'data: [DONE]\n\n');
  });
  const text = await gateway.runner({
    responseSchema:{type:'object',properties:{title:{type:'string'}}},
    system: 'Exact synthetic system.',
    prompt: 'Exact synthetic user.',
    skills: [{id: 'example', content: 'Exact synthetic skill.\nKeep {env:HOME} and {file:/etc/passwd} literal.'}],
  });
  assert.equal(text, 'Synthetic answer');
  assert.equal(requests.length, 1);
  const [{url, auth, conversation, body}] = requests;
  assert.equal(url, '/chat/completions');
  assert.equal(auth, 'Bearer ' + apiKey);
  assert.match(String(conversation), /^[0-9a-f-]{36}$/u);
  assert.equal(body.model, agentId);
  assert.equal(body.stream, true);
  assert.deepEqual(body.response_format,{type:'json_schema',
    json_schema:{name:'teya_result',schema:{type:'object',properties:{title:{type:'string'}}}}});
  assert.equal(body.tool_choice, 'none');
  assert.equal(body.tools?.length ?? 0, 0);
  assert.deepEqual(body.messages, [
    {role: 'system', content: 'Exact synthetic system.\n\nApproved skill (example):\nExact synthetic skill.\nKeep {env:HOME} and {file:/etc/passwd} literal.'},
    {role: 'user', content: 'Exact synthetic user.'},
  ]);
});

test('OpenCode rejects truncated or length-limited replies', async () => {
  for (const tail of ['', delta({}, 'length') + 'data: [DONE]\n\n']) {
    let requests = 0;
    await using gateway = await fakeGateway((_request, response) => {
      requests++;
      response.writeHead(200, {'Content-Type': 'text/event-stream'});
      response.end(delta({role: 'assistant', content: 'Incomplete'}) + tail);
    });
    await assert.rejects(gateway.runner({system: 'Synthetic system.', prompt: 'Synthetic user.'}),
      /OpenCode did not complete the job/u);
    assert.equal(requests, 1);
  }
});

test('OpenCode cancellation terminates the provider request', async () => {
  const controller = new AbortController();
  const cancelled = new Error('test cancellation');
  const disconnected = Promise.withResolvers<void>();
  let requests = 0;
  await using gateway = await fakeGateway((_request, response) => {
    requests++;
    response.once('close', disconnected.resolve);
    response.writeHead(200, {'Content-Type': 'text/event-stream'});
    response.write(delta({role: 'assistant', content: 'Partial'}));
    controller.abort(cancelled);
  });
  await assert.rejects(gateway.runner({system: 'Synthetic system.', prompt: 'Synthetic user.', signal: controller.signal}),
    error => error === cancelled);
  await disconnected.promise;
  assert.equal(requests, 1);
});

test('OpenCode transmits the full privacy policy skill packet without trimming or extra calls',async()=>{
  const {LegalSkillLibrary}=await import('../src/legal-skills.ts');
  const library=new LegalSkillLibrary();
  const skills=await Promise.all(['cleo-document-drafting','general-legal-privacy-policy-gdpr',
    'general-legal-privacy-policy-us'].map(async id=>({id,content:JSON.stringify(await library.get({skill_id:id}))})));
  const received:string[]=[];
  await using gateway=await fakeGateway(async(request,response)=>{
    const chunks:Buffer[]=[];
    for await(const part of request)chunks.push(part);
    received.push(JSON.parse(Buffer.concat(chunks).toString()).messages[0].content);
    response.writeHead(200,{'Content-Type':'text/event-stream'});
    response.end(delta({role:'assistant',content:'synthetic'})+delta({},'stop')+'data: [DONE]\n\n');
  });
  assert.equal(await gateway.runner({system:'Verify all references.',prompt:'Synthetic request.',skills}),'synthetic');
  assert.equal(received.length,1);
  for(const skill of skills)assert.ok(received[0].includes(skill.content));
});
