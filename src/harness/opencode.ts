import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type OpenCodeInput = {
  system: string;
  prompt: string;
  signal?: AbortSignal;
  responseSchema?: Record<string, unknown>;
  skills?: ReadonlyArray<{id: string; content: string}>;
};

const worker = fileURLToPath(new URL('./opencode-worker.ts', import.meta.url));
const keiki = 'https://onkeiki.com/api/v1/openai';
const defaultTimeout = 240_000;

export function createOpenCodeRunner(config: {
  apiKey: string;
  agentId: string;
  timeoutMs?: number;
  // Only for synthetic transport tests. The production gateway is fixed.
  testEndpoint?: string;
}) {
  const {apiKey, agentId, timeoutMs = defaultTimeout, testEndpoint} = config;
  if (!apiKey.trim() || !agentId.trim()) throw new Error('OpenCode requires a Keiki worker credential and agent ID.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > defaultTimeout)
    throw new Error('Invalid OpenCode deadline.');
  if (testEndpoint && (apiKey !== 'synthetic-opencode-test-key' || !/^http:\/\/127\.0\.0\.1:[0-9]+$/u.test(testEndpoint)))
    throw new Error('OpenCode test endpoint requires the synthetic test credential and IPv4 loopback.');

  return async ({system, prompt, skills, responseSchema, signal: callerSignal}: OpenCodeInput): Promise<string> => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    signal.throwIfAborted();
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'teya-opencode-'));
    try {
      signal.throwIfAborted();
      const request = JSON.stringify({apiKey, agentId, baseURL: testEndpoint ?? keiki, system, prompt, skills, responseSchema});
      return await new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, [
          '--disable-warning=ExperimentalWarning', '--max-old-space-size=256', worker,
        ], {
          cwd: directory, signal, killSignal: 'SIGKILL',
          env: {
            HOME: directory, PATH: directory, TMPDIR: directory, XDG_CONFIG_HOME: join(directory, 'config'),
            XDG_DATA_HOME: join(directory, 'data'), XDG_STATE_HOME: join(directory, 'state'),
            XDG_CACHE_HOME: join(directory, 'cache'),
          },
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        const output: Buffer[] = [];
        let size = 0;
        child.on('error', () => undefined);
        child.stdin.on('error', () => undefined);
        child.stdin.end(request);
        child.stdout.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 512_000) child.kill('SIGKILL');
          else output.push(chunk);
        });
        child.once('close', (code) => {
          if (signal.aborted) reject(signal.reason);
          else if (code !== 0 || !size || size > 512_000) reject(new Error('OpenCode did not complete the job.'));
          else resolve(Buffer.concat(output).toString('utf8'));
        });
      });
    } finally {
      await rm(directory, {recursive: true, force: true});
    }
  };
}
