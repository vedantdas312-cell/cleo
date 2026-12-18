import type { IncomingMessage } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DocumentError } from './docx.ts';
import type { Workflow, ToolRequest } from './workflow.ts';
import { verifiedKeikiSender } from './keiki-sender.ts';

export function verifyKeikiIdentity(input:{rawBody:string;timestamp:string;signature:string;secret:string;agentId:string;line:string;
  resolveOwner:(phone:string)=>string|undefined;now?:number}) {
  const now=input.now??Date.now(),instant=Number(input.timestamp)<1e12?Number(input.timestamp)*1000:Number(input.timestamp);
  if(input.secret.length<32||!/^\d+$/.test(input.timestamp)||!Number.isFinite(instant)||Math.abs(now-instant)>300000||!/^sha256=[a-f0-9]{64}$/.test(input.signature)||Buffer.byteLength(input.rawBody)>64000)throw new DocumentError('Invalid identity signature.');
  const expected=createHmac('sha256',input.secret).update(`${input.timestamp}.${input.rawBody}`).digest();
  if(!timingSafeEqual(expected,Buffer.from(input.signature.slice(7),'hex')))throw new DocumentError('Invalid identity signature.');
  let body:any;try{body=JSON.parse(input.rawBody);}catch{throw new DocumentError('Invalid identity payload.');}
  if(body?.agent?.id!==input.agentId||!['photon','blooio'].includes(body?.sender?.channel)||(body.sender.channel==='blooio'?body.sender.gateway:body.sender.teamId)!==input.line||body.sender.addressing?.isDm!==true
    ||typeof body.sender.userId!=='string'||body.internal===true||body.heldBack===true||body.silent===true)throw new DocumentError('Teya tools require verified direct iMessage identity.');
  const owner=input.resolveOwner(body.sender.userId);
  if(!owner)throw new DocumentError('Sender is not paired.');
  return {owner,phone:body.sender.userId};
}

export function verifySignedToolBody(raw:string,request:IncomingMessage,secret:string) {
  const timestamp=request.headers['x-keiki-timestamp'],signature=request.headers['x-keiki-signature'];
  if(secret.length<32||typeof timestamp!=='string'||!/^\d+$/.test(timestamp)||
    typeof signature!=='string'||!/^sha256=[a-f0-9]{64}$/.test(signature))return false;
  const instant=Number(timestamp)<1e12?Number(timestamp)*1000:Number(timestamp);
  if(!Number.isFinite(instant)||Math.abs(Date.now()-instant)>300000)return false;
  const expected=createHmac('sha256',secret).update(timestamp+'.'+raw).digest();
  return timingSafeEqual(expected,Buffer.from(signature.slice(7),'hex'));
}

export function authenticateKeikiTool(raw:string,request:IncomingMessage,body:ToolRequest,
  identity:{secret:string;agentId:string;line:string},workflow:Workflow){
    // Same documented signing algorithm as the identity callback. The unique
    // configured agent secret authenticates the sender; ChannelEnvelope is
    // platform-stamped, outside the model's input object.
    if(!identity.agentId||!identity.line||!verifySignedToolBody(raw,request,identity.secret))return false;
    try { verifiedKeikiSender(body,identity); workflow.owner(body); return true; } catch { return false; }
}

// This route creates anonymous hypothetical examples only. It never binds or
// looks up an account, and its signed payload cannot authorize another tool.
export function authenticateExample(raw:string,request:IncomingMessage,body:ToolRequest,
  identity:{secret:string;agentId:string;line:string}) {
  if(!verifySignedToolBody(raw,request,identity.secret))return false;
  return authenticateExampleSender(body,identity,true);
}

// Authentication is performed by the caller. Sparse envelopes are allowed only
// for this anonymous example tool after successful webhook authentication.
export function authenticateExampleSender(body:ToolRequest,identity:{agentId:string;line:string},allowSparse=false) {
  const c=body?.context as any,ch=c?.channel;
  if(!identity.agentId||!identity.line||c?.agentId!==identity.agentId||!ch||typeof ch!=='object'||
    c.preflight||c.internal||c.heldBack||c.silent||ch.isDirect===false||
    Object.hasOwn(ch,'channelId'))return false;
  // Inspect routing fields only. A direct chat can legitimately have a chatId.
  const routingKeys=['conversationId','conversationKey','chatId','chatKey','channelId','groupId','groupKey','gateway','teamId','userId'];
  const isGroup=(r:any)=>r&&typeof r==='object'&&(
    Object.hasOwn(r,'channelId')||Object.hasOwn(r,'groupId')||Object.hasOwn(r,'groupKey')||
    r.isGroup===true||r.isGroupChat===true||r.isDm===false||r.isDirect===false||
    routingKeys.some(k=>typeof r[k]==='string'&&/^imsg:chat:/i.test(r[k])));
  if(isGroup(ch)||isGroup(c)||isGroup(c.conversation)||isGroup(ch.addressing))return false;
  const handle=ch.userId;
  if(typeof handle!=='string'||handle!==c.phone||
    !(/^\+[1-9]\d{7,14}$/.test(handle)||/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+$/i.test(handle)))return false;
  if(ch.channel!=='sms'&&ch.channel!=='imessage')return false;
  const sparse=ch.channel==='sms'&&Object.keys(ch).every(k=>k==='channel'||k==='userId');
  if(sparse)return allowSparse;
  if(ch.isDirect!==true||ch.provider!==undefined&&!['photon','blooio'].includes(ch.provider)||
    ch.teamId!==undefined&&ch.teamId!==identity.line||
    ch.gateway!==undefined&&ch.gateway!==identity.line)return false;
  return ch.gateway===identity.line||ch.provider==='photon'&&ch.gateway===undefined&&ch.teamId===identity.line;
}
