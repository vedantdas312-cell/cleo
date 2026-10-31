import { createHash } from 'node:crypto';

export function conversationId({ userId, matterId, sessionId, audience }) {
  for (const value of [userId, matterId, sessionId]) {
    if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('Explicit user, matter and session IDs are required.');
  }
  if (!['private', 'meeting'].includes(audience)) throw new Error('Choose private or meeting context explicitly.');
  // Stable across restarts; no raw identity or matter name in the header.
  return `athena-${createHash('sha256').update(JSON.stringify([userId, matterId, sessionId, audience])).digest('hex')}`;
}

export class Keiki {
  constructor({ apiKey, agentId, baseUrl = 'https://onkeiki.com/api/v1/openai', fetchImpl = fetch }) {
    if (typeof apiKey !== 'string' || !apiKey || /\s/u.test(apiKey)) throw new Error('Set KEIKI_API_KEY securely in the process environment.');
    if (typeof agentId !== 'string' || !agentId.trim()) throw new Error('Set KEIKI_AGENT_ID to the configured Athena agent ID.');
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Keiki base URL must be HTTPS without credentials, query or fragment.');
    this.url = `${url.href.replace(/\/$/u, '')}/chat/completions`;
    this.apiKey = apiKey;
    this.agentId = agentId;
    this.fetch = fetchImpl;
  }

  async ask({ text, scope, signal }) {
    const id = conversationId(scope);
    // Thread isolation is not proof that Keiki's automatic memory is isolated.
    if (scope.audience !== 'private') throw new Error('Live meeting turns are disabled until provider memory isolation is verified.');
    if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('Provide a nonempty message of at most 20,000 characters.');
    let response;
    try {
      response = await this.fetch(this.url, {
        method: 'POST', redirect: 'error',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json', 'x-conversation-id': id },
        body: JSON.stringify({ model: this.agentId, messages: [{ role: 'user', content: text }], stream: false, tool_choice: 'none' }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error('Keiki request interrupted or unavailable. No automatic retry; the turn may already have been processed.');
    }
    // Provider bodies and transport exceptions may contain private text or credentials.
    if (!response.ok) throw new Error(`Keiki returned HTTP ${response.status}. Check the agent gateway and access; no automatic retry.`);
    let data;
    try { data = await response.json(); } catch { throw new Error('Keiki returned an unreadable response. No automatic retry.'); }
    const choice = data?.choices?.[0];
    if (choice?.finish_reason !== 'stop' || choice.message?.tool_calls?.length || typeof choice.message?.content !== 'string' || !choice.message.content.trim()) {
      throw new Error('Keiki did not return a complete text answer. No tools executed by Athena; no automatic retry.');
    }
    return { text: choice.message.content, conversationId: id };
  }
}
