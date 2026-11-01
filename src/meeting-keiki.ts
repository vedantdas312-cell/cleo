import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { DocumentError } from './docx.ts';
import { parseMeetingCommand, type MeetingSession, type OwnerMeetingEvent } from './meeting-session.ts';

export const meetingCommandToken = (session: Pick<MeetingSession,'sessionId'>) => createHash('sha256').update(session.sessionId).digest('hex').slice(0,12);
export function meetingCommandHelp(session: Pick<MeetingSession,'sessionId'>) {
  const token=meetingCommandToken(session);
  return `Text “speak #${token}” to let me discuss and negotiate proposals, or “share screen #${token}” to show only the contract. These are separate permissions. Text “quiet”, “stop sharing” or “stop” to revoke them. Use “select r1 #${token}” to choose a saved redline. Other messages guide me privately. Nothing is accepted or signed.`;
}
// The legacy webhook key authenticates the whole platform envelope, including
// inboundText. A model may request this tool but cannot supply its command text.
export function verifiedKeikiToolEvent(body: any, agentId: string, line: string, owner: string, now = Date.now()): OwnerMeetingEvent {
  const context = body?.context, channel = context?.channel;
  // Keiki's shared Blooio line stamps gateway; its dedicated Photon line
  // stamps teamId. Both are provider fields outside model-supplied input.
  const providerLine = channel?.provider === 'blooio' ? channel.gateway : channel?.teamId;
  if (context?.agentId !== agentId || context.internal === true || !channel || typeof channel !== 'object' ||
    !['sms','imessage'].includes(channel.channel) || !['photon','blooio'].includes(channel.provider) ||
    channel.isDirect !== true || providerLine !== line || channel.userId !== context.phone ||
    typeof channel.messageId !== 'string' || !/^[\w:.-]{1,200}$/.test(channel.messageId) ||
    typeof channel.inboundText !== 'string' || !channel.inboundText.trim() || channel.inboundText.length > 6000) {
    throw new DocumentError('Meeting controls need a verified direct message from the paired owner.');
  }
  return { id: channel.messageId, owner, text: channel.inboundText, at: new Date(now).toISOString(), channel:'imessage', isDirect:true };
}
export type VerifiedMeetingIdentity = {owner:string;events:OwnerMeetingEvent[];grantNeedsSessionToken:boolean};
// Consumes only the official signed identity callback. Model tool input is deliberately not accepted.
export function verifyKeikiMeetingIdentity(input:{rawBody:string;timestamp:string;signature:string;secret:string;agentId:string;line:string;
  resolveOwner:(phone:string)=>string|undefined;sessionForOwner:(owner:string)=>MeetingSession|undefined;now?:number}):VerifiedMeetingIdentity {
  const now=input.now??Date.now(),instant=Number(input.timestamp)<1e12?Number(input.timestamp)*1000:Number(input.timestamp);
  if(input.secret.length<32||!/^\d+$/.test(input.timestamp)||!Number.isFinite(instant)||Math.abs(now-instant)>300000||!/^sha256=[a-f0-9]{64}$/.test(input.signature)||Buffer.byteLength(input.rawBody)>64000)throw new DocumentError('Invalid meeting identity signature.');
  const expected=createHmac('sha256',input.secret).update(`${input.timestamp}.${input.rawBody}`).digest();
  if(!timingSafeEqual(expected,Buffer.from(input.signature.slice(7),'hex')))throw new DocumentError('Invalid meeting identity signature.');
  let body:any;try{body=JSON.parse(input.rawBody);}catch{throw new DocumentError('Invalid meeting identity payload.');}
  if(body?.agent?.id!==input.agentId||body?.sender?.channel!=='photon'||body.sender.teamId!==input.line||body.sender.addressing?.isDm!==true
    ||typeof body.sender.userId!=='string'||body.internal===true||body.heldBack===true||body.silent===true)throw new DocumentError('Meeting controls require verified direct iMessage identity.');
  const owner=input.resolveOwner(body.sender.userId);
  if(!owner)throw new DocumentError('Meeting owner is not paired.');
  const session=input.sessionForOwner(owner);
  if(body.messages!==undefined&&(!Array.isArray(body.messages)||body.messages.length>10))throw new DocumentError('Invalid owner messages.');
  const events:OwnerMeetingEvent[]=[];let grantNeedsSessionToken=false;
  for(const message of body.messages??[]) {
    if(!message||typeof message.id!=='string'||!/^[\w:.-]{1,200}$/.test(message.id)||typeof message.text!=='string'||!message.text.trim()||message.text.length>6000||message.silent===true)throw new DocumentError('Stable provider message evidence is required.');
    const suffix=/\s+#([a-f0-9]{12})\s*$/i.exec(message.text);
    const text=suffix?message.text.slice(0,suffix.index):message.text;
    const action=parseMeetingCommand(text).action;
    if(['speak','share','select','approve'].includes(action)&&(!session||suffix?.[1].toLowerCase()!==meetingCommandToken(session))) {grantNeedsSessionToken=true;continue;}
    // Provider ID is stable across callback re-signing. Control keeps original text for dedupe.
    events.push({id:message.id,owner,text:message.text,at:new Date(instant).toISOString(),channel:'imessage',isDirect:true});
  }
  return {owner,events,grantNeedsSessionToken};
}
