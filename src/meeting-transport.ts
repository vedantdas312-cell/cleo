import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { Attendee, verifyAttendeeWebhook } from './attendee.ts';
import { MeetingSessions, type MeetingBinding, type MeetingLease, type OwnerMeetingEvent, type MeetingCommand, parseMeetingCommand } from './meeting-session.ts';
import { MeetingRealtime } from './meeting-realtime.ts';
import type { MeetingIntelligence } from './meeting-intelligence.ts';
import type {MeetingPresenter} from './meeting-computer.ts';
import {readableDiff} from './docx.ts';
import type {MeetingIntent,MeetingIntentInput} from './meeting-intent.ts';
import type {PrivateMessenger} from './meeting-coaching.ts';
import {DocumentError} from './docx.ts';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const freshToken = () => randomBytes(32).toString('base64url');
type Row = { session: string; binding: string; bot: string | null; state: string; audio_hash: string; events_hash: string };
type Transcript = { id: string; text: string; at: string };
type TransportOptions = {
  path: string; publicUrl: string; attendee: Attendee; openaiKey: string; webhookSecret?: string;
  onTranscript?: (binding: MeetingBinding, event: Transcript) => Promise<unknown>;
  applyControl?: (binding: MeetingBinding, event: OwnerMeetingEvent, interpreted?:MeetingCommand) => Promise<ReturnType<MeetingSessions['control']>>;
  Voice?: typeof MeetingRealtime; now?: () => number;
  intelligence?: Pick<MeetingIntelligence, 'reply'> & Partial<Pick<MeetingIntelligence,'remind'>>;
  presenter?:MeetingPresenter;
  intent?:MeetingIntent;
  messenger?:PrivateMessenger;
};

