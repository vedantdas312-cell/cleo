import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DocumentError } from './docx.ts';
import { Workflow, type ToolRequest } from './workflow.ts';
import { MeetingTransport } from './meeting-transport.ts';
import { meetingCommandHelp, meetingCommandToken, verifiedKeikiToolEvent, verifyKeikiMeetingIdentity } from './meeting-keiki.ts';
import { parseMeetingCommand } from './meeting-session.ts';
import { presentationCsp, presentationHtml } from './meeting-presentation.ts';

async function rawBody(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length; if (bytes > limit) throw new DocumentError('Meeting request is too large.'); chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export class MeetingRoutes {
  readonly transport: MeetingTransport; private workflow: Workflow;
  private identity: { secret: string; agentId: string; line: string };
  constructor(transport: MeetingTransport, workflow: Workflow, identity: {secret: string; agentId: string; line: string}) {
    this.transport = transport; this.workflow = workflow; this.identity = identity;
  }
  authenticateTool(raw: string, request: IncomingMessage, body: ToolRequest) {
    // Same documented signing algorithm as the identity callback. The unique
    // configured agent secret authenticates the sender; ChannelEnvelope is
    // platform-stamped, outside the model's input object.
    const timestamp = request.headers['x-keiki-timestamp'], signature = request.headers['x-keiki-signature'];
    if (!this.identity.agentId || !this.identity.line || this.identity.secret.length < 32 || typeof timestamp !== 'string' ||
      typeof signature !== 'string' || !/^\d+$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
    const instant = Number(timestamp) < 1e12 ? Number(timestamp) * 1000 : Number(timestamp);
    if (!Number.isFinite(instant) || Math.abs(Date.now() - instant) > 300000) return false;
    const expected = createHmac('sha256', this.identity.secret).update(timestamp + '.' + raw).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) return false;
    const channel = body?.context?.channel as Record<string, unknown> | undefined;
    if (!channel || typeof channel !== 'object' || channel.provider !== 'photon' || channel.teamId !== this.identity.line ||
      channel.isDirect !== true || channel.userId !== body.context.phone || !['sms','imessage'].includes(String(channel.channel))) return false;
    try { this.workflow.owner(body); return true; } catch { return false; }
  }
  async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith('/meeting/')) return false;
    const json = (status: number, value: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); return true; };
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (request.method === 'GET' && url.pathname === '/meeting/presentation') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': presentationCsp,
        'Permissions-Policy': 'camera=(), microphone=(), display-capture=()', 'X-Frame-Options': 'DENY' });
      response.end(presentationHtml); return true;
    }
    if (request.method === 'GET' && url.pathname === '/meeting/presentation-data') {
      const token = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
      const view = token ? this.transport.presentation(token) : undefined;
      return view ? json(200, view) : json(403, { active: false });
    }
    if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) return json(404, { error: 'Not found.' });
    const callback = /^\/meeting\/events\/([\w-]{43})$/.exec(url.pathname);
    if (callback) {
      let body: unknown;
      try { body = JSON.parse(await rawBody(request, 128000)); } catch { return json(400, { error: 'Invalid event.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'Invalid event.' });
      const accepted = await this.transport.webhook(callback[1], body, request.headers['x-webhook-signature']);
      return json(accepted ? 200 : 401, { accepted });
    }
    if (url.pathname === '/meeting/identity') {
      if (!this.identity.secret || !this.identity.agentId || !this.identity.line) return json(503, { error: 'Meeting identity is not configured.' });
      let verified;
      try {
        verified = verifyKeikiMeetingIdentity({ ...this.identity, rawBody: await rawBody(request, 64000),
          timestamp: String(request.headers['x-keiki-timestamp'] ?? ''), signature: String(request.headers['x-keiki-signature'] ?? ''),
          resolveOwner: phone => this.workflow.config.allowedSenders.includes(phone) ? this.workflow.owner({ input: {}, context: { phone, channel: 'imessage' } }) : undefined,
          sessionForOwner: owner => this.transport.sessions.active(owner),
        });
      } catch { return json(401, { error: 'Unverified meeting identity.' }); }
      for (const event of verified.events) this.transport.sessions.recordIngress(event);
      const session = this.transport.sessions.active(verified.owner);
      let reply: string | undefined;
      if (session) {
        if (verified.grantNeedsSessionToken) reply = meetingCommandHelp(session);
        for (const event of verified.events) {
          try {
            const result = await this.transport.control(session, event);
            if ('action' in result && result.action !== 'note') reply = result.action === 'speak'
              ? 'Speaking permission received. I will discuss the selected saved redline when meeting audio is connected. Screen sharing is a separate permission.'
              : result.action === 'share' ? 'Contract sharing requested. Only the dedicated public contract view can be shown.'
              : result.action === 'stop' ? 'Public output stopped. Leaving the meeting was requested.'
              : result.action === 'quiet' ? 'Public speech stopped.'
              : result.action === 'stop_share' ? 'The public contract view is closed. Stopping the provider screen share was requested.'
              : 'Selected proposal updated. Nothing has been accepted or signed.';
          } catch { reply = 'That meeting action was not confirmed. Public output remains subject to the current permissions; please check the meeting status.'; }
        }
      }
      return json(200, { userId: verified.owner, role: 'owner', scopes: ['cleo:contracts'], ttlSeconds: 0, ...(reply ? { reply } : {}) });
    }
    return json(404, { error: 'Not found.' });
  }
  async tool(path: string, body: ToolRequest) {
    const owner = this.workflow.owner(body), input = body.input as Record<string, unknown>;
    if (path === '/tools/meeting_control' || path === '/tools/join_meeting') {
      const event = verifiedKeikiToolEvent(body,this.identity.agentId,this.identity.line,owner);
      this.transport.sessions.recordIngress(event);
      if (path === '/tools/meeting_control') {
        const session = this.transport.sessions.active(owner);
        if (!session) return { status:'no_active_meeting' };
        const suffix=/\s+#([a-f0-9]{12})\s*$/i.exec(event.text);
        const action=parseMeetingCommand(suffix?event.text.slice(0,suffix.index):event.text).action;
        if (['speak','share','select','approve'].includes(action) && suffix?.[1].toLowerCase()!==meetingCommandToken(session)) {
          return {status:'needs_current_meeting_command',instruction:meetingCommandHelp(session)};
        }
        const result=await this.transport.control(session,event);
        return {...result,instruction:'action' in result && result.action==='note'?'Recorded privately. Do not repeat this instruction publicly.':'Report the actual permissions, not confirmed playback or screen delivery.'};
      }
    }
    if (path === '/tools/join_meeting') {
      if (typeof input.source_id !== 'string' || typeof input.meeting_url !== 'string' || typeof input.request_id !== 'string' ||
        (input.output_id !== undefined && typeof input.output_id !== 'string')) throw new DocumentError('Choose an imported contract, Google Meet link and stable request ID.');
      const channel = body.context.channel as Record<string, unknown> | undefined;
      const requestId = typeof channel === 'object' && typeof channel.messageId === 'string' ? channel.messageId : input.request_id;
      this.transport.sessions.requireJoinIntent(owner, input.meeting_url, requestId);
      const document = await this.workflow.meetingDocument(owner, input.source_id, input.output_id as string | undefined);
      const session = this.transport.sessions.create({ owner, sourceId: input.source_id, meetingUrl: input.meeting_url,
        requestId, publicDocument: document });
      const result = await this.transport.join(session);
      return { ...result, source_id: session.sourceId, instruction: meetingCommandHelp(session),
        private_coaching: 'Provider captions are sent to private coaching; any iMessage notice delivery must be checked separately.' };
    }
    const session = this.transport.sessions.active(owner);
    if (!session) {
      let directMessageVerified = false;
      try { verifiedKeikiToolEvent(body,this.identity.agentId,this.identity.line,owner); directMessageVerified = true; } catch { /* Read-only setup result. */ }
      return { status: 'no_active_meeting', meetings_enabled: true, direct_message_controls_verified: directMessageVerified,
        instruction: directMessageVerified ? 'Ready to receive a direct Meet link and imported contract. Joining will be quiet.' : 'The current request lacks verified direct iMessage evidence. Do not claim meeting controls are connected.' };
    }
    if (input.session_id !== undefined && input.session_id !== session.sessionId) throw new DocumentError('This meeting is not the current owner session.');
    return this.transport.status(session);
  }
}
