import { createHash } from 'node:crypto';
import { History } from '../handoff/history.ts';
import { verifiedKeikiSender, type KeikiIdentity } from '../keiki-sender.ts';
import type { ToolRequest } from '../workflow.ts';
import type { ExamplePages } from './example.ts';

type Page = ReturnType<ExamplePages['issue']>;
type Instant = Extract<Page, {access:'instant'}>;
type Result = Instant | {
  access: 'instant'; answer: string;
  delivery: 'accepted' | 'queued' | 'unknown';
  delivered?: string; instruction: string;
};

// Only invoked after webhook, agent, channel, example marker and replay checks.
// Never send private walkthroughs, model-authored text or a model-selected target.
export class ExampleDelivery {
  private sent = new Map<string,Promise<Result>>();
  private key: string;
  private http: typeof fetch;
  constructor(key: string, http: typeof fetch = fetch) {
    this.key = key;
    this.http = http;
  }

  async deliver(request:ToolRequest, identity:KeikiIdentity, page:Page):Promise<Page|Result> {
    if (!('access' in page) || !this.key) return page;
    const context: ToolRequest['context'] & {traceId?: unknown} = request.context;
    const channel = context.channel;
    if (!channel || typeof channel !== 'object') return page;
    const turn = channel.messageId ?? context.traceId;
    if (typeof turn !== 'string' || !turn.trim() || turn.length > 256) return page;
    let phone: string;
    try { phone = verifiedKeikiSender(request,identity); }
    catch { return page; } // Sparse envelopes can reply in-place, not address a new send.
    const id = createHash('sha256').update(JSON.stringify([
      'ownership-v1',identity.agentId,identity.line,phone,turn,
    ])).digest('hex');
    const prior = this.sent.get(id);
    if (prior) {
      // A repeated tool call must never produce a second message, even on timeout.
      const result = await prior;
      if (result.delivery === 'front') return result;
      return {access:'instant',answer:result.answer,delivery:result.delivery,
        instruction:'This turn was already handled. Never send another link or repeat the answer.'};
    }
    const result = this.send(phone,identity.line,id,page);
    this.sent.set(id,result);
    setTimeout(()=>this.sent.delete(id),900_000).unref();
    return result;
  }

  private async send(phone:string,line:string,id:string,page:Instant): Promise<Result> {
    const signal = AbortSignal.timeout(6000);
    let conversationId: string;
    try {
      const lookup = new History(this.key,line,async owner=>owner===id ? phone : undefined,
        (url,init)=>this.http(url,{...init,signal}));
      conversationId = await lookup.destination(id);
      signal.throwIfAborted();
    } catch { return page; } // No POST attempted: original ordinary-reply path is safe.

    const base = {access:'instant' as const, answer:page.answer};
    const unknown:Result = {...base,delivery:'unknown',
      instruction:'Delivery is unconfirmed. Do not retry, promise a link or send a code. Use answer without recalculating.'};
    try {
      // Keiki /messaging/messages targets an existing conversation. /notice
      // would merely ask the model to consider sending a message.
      const response = await this.http('https://onkeiki.com/api/v1/developer/messaging/messages',{
        method:'POST',redirect:'error',signal,
        headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/json','Idempotency-Key':id},
        body:JSON.stringify({target:{conversationId},text:page.web_url,format:'plain'}),
      });
      // Only a definitive capability failure can fall back to in-thread reply.
      // An accepted, queued or ambiguous request must never expose another URL.
      if ([401,403,404].includes(response.status)) return page;
      if (![201,202,502].includes(response.status)) return unknown;
      const receipt = await response.json();
      if (receipt.conversationId !== conversationId || typeof receipt.operationId !== 'string' ||
          !receipt.operationId.trim()) return unknown;
      // Only a definitive non-send for this exact destination permits handoff.
      // Never route around a guard, opt-out or other explicit policy restriction.
      if (receipt.status === 'rejected' && !receipt.code && !receipt.providerCode) return page;
      if (response.status === 502) return unknown;
      if (receipt.status === 'accepted' && response.status === 201) {
        return {...base,delivery:'accepted',delivered:'Standalone 15-minute ownership walkthrough link (no code).',
          instruction:'The provider accepted the standalone link. Send only answer in the chosen format. No second link or code.'};
      }
      if (receipt.status === 'queued') return {...unknown,delivery:'queued'};
      return unknown;
    } catch { return unknown; }
  }
}