export class MeetingTransport {
  readonly sessions: MeetingSessions;
  private options: TransportOptions;
  private db: DatabaseSync;
  private sockets = new Map<string, WebSocket>();
  private voices = new Map<string, MeetingRealtime<MeetingLease>>();
  private shares = new Map<string, { binding: MeetingBinding; revision: number }>();
  private queues = new Map<string, Promise<void>>();
  private lastAudio = new Map<string, number>();
  private pendingVoice = new Set<string>();
  private waitingSpeech = new Map<string, {lease:MeetingLease;mode?:'conversation'|'walkthrough'}>();
  private negotiations = new Map<string, AbortController>();
  private replyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private spokenAt = new Map<string, number>();
  private expirations = new Map<string, ReturnType<typeof setTimeout>>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: 150_000, perMessageDeflate: false });
  private removeListener: () => void;
  private closed = false;
  private intents=new Map<string,{controller:AbortController;channel:'meeting'|'imessage'}>();
  private intentErrors=new Set<string>();
  private queuedRoom=new Map<string,Transcript>();
  private roomClock=new Map<string,number>();
  private roomSpeakers=new Map<string,Set<string>>();
  private roomActivityClock=new Map<string,number>();
  private roomWaiting=new Map<string,{revision:number;work:()=>Promise<unknown>}>();
  private walkthroughs=new Map<string,{revision:number;running:boolean}>();
  private reminders=new Map<string,AbortController>();
  private presentationErrors=new Set<string>();
  private presentationDiffs=new Map<string,ReturnType<typeof readableDiff>>();
  constructor(sessions: MeetingSessions, options: TransportOptions) {
    this.sessions = sessions; this.options = options;
    const url = new URL(options.publicUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Meeting transport needs a public HTTPS origin.');
    this.db = new DatabaseSync(options.path);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meeting_transport(session TEXT PRIMARY KEY,binding TEXT NOT NULL,bot TEXT,state TEXT NOT NULL,audio_hash TEXT NOT NULL UNIQUE,events_hash TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS meeting_provider_events(id TEXT PRIMARY KEY,session TEXT NOT NULL,fingerprint TEXT NOT NULL);`);
    this.removeListener = sessions.onRevoke(binding => {
      this.cancel(binding);
      void this.reconcile(binding).catch(() => { /* Public gate is closed; provider state remains unconfirmed. */ });
    });
  }
  private row(session: string) { return this.db.prepare('SELECT * FROM meeting_transport WHERE session=?').get(session) as Row | undefined; }
  async requireJoinIntent(owner:string,meetingUrl:string,eventId:string) {
    if(!this.options.intent?.authorizeInvitation)return this.sessions.requireJoinIntent(owner,meetingUrl,eventId);
    const text=this.sessions.joinInvitation(owner,meetingUrl,eventId);
    let allowed:boolean;
    try{allowed=await this.options.intent.authorizeInvitation(text,meetingUrl,AbortSignal.timeout(15000));}
    catch{throw new DocumentError('Your direct message was verified, but meeting invitation understanding is unavailable. No join was attempted.');}
    if(!allowed)throw new DocumentError('Your direct message was verified, but it did not ask Cleo to join this meeting now.');
    // Re-check the original receipt after asynchronous interpretation.
    this.sessions.joinInvitation(owner,meetingUrl,eventId);
    return true;
  }
  private active(binding: MeetingBinding) {
    const session = this.sessions.get(binding);
    if (this.closed || session.status !== 'active' || session.expiresAt <= (this.options.now?.() ?? Date.now())) throw new Error('Meeting is closed.');
    return session;
  }
  private valid(lease: MeetingLease) { try { return !this.closed && this.sessions.assertLease(lease); } catch { return false; } }
  private callback(path: string, token: string) { return new URL(path + token, this.options.publicUrl).href; }
  private expireAtEnd(binding: MeetingBinding) {
    clearTimeout(this.expirations.get(binding.sessionId));
    const session = this.sessions.get(binding);
    const timer = setTimeout(() => {
      this.expirations.delete(binding.sessionId);
      if (!this.closed) this.sessions.end(binding);
    }, Math.max(0, session.expiresAt - (this.options.now?.() ?? Date.now())));
    timer.unref(); this.expirations.set(binding.sessionId,timer);
  }
  async join(binding: MeetingBinding) {
    const s = this.active(binding);
    const old = this.row(s.sessionId);
    if (old) return { status: old.state, session_id: s.sessionId, attendance_confirmed: ['joined_recording','joined_not_recording'].includes(old.state) };
    const audio = freshToken(), events = freshToken();
    // Claim before the external POST: lost responses never cause duplicate attendance.
    this.db.prepare('INSERT INTO meeting_transport VALUES(?,?,NULL,?,?,?)').run(s.sessionId, JSON.stringify(binding), 'join_pending', hash(audio), hash(events));
    try {
      const bot = await this.options.attendee.join({ meetingUrl: s.meetingUrl,
        audioUrl: this.callback('/meeting/audio/', audio).replace(/^https:/, 'wss:'),
        webhookUrl: this.callback('/meeting/events/', events), deduplicationKey: 'cleo-' + s.sessionId });
      this.db.prepare('UPDATE meeting_transport SET bot=?,state=? WHERE session=?').run(bot.id, bot.state, s.sessionId);
      try { this.active(binding); this.sessions.bindProvider(binding, bot.id); }
      catch { await this.options.attendee.leave(bot.id); return { status: 'leave_requested', session_id: s.sessionId, attendance_confirmed: false }; }
      this.expireAtEnd(binding);
      return { status: bot.state, session_id: s.sessionId, attendance_confirmed: false, speaking: false, sharing: false };
    } catch {
      this.db.prepare("UPDATE meeting_transport SET state='needs_inspection' WHERE session=?").run(s.sessionId);
      return { status: 'needs_inspection', session_id: s.sessionId, attendance_confirmed: false,
        instruction: 'Attendance is uncertain. Reuse this session; do not create another bot automatically.' };
    }
  }
  status(binding: MeetingBinding) {
    const s = this.sessions.get(binding), row = this.row(s.sessionId);
    return { session_id: s.sessionId, status: s.status, provider_status: row?.state ?? 'not_started',
      speaking_permitted: s.speak, sharing_permitted: s.share, audio_connected: this.sockets.has(s.sessionId),
      screen_share: this.sharesHas(s.sessionId) ? 'requested' : 'off_or_unconfirmed',
      presentation:s.googleDocumentId&&this.options.presenter?'google_doc':'saved_contract_view',
      presentation_status:this.presentationErrors.has(s.sessionId)?'unavailable':this.sharesHas(s.sessionId)?'ready_for_provider':'off_or_preparing',
      natural_language_controls:!!this.options.intent,room_voice_controls:!!this.options.intent,
      request_understanding:this.intentErrors.has(s.sessionId)?'unavailable':this.intents.has(s.sessionId)?'processing':'ready',
      walkthrough:this.walkthroughs.has(s.sessionId)?'running_or_waiting_for_audio':'off' };
  }
  private sharesHas(id: string) { return [...this.shares.values()].some(v => v.binding.sessionId === id); }
  async control(binding: MeetingBinding, event: OwnerMeetingEvent) {
    const parsed=parseMeetingCommand(event.text),atoms=parsed.actions??[parsed];
    // Explicit stop requests have a deterministic fast path; arbitrary wording
    // uses the Realtime interpreter. Every new private message cancels old work.
    const immediate=this.options.intent?(atoms.every(a=>['quiet','stop_share','stop'].includes(a.action))?parsed:{action:'note' as const}):undefined;
    let result = this.options.applyControl ? await this.options.applyControl(binding, event,immediate) : this.sessions.control(binding, event,immediate);
    if (result.status === 'duplicate') return { ...this.status(binding), control_status: 'duplicate' };
    if(this.options.intent&&immediate?.action==='note') {
      const revision=result.session.revision,controller=new AbortController();this.intents.set(binding.sessionId,{controller,channel:'imessage'});
      try {
        const intent=await this.options.intent.resolve(this.intentInput(binding,event.text,'imessage'),controller.signal);
        if(controller.signal.aborted||this.sessions.get(binding).revision!==revision)return {...this.status(binding),control_status:'superseded'};
        result=this.sessions.resolveControl(binding,revision,intent.command);
        this.intentErrors.delete(binding.sessionId);
      }catch{if(controller.signal.aborted)return {...this.status(binding),control_status:'superseded'};this.intentErrors.add(binding.sessionId);return {...this.status(binding),action:'note' as const,understanding:'unavailable',instruction:'The message remains private. Its requested actions were not confirmed.'};}
      finally{if(this.intents.get(binding.sessionId)?.controller===controller){this.intents.delete(binding.sessionId);const queued=this.queuedRoom.get(binding.sessionId);this.queuedRoom.delete(binding.sessionId);if(queued&&this.freshRoomEvent(binding,Date.parse(queued.at)))void this.roomRequest(binding,queued).catch(()=>{});}}
    }
    return this.finishControl(binding,result);
  }
  private intentInput(binding:MeetingBinding,text:string,channel:'imessage'|'meeting'):MeetingIntentInput {
    const session=this.sessions.get(binding),view=this.sessions.publicView(binding);
    return {text,channel,speaking:session.speak,sharing:session.share,selectedRedlineId:view.selectedRedlineId,redlines:view.redlines,recentPublicTurns:this.sessions.recentTranscript(binding)};
  }
  private async finishControl(binding:MeetingBinding,result:Extract<ReturnType<MeetingSessions['control']>,{status:'applied'}>) {
    const actions=result.actions;
    let privateReminder:string|undefined;
    if(actions.includes('remind')&&result.session.status==='active') {
      const controller=new AbortController();this.reminders.set(binding.sessionId,controller);
      try { privateReminder=this.options.intelligence?.remind?await this.options.intelligence.remind(binding,controller.signal):'Private reminder is unavailable right now.'; }
      catch {privateReminder='Private reminder was interrupted or unavailable. Nothing was spoken aloud.';}
      finally {if(this.reminders.get(binding.sessionId)===controller)this.reminders.delete(binding.sessionId);}
    }
    // Revocation above is synchronous. Provider operations continue without delaying
    // the identity callback (which may be retried by the messaging provider).
    if(actions.includes('walkthrough')&&result.session.speak) {
      this.walkthroughs.set(binding.sessionId,{revision:result.session.revision,running:false});
      this.afterRoomTurn(binding,()=>this.walkthrough(binding));
    } else if (result.session.speak && actions.some(a=>['speak','explain','select','next','previous'].includes(a))) {
      this.afterRoomTurn(binding,async()=>{
        await this.queues.get(binding.sessionId);
        if(this.sessions.get(binding).revision!==result.session.revision)return;
        if(actions.includes('explain')&&this.options.intelligence)await this.respond(binding,'walkthrough');
        else if(actions.includes('speak')&&this.options.intelligence&&this.sessions.recentTranscript(binding).length)await this.respond(binding);
        else await this.speak(binding);
      });
    }
    return { action: result.action, actions, ...(privateReminder?{private_reminder:privateReminder,reminder_audience:'owner_imessage_only'}:{}), ...this.status(binding) };
  }
  private async walkthrough(binding:MeetingBinding) {
    const id=binding.sessionId,run=this.walkthroughs.get(id);
    if(!run||run.running||!this.sockets.has(id))return;
    run.running=true;
    const valid=()=>!this.closed&&this.walkthroughs.get(id)===run&&this.sessions.get(binding).speak&&this.sessions.get(binding).revision===run.revision;
    try {
      await this.queues.get(id);
      const view=this.sessions.publicView(binding),start=Math.max(0,view.redlines.findIndex(r=>r.id===view.selectedRedlineId));
      for(const redline of view.redlines.slice(start)) {
        if(!valid())break;
        this.sessions.advanceWalkthrough(binding,run.revision,redline.id);
        if(this.sessions.get(binding).share) {await this.preparePresentation(binding,valid);if(!valid())break;}
        const controller=new AbortController();this.negotiations.set(id,controller);
        try {
          const speech=this.options.intelligence?await this.options.intelligence.reply(binding,controller.signal,'walkthrough'):this.sessions.publicSpeech(binding);
          if(!speech||!valid()||!await this.speak(binding,speech))break;
        }finally{if(this.negotiations.get(id)===controller)this.negotiations.delete(id);}
      }
    } finally {if(this.walkthroughs.get(id)===run)this.walkthroughs.delete(id);}
  }
  private cancel(binding: MeetingBinding) {
    this.roomWaiting.delete(binding.sessionId);
    this.intents.get(binding.sessionId)?.controller.abort();
    this.walkthroughs.delete(binding.sessionId);
    this.reminders.get(binding.sessionId)?.abort();
    this.negotiations.get(binding.sessionId)?.abort();
    clearTimeout(this.replyTimers.get(binding.sessionId)); this.replyTimers.delete(binding.sessionId);
    this.waitingSpeech.delete(binding.sessionId);
    this.voices.get(binding.sessionId)?.cancel();
    for (const [token, share] of this.shares) if (share.binding.sessionId === binding.sessionId) this.shares.delete(token);
  }
  private reconcile(binding: MeetingBinding): Promise<void> {
    const previous = this.queues.get(binding.sessionId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const row = this.row(binding.sessionId); if (!row?.bot || this.closed) return;
      const s = this.sessions.get(binding);
      if (s.status === 'ended' || s.expiresAt <= (this.options.now?.() ?? Date.now())) {
        await this.options.presenter?.close(binding).catch(()=>{});
        this.voices.get(s.sessionId)?.close(); this.voices.delete(s.sessionId);
        this.sockets.get(s.sessionId)?.close();
        await Promise.allSettled([this.options.attendee.share(row.bot, '')]);
        await this.options.attendee.leave(row.bot);
        this.db.prepare("UPDATE meeting_transport SET state='leave_requested' WHERE session=?").run(s.sessionId); return;
      }
      // Always remove the old provider surface before opening a new revision.
      await this.options.attendee.share(row.bot, '');
      if (this.closed) return;
      if (!s.share) {await this.options.presenter?.close(binding).catch(()=>{});return;}
      const stillGranted=()=>{try{const current=this.sessions.lease(binding,'share');return !this.closed&&current.revision===s.revision;}catch{return false;}};
      if(!stillGranted())return;
      // Waking a computer can exceed a short output lease. Recheck the same
      // owner grant throughout preparation, then lease the ready public output.
      await this.preparePresentation(binding,stillGranted);
      if(!stillGranted())return;
      const lease=this.sessions.lease(binding,'share');
      const token = freshToken();
      this.shares.set(hash(token), { binding, revision: lease.revision });
      try {
        await this.options.attendee.share(row.bot, new URL('/meeting/presentation#' + token, this.options.publicUrl).href);
        if (!this.valid(lease)) { this.shares.delete(hash(token)); await this.options.attendee.share(row.bot, ''); }
      } catch (error) { this.shares.delete(hash(token)); throw error; }
    });
    this.queues.set(binding.sessionId, current);
    void current.finally(() => { if (this.queues.get(binding.sessionId) === current) this.queues.delete(binding.sessionId); }).catch(() => {});
    return current;
  }
  private async preparePresentation(binding:MeetingBinding,valid:()=>boolean) {
    const s=this.sessions.get(binding);if(!s.googleDocumentId||!this.options.presenter)return;
    const view=this.sessions.publicView(binding),selected=view.redlines.find(r=>r.id===view.selectedRedlineId);
    try {
      const queries=[...new Set([selected?.original,selected?.replacement].filter((v):v is string=>!!v).map(v=>v.replace(/\s+/g,' ').trim().slice(0,200)))];
      await this.options.presenter.prepare(binding,s.googleDocumentId,queries,valid);
      this.presentationErrors.delete(binding.sessionId);
    } catch {this.presentationErrors.add(binding.sessionId);throw new Error('Google document presentation unavailable.');}
  }
  async presentationFrame(token:string) {
    const entry=this.shares.get(hash(token));if(!entry||!this.options.presenter)return undefined;
    const valid=()=>!!this.presentation(token)&&this.shares.get(hash(token))===entry;
    try{const frame=await this.options.presenter.frame(entry.binding,valid);return valid()?frame:undefined;}catch{return undefined;}
  }
  presentation(token: string) {
    const entry = this.shares.get(hash(token));
    if (!entry) return undefined;
    try {
      const lease = this.sessions.lease(entry.binding, 'share');
      if (lease.revision !== entry.revision || !this.valid(lease)) return undefined;
      const view = this.sessions.publicView(entry.binding);
      const selected=view.redlines.find(r=>r.id===view.selectedRedlineId);
      const diffKey=entry.binding.sessionId+':'+selected?.id;
      if(selected&&!this.presentationDiffs.has(diffKey))this.presentationDiffs.set(diffKey,readableDiff(selected.original,selected.replacement));
      return { active: true, selectedRedlineId: view.selectedRedlineId, mode:this.sessions.get(entry.binding).googleDocumentId&&this.options.presenter?'google_doc':'contract',
        selectedDiff:selected?this.presentationDiffs.get(diffKey):null,
        document: { title: view.title, paragraphs:view.paragraphs,redlines:view.redlines } };
    } catch { return undefined; }
  }
  async speak(binding: MeetingBinding, prepared?: {text:string;lease:MeetingLease}) {
    const id = binding.sessionId;
    if (this.pendingVoice.has(id)) return false;
    const speech = prepared ?? (this.sessions.publicView(binding).selectedRedlineId ? this.sessions.publicSpeech(binding) :
      {text:'I can help explain this contract and discuss possible wording. Any alternatives are proposals for discussion and remain subject to approval.',lease:this.sessions.lease(binding,'speak')});
    if (!this.sockets.has(id)) { this.waitingSpeech.set(id, {lease:speech.lease}); return false; }
    this.pendingVoice.add(id);
    try {
      let voice = this.voices.get(id);
      if (!voice) {
        const Voice = this.options.Voice ?? MeetingRealtime;
        voice = new Voice<MeetingLease>({ apiKey: this.options.openaiKey, valid: lease => {
          if (!this.valid(lease)) return false;
          // Renew only a still-valid lease for the SAME grant, while processing
          // a live audio batch. Expired or revoked work can never be resurrected.
          if (lease.expiresAt - (this.options.now?.() ?? Date.now()) < 10000) {
            const next = this.sessions.lease(lease, 'speak');
            if (next.revision !== lease.revision) return false;
            lease.expiresAt = next.expiresAt;
          }
          return true;
        },
          onClose: () => { if (this.voices.get(id) === voice) this.voices.delete(id); },
          send: packet => {
            const socket = this.sockets.get(id);
            if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1920) return false;
            socket.send(JSON.stringify(packet)); return true;
          } });
        this.voices.set(id, voice);
        try { await voice.connect(); } catch { voice.close(); this.voices.delete(id); return false; }
      }
      const played = await voice.speak(speech.text, speech.lease);
      this.spokenAt.set(id, this.options.now?.() ?? Date.now());
      if (played) this.sessions.recordPublicSpeech(binding, speech.text);
      return played;
    } finally { this.pendingVoice.delete(id); }
  }
  private scheduleReply(binding: MeetingBinding) {
    if (!this.options.intelligence || !this.sessions.get(binding).speak || this.walkthroughs.has(binding.sessionId)||this.intents.has(binding.sessionId)) return;
    clearTimeout(this.replyTimers.get(binding.sessionId));
    this.negotiations.get(binding.sessionId)?.abort();
    const timer = setTimeout(() => {
      this.replyTimers.delete(binding.sessionId);
      void this.respond(binding).catch(() => {});
    }, 1200);
    timer.unref(); this.replyTimers.set(binding.sessionId,timer);
  }
  private afterRoomTurn(binding:MeetingBinding,work:()=>Promise<unknown>) {
    if(this.roomSpeakers.get(binding.sessionId)?.size){this.roomWaiting.set(binding.sessionId,{revision:this.sessions.get(binding).revision,work});return;}
    void work().catch(()=>{});
  }
  async respond(binding: MeetingBinding, mode:'conversation'|'walkthrough'='conversation') {
    if (!this.options.intelligence || this.closed || !this.sessions.get(binding).speak) return false;
    if(this.roomSpeakers.get(binding.sessionId)?.size){this.afterRoomTurn(binding,()=>this.respond(binding,mode));return false;}
    if(!this.sockets.has(binding.sessionId)){this.waitingSpeech.set(binding.sessionId,{lease:this.sessions.lease(binding,'speak'),mode});return false;}
    if (this.pendingVoice.has(binding.sessionId)) { this.scheduleReply(binding); return false; }
    const controller = new AbortController();
    this.negotiations.get(binding.sessionId)?.abort(); this.negotiations.set(binding.sessionId,controller);
    try {
      const speech = await this.options.intelligence.reply(binding,controller.signal,mode);
      if (!speech || controller.signal.aborted || !this.valid(speech.lease)) return false;
      return await this.speak(binding,speech);
    } finally { if(this.negotiations.get(binding.sessionId)===controller)this.negotiations.delete(binding.sessionId); }
  }
  attach(server: Server) {
    server.on('upgrade', (request, socket, head) => {
      let row: Row | undefined;
      try {
        const url = new URL(request.url ?? '/', this.options.publicUrl);
        const token = /^\/meeting\/audio\/([\w-]{43})$/.exec(url.pathname)?.[1];
        if (!token || request.headers.origin || url.search || this.closed) throw new Error('Unauthorized');
        row = this.db.prepare('SELECT * FROM meeting_transport WHERE audio_hash=?').get(hash(token)) as Row | undefined;
        if (!row?.bot) throw new Error('Not bound');
        this.active(JSON.parse(row.binding));
      } catch { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
      const bound = row!;
      this.wss.handleUpgrade(request, socket, head, ws => {
        this.sockets.get(bound.session)?.close(); this.voices.get(bound.session)?.cancel();
        this.sockets.set(bound.session, ws);
        const waiting = this.waitingSpeech.get(bound.session);
        this.waitingSpeech.delete(bound.session);
        if (waiting && this.valid(waiting.lease)) this.afterRoomTurn(waiting.lease,()=>waiting.mode?this.respond(waiting.lease,waiting.mode):this.speak(waiting.lease));
        if(this.walkthroughs.has(bound.session))this.afterRoomTurn(JSON.parse(bound.binding),()=>this.walkthrough(JSON.parse(bound.binding)));
        ws.on('error', () => { /* Do not log provider payloads or access URLs. */ });
        ws.on('close', () => {
          if (this.sockets.get(bound.session) !== ws) return;
          this.sockets.delete(bound.session); this.voices.get(bound.session)?.close(); this.voices.delete(bound.session);
        });
        ws.on('message', (raw, binary) => {
          try {
            if (binary || this.sockets.get(bound.session) !== ws) throw new Error('Invalid audio');
            this.active(JSON.parse(bound.binding));
            const event = JSON.parse(raw.toString());
            if (event.bot_id !== bound.bot || event.trigger !== 'realtime_audio.mixed' || event.data?.sample_rate !== 24000 ||
              typeof event.data.chunk !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(event.data.chunk)) throw new Error('Invalid audio');
            const timestamp = event.data.timestamp_ms;
            if (!Number.isFinite(timestamp) || timestamp <= (this.lastAudio.get(bound.session) ?? -1)) return;
            const bytes = Buffer.from(event.data.chunk, 'base64');
            if (!bytes.length || bytes.length > 96000 || bytes.length % 2) throw new Error('Invalid audio');
            this.lastAudio.set(bound.session, timestamp);
            this.voices.get(bound.session)?.receiveAudio(bytes);
          } catch { ws.close(1008, 'Invalid meeting stream'); }
        });
      });
    });
  }
  async webhook(token: string, payload: Record<string, any>, signature?: unknown) {
    const row = this.db.prepare('SELECT * FROM meeting_transport WHERE events_hash=?').get(hash(token)) as Row | undefined;
    if (!row?.bot || payload.bot_id !== row.bot || (this.options.webhookSecret && !verifyAttendeeWebhook(payload, signature, this.options.webhookSecret))) return false;
    const binding: MeetingBinding = JSON.parse(row.binding);
    if (typeof payload.idempotency_key !== 'string' || !/^[\w-]{1,200}$/.test(payload.idempotency_key)) return false;
    const fingerprint = hash(JSON.stringify(payload));
    const old = this.db.prepare('SELECT session,fingerprint FROM meeting_provider_events WHERE id=?').get(payload.idempotency_key);
    if (old) return old.session === row.session && old.fingerprint === fingerprint;
    if (!['bot.state_change','transcript.update','participant_events.speech_start_stop','participant_events.join_leave'].includes(payload.trigger)) return false;
    this.db.prepare('INSERT INTO meeting_provider_events VALUES(?,?,?)').run(payload.idempotency_key, row.session, fingerprint);
    if (payload.trigger === 'bot.state_change') {
      const state = payload.data?.new_state;
      if (typeof state !== 'string' || !/^[a-z_]{1,60}$/.test(state)) return false;
      this.db.prepare('UPDATE meeting_transport SET state=? WHERE session=?').run(state, row.session);
      if (['ended','fatal_error','post_processing'].includes(state)) this.sessions.end(binding);
      else if (['joined_recording','joined_not_recording'].includes(state) && this.sessions.get(binding).share) {
        void this.reconcile(binding).catch(() => {});
      }
    } else if(['participant_events.speech_start_stop','participant_events.join_leave'].includes(payload.trigger)) {
      const data=payload.data,participant=data?.participant_uuid,key=binding.sessionId+':'+participant;
      if(this.options.intent&&['speech_start','speech_stop','leave'].includes(data?.event_type)&&typeof participant==='string'&&participant&&this.freshRoomEvent(binding,data.timestamp_ms,false)&&data.timestamp_ms>=(this.roomActivityClock.get(key)??0)) {
        this.roomActivityClock.set(key,data.timestamp_ms);
        const speakers=this.roomSpeakers.get(binding.sessionId)??new Set<string>();this.roomSpeakers.set(binding.sessionId,speakers);
        if(data.event_type==='speech_start'){speakers.add(participant);this.interruptRoom(binding);}
        else {
          speakers.delete(participant);
          if(!speakers.size){const waiting=this.roomWaiting.get(binding.sessionId);this.roomWaiting.delete(binding.sessionId);if(waiting&&this.sessions.get(binding).revision===waiting.revision)this.afterRoomTurn(binding,waiting.work);}
        }
      }
    } else {
      const text = payload.data?.transcription?.transcript;
      if (typeof text !== 'string' || !text.trim() || text.length > 6000) return false;
      try { this.active(binding); } catch { return true; }
      // Captions may contain our own voice. Never let those start a feedback loop.
      const speaker = payload.data?.participant;
      if (speaker?.is_bot === true || /^cleo$/i.test(String(payload.data?.speaker_name ?? speaker?.full_name ?? speaker?.name ?? ''))) return true;
      const normalize = (value:string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
      const normalized = normalize(text);
      if (normalized && this.sessions.publicUtterances(binding).some(speech=>normalize(speech).includes(normalized))) return true;
      if(this.options.intent) {
        if(!this.freshRoomEvent(binding,payload.data.timestamp_ms)||typeof payload.data.speaker_uuid!=='string'||!payload.data.speaker_uuid)return true;
        this.roomClock.set(binding.sessionId,payload.data.timestamp_ms);
        this.interruptRoom(binding);
        const event={id:payload.idempotency_key,text,at:new Date(payload.data.timestamp_ms).toISOString()};
        this.sessions.transcript(binding,event);
        void this.roomRequest(binding,event).catch(()=>{});
        return true;
      }
      if (this.pendingVoice.has(binding.sessionId) || (this.options.now?.() ?? Date.now()) - (this.spokenAt.get(binding.sessionId) ?? 0) < 1500) return true;
      const event = { id: payload.idempotency_key, text, at: new Date(this.options.now?.() ?? Date.now()).toISOString() };
      // Persist before scheduling public reasoning. Coaching uses the same event
      // and owns notice dedupe, independent of the public permission.
      this.sessions.transcript(binding,event);
      this.scheduleReply(binding);
      // Acknowledge provider promptly; coaching owns durable delivery deduplication.
      void this.options.onTranscript?.(binding, event).catch(() => {});
    }
    return true;
  }
  private freshRoomEvent(binding:MeetingBinding,at:unknown,caption=true) {
    try{const s=this.active(binding),now=this.options.now?.()??Date.now();return typeof at==='number'&&Number.isFinite(at)&&at>=s.createdAt&&at>=now-30000&&at<=now+5000&&(!caption||at>=(this.roomClock.get(binding.sessionId)??0))&&(!caption||at>=this.sessions.lastOwnerControlAt(binding));}catch{return false;}
  }
  private interruptRoom(binding:MeetingBinding) {
    if(this.intents.get(binding.sessionId)?.channel==='imessage')return;
    if(this.pendingVoice.has(binding.sessionId)||this.negotiations.has(binding.sessionId)||this.walkthroughs.has(binding.sessionId)||this.intents.has(binding.sessionId))this.sessions.interruptSpeech(binding);
  }
  private async roomRequest(binding:MeetingBinding,event:Transcript) {
    if(!this.options.intent)return;
    if(this.intents.get(binding.sessionId)?.channel==='imessage'){this.queuedRoom.set(binding.sessionId,event);return;}
    const revision=this.sessions.get(binding).revision,controller=new AbortController();
    this.intents.set(binding.sessionId,{controller,channel:'meeting'});
    try {
      const intent=await this.options.intent.resolve(this.intentInput(binding,event.text,'meeting'),controller.signal);
      if(controller.signal.aborted||this.closed||this.sessions.get(binding).revision!==revision)return;
      this.intentErrors.delete(binding.sessionId);
      if(intent.addressed&&intent.command.action!=='note') {
        if(this.intents.get(binding.sessionId)?.controller===controller)this.intents.delete(binding.sessionId);
        const result=this.sessions.resolveControl(binding,revision,intent.command);
        const response=await this.finishControl(binding,result);
        if(response.private_reminder&&this.options.messenger&&this.sessions.get(binding).revision===result.session.revision&&this.sessions.get(binding).status==='active') {
          const id='reminder-'+hash(event.id);if(this.sessions.claimDelivery(binding,id)) {
            const delivery=await this.options.messenger.send({owner:binding.owner,text:'Private meeting reminder: '+response.private_reminder});
            this.sessions.deliveryStatus(binding,id,delivery.status);
          }
        }
      } else {
        if(this.intents.get(binding.sessionId)?.controller===controller)this.intents.delete(binding.sessionId);
        this.scheduleReply(binding);
        void this.options.onTranscript?.(binding,event).catch(()=>{});
      }
    }catch{if(!controller.signal.aborted&&!this.closed)this.intentErrors.add(binding.sessionId);}
    finally{if(this.intents.get(binding.sessionId)?.controller===controller)this.intents.delete(binding.sessionId);}
  }
  async recover() {
    // Restart invalidates public permissions. Remove any remote presentation left over.
    for (const row of this.db.prepare('SELECT * FROM meeting_transport WHERE bot IS NOT NULL').all() as Row[]) {
      if (['ended','fatal_error','leave_requested'].includes(row.state)) continue;
      try { const binding = JSON.parse(row.binding); this.expireAtEnd(binding); await this.reconcile(binding); } catch { /* Status remains unconfirmed; no grants restored. */ }
    }
  }
  async close() {
    this.closed = true; this.removeListener(); this.shares.clear();
    for(const {controller} of this.intents.values())controller.abort();this.intents.clear();this.queuedRoom.clear();this.roomWaiting.clear();this.roomSpeakers.clear();
    this.presentationDiffs.clear();
    this.walkthroughs.clear();for(const controller of this.reminders.values())controller.abort();
    for (const timer of this.expirations.values()) clearTimeout(timer);
    for (const timer of this.replyTimers.values()) clearTimeout(timer);
    for (const controller of this.negotiations.values()) controller.abort();
    for (const voice of this.voices.values()) voice.close();
    for (const socket of this.sockets.values()) socket.close();
    this.wss.close();
    await Promise.allSettled([...this.queues.values()]);
    await Promise.allSettled((this.db.prepare('SELECT * FROM meeting_transport WHERE bot IS NOT NULL').all() as Row[])
      .filter(row => !['ended','fatal_error','leave_requested'].includes(row.state)).map(async row => {
        await this.options.presenter?.close(JSON.parse(row.binding)).catch(()=>{});
        await this.options.attendee.share(row.bot!, '');
        await this.options.attendee.leave(row.bot!);
      }));
    this.db.close();
  }
}
