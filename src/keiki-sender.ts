import { DocumentError } from './docx.ts';

export type KeikiIdentity = { agentId: string; line: string };
export type Sender = { owner: string; phone: string; agentId: string; line: string };

// Call only AFTER authenticating the complete Keiki webhook. These fields are
// platform-stamped context, never model arguments or a phone in message text.
export function verifiedKeikiSender(body: any, identity: KeikiIdentity): string {
  const context = body?.context, channel = context?.channel;
  // Keiki workers can omit provider and identify the destination by gateway.
  // Never infer a line from the message, or accept contradictory routing fields.
  const pinnedGateway = channel?.gateway === identity.line;
  const legacyPhoton = channel?.provider === 'photon' && channel.gateway === undefined
    && channel.teamId === identity.line;
  if (context?.agentId !== identity.agentId || context.internal || !channel || typeof channel !== 'object'
    || !['sms', 'imessage'].includes(channel.channel)
    || (channel.provider !== undefined && !['photon', 'blooio'].includes(channel.provider))
    || !identity.line || (!pinnedGateway && !legacyPhoton)
    || (channel.teamId !== undefined && channel.teamId !== identity.line)
    || channel.isDirect !== true || channel.userId !== context.phone
    || typeof context.phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(context.phone)) {
    throw new DocumentError('This tool requires a verified direct iMessage or SMS from this Teya conversation.');
  }
  return context.phone;
}
