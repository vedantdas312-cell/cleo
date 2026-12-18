import type { KeikiIdentity } from '../keiki-sender.ts';
import type { ToolRequest } from '../workflow.ts';

function isHandle(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 &&
    (/^\+[1-9]\d{7,14}$/.test(value) || /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+$/i.test(value));
}

// Only after Keiki authenticates the webhook. The result keys in-flight audio
// work, never account access or a delivery destination. Keiki sends in-thread.
export function voiceConversation(context: ToolRequest['context'], identity: KeikiIdentity): string | undefined {
  const ch = context?.channel;
  if (!identity.agentId || !identity.line || context?.agentId !== identity.agentId ||
      context.internal || context.preflight || context.heldBack || context.silent || !ch || typeof ch !== 'object' ||
      (ch.channel !== 'sms' && ch.channel !== 'imessage') || !isHandle(ch.userId) ||
      (ch.provider !== undefined && ch.provider !== 'photon' && ch.provider !== 'blooio') ||
      (ch.gateway !== undefined && ch.gateway !== identity.line) ||
      (ch.teamId !== undefined && ch.teamId !== identity.line)) return;

  const phone = context.phone;
  const pinned = ch.gateway === identity.line ||
    (ch.channel === 'imessage' && ch.provider === 'photon' && ch.teamId === identity.line);
  if (typeof phone === 'string' && phone.startsWith('imsg:chat:')) {
    if (pinned && ch.isDirect === false && /^imsg:chat:\S+$/.test(phone) &&
        typeof ch.channelId === 'string' && ch.channelId.trim()) return phone;
    return;
  }

  if (phone !== ch.userId || ch.channelId !== undefined ||
      (ch.isDirect !== undefined && ch.isDirect !== true)) return;
  // Resumed 1:1 turns can carry just { channel: 'sms', userId }. A live
  // message missing its expected line must not masquerade as this fallback.
  const resumed = ch.channel === 'sms' && Object.keys(ch).every(key => key === 'channel' || key === 'userId');
  if (pinned || resumed) return phone;
}
