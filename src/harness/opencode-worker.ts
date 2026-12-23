import { randomUUID } from 'node:crypto';
import { Config } from '@opencode/core/config';
import { OpenCode } from '@opencode/sdk/effect';
import { Effect, type Scope } from 'effect';
import type { OpenCodeInput } from './opencode.ts';

type Job = Omit<OpenCodeInput, 'signal'> & {apiKey: string; agentId: string; baseURL: string};

const providerID = 'teya-gateway';
const modelID = 'worker';
const noPermissions = [{action: '*', resource: '*', effect: 'deny'}] as const;

type Completion = {
  type: 'assistant';
  time: {completed?: unknown};
  error?: unknown;
  finish?: string;
  content: Array<{type: 'text'; text: string} | {type: 'tool' | 'reasoning'}>;
};
type SessionMessage = Completion | {type: 'idle'; outcome: string} | {type: 'user'};
// The SDK's published Effect facade declarations use extensionless internal
// imports. This is the subset exercised by the NodeNext worker.
type WorkerHost = {
  session: {
    create(input: {
      location: {directory: string};
      title: string;
      agent: string;
      model: {providerID: string; id: string};
      permissions: typeof noPermissions;
    }): Effect.Effect<{id: string}, unknown>;
  };
  sessions: {
    prompt(input: {sessionID: string; text: string}): Effect.Effect<unknown, unknown>;
    context(input: {sessionID: string}): Effect.Effect<SessionMessage[], unknown>;
  };
  experimental: {session: {wait(input: {sessionID: string}): Effect.Effect<void, unknown>}};
};

const complete = (job: Job, execution: AbortController) => Effect.scoped(Effect.gen(function* () {
  const system = [
    job.system,
    ...(job.skills ?? []).map(({id, content}) => `Approved skill (${id}):\n${content}`),
  ].join('\n\n');
  const requestId = randomUUID();
  const endpoint = job.baseURL + '/chat/completions';
  let sent = false;
  const gateway: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url !== endpoint) throw new Error('Unexpected OpenCode network destination.');
    if (sent || request.method !== 'POST') {
      const error = new Error('Unexpected OpenCode network request.');
      execution.abort(error);
      throw error;
    }
    sent = true;
    const body = await request.json();
    const messages = body.messages;
    if (body.model !== job.agentId || body.stream !== true || body.tool_choice !== 'none' || body.tools?.length
      || !Array.isArray(messages) || messages.length !== 2
      || messages[0]?.role !== 'system' || typeof messages[0].content !== 'string'
      || (messages[0].content !== system && !messages[0].content.startsWith(system + '\n'))
      || messages[1]?.role !== 'user' || messages[1].content !== job.prompt) {
      const error = new Error('Unexpected OpenCode request options.');
      execution.abort(error);
      throw error;
    }

    // Drop the SDK's default environment description and use the exact approved messages.
    const headers = {
      Authorization: 'Bearer ' + job.apiKey, 'Content-Type': 'application/json',
      'x-conversation-id': requestId, 'Idempotency-Key': requestId,
    };
    return fetch(endpoint, {method: 'POST', headers, redirect: 'error', signal: request.signal, body: JSON.stringify({
      model: job.agentId, stream: true, stream_options: {include_usage: true}, tool_choice: 'none',
      ...(job.responseSchema ? {response_format:{type:'json_schema',
        json_schema:{name:'teya_result',schema:job.responseSchema}}} : {}),
      max_completion_tokens: 8_192,
      messages: [{role: 'system', content: system}, {role: 'user', content: job.prompt}],
    })});
  };

  const content = JSON.stringify({
    model: providerID + '/' + modelID,
    plugins: ['-*', 'opencode.config.agent', 'opencode.config.provider'],
    permissions: noPermissions,
    policies: [
      ...['provider.use', 'plugin.use', 'tool.use', 'mcp.use', 'skill.use', 'websearch.use', 'integration.connect', 'integration.use']
        .map(action => ({action, resource: '*', effect: 'deny'})),
      {action: 'provider.use', resource: providerID, effect: 'allow'},
      {action: 'integration.use', resource: providerID, effect: 'allow'},
    ],
    agents: {
      'teya-worker': {system, permissions: noPermissions},
      title: {disabled: true},
      summary: {disabled: true},
    },
    providers: {
      [providerID]: {
        package: '@opencode/ai/providers/openai-compatible',
        settings: {baseURL: job.baseURL, apiKey: job.apiKey, encoding: 'none'},
        body: {tool_choice: 'none'},
        models: {[modelID]: {modelID: job.agentId, limit: {context: 96_000, output: 8_192}}},
      },
    },
  }).replace(/\{(env|file):/gu, '\\u007b$1:');

  const opencode = yield* (OpenCode.create({
    config: {directory: process.cwd(), project: false, claude: false, content},
    instructions: {claude: false},
    models: {fetch: false, snapshot: false},
    fs: {filewatcher: false, fff: false},
    events: {persist: false},
    fetch: gateway,
  }, {
    // The pinned SDK's standard host otherwise includes OS-level managed config.
    overrides: [Config.node.replace(Config.configured({global: false, system: false, project: false, claude: false, content}))],
  }) as Effect.Effect<WorkerHost, unknown, Scope.Scope>);
  const {id: sessionID} = yield* opencode.session.create({
    location: {directory: process.cwd()}, title: 'Teya job', agent: 'teya-worker',
    model: {providerID, id: modelID}, permissions: noPermissions,
  });
  yield* opencode.sessions.prompt({sessionID, text: job.prompt});
  yield* opencode.experimental.session.wait({sessionID});
  const messages: SessionMessage[] = yield* opencode.sessions.context({sessionID});
  const assistant = messages.filter(message => message.type === 'assistant');
  const [reply] = assistant;
  const outcome = messages.at(-1);
  if (!sent || assistant.length !== 1 || !reply.time.completed || reply.error || reply.finish !== 'stop'
    || reply.content.some(part => part.type === 'tool')
    || outcome?.type !== 'idle' || outcome.outcome !== 'succeeded')
    throw new Error('Incomplete OpenCode completion.');
  const text = reply.content.filter(part => part.type === 'text').map(part => part.text).join('');
  if (!text.trim()) throw new Error('Empty OpenCode completion.');
  return text;
}));

try {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const job: Job = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const execution = new AbortController();
  process.stdout.write(await Effect.runPromise(complete(job, execution), {signal: execution.signal}));
} catch {
  process.exitCode = 1;
}
