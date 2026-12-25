import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

export const agentId = 'e1ec28cc-9122-482d-8037-de3fa9c7fae5';
const api = 'https://onkeiki.com/api/v1';
const safeId = /^[a-zA-Z0-9_-]{1,160}$/;

export function clientMessages(turn) {
  if (turn.heldBack !== true || turn.quietLoop || turn.silent || turn.screening?.flagged ||
      !Array.isArray(turn.messages) || !turn.messages.length || turn.messages.length > 12)
    throw Error('Not a test conversation');
  const current = turn.messages.map(m => {
    if (m.silent || m.attachments?.length || typeof m.text !== 'string' || !m.text.trim() ||
        m.text.length > 8000 || !m.messageId || typeof m.messageId !== 'string')
      throw Error('Unsupported input');
    return {id:m.messageId, text:m.text, replyTo:m.replyToMessageId, sentAt:m.sentAt};
  });
  const history = (turn.history ?? []).slice(-16).map(m => ({
    role:m.role, content:typeof m.content === 'string' ? m.content.slice(0,4000) : ''
  }));
  return {current,history};
}

export function inbox(key, http = fetch) {
  async function request(url, token, signal, data) {
    const response = await http(url, {
      method:data ? 'POST' : 'GET', signal, redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:data && JSON.stringify(data)
    });
    if (!response.ok) throw Object.assign(Error('Keiki request failed'),{status:response.status});
    if (response.status === 204) return {};
    return response.json();
  }
  async function verify() {
    const config = await request(api+'/developer/config', key, AbortSignal.timeout(10000));
    if (config.agent_id !== agentId || config.name !== 'Teya External Test' ||
        config.harness !== 'external' || config.harness_config?.mode !== 'inbox')
      throw Error('Incorrect key binding or runtime');
  }
  async function handle(turn, run, stop) {
    if (turn.agentId !== agentId || typeof turn.turnId !== 'string' || !safeId.test(turn.turnId) ||
        typeof turn.turnToken !== 'string' || !turn.turnToken.startsWith('ht_') ||
        turn.keiki?.turnUrl !== api+'/turns/'+turn.turnId) throw Error('Invalid claim');
    const post = (path, data, signal) => request(turn.keiki.turnUrl+path,turn.turnToken,
      AbortSignal.any([signal,AbortSignal.timeout(8000)]),data);
    const cancel = new AbortController();
    const deadline = Date.parse(turn.deadline ?? turn.deadlineAt);
    const ms = Number.isFinite(deadline) ? Math.min(120000,deadline-Date.now()-10000) : 120000;
    const signal = AbortSignal.any([stop,cancel.signal,AbortSignal.timeout(Math.max(0,ms))]);
    const renew = (async()=>{
      try {
        while (!signal.aborted) {
          await delay(15000,undefined,{signal});
          await post('/lease',{},signal);
        }
      } catch { cancel.abort(); }
    })();
    let answered = false;
    try {
      if (ms <= 0) throw Error('Expired');
      const input = clientMessages(turn);
      signal.throwIfAborted();
      const text = await run(input,signal);
      signal.throwIfAborted();
      if (typeof text !== 'string' || !text.trim() || text.length > 8000) throw Error('No safe reply');
      const idempotencyKey = createHash('sha256').update(agentId+'/'+turn.turnId+'/answer').digest('hex');
      await post('/messages',{text,idempotencyKey},signal);
      answered = true;
    } finally {
      cancel.abort();
      await renew;
      await post('/complete',answered ? {status:'completed'} :
        {status:'failed',error:'The isolated test could not complete.'},AbortSignal.timeout(8000));
    }
  }
  async function poll(signal) {
    return request(api+'/harness/inbox/next?wait=25&leaseMs=60000',key,
      AbortSignal.any([signal,AbortSignal.timeout(35000)]));
  }
  return {verify,handle,poll};
}
