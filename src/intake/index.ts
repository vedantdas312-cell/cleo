import type { Pool } from 'pg';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Access, audit, ensure, hash, Problem, schema, transaction, uuid, visible, type Session } from './access.ts';
import { chunkSize, key, secureOrigin } from './storage.ts';
import { Uploads, type Hooks } from './uploads.ts';
import { provision } from './workspace.ts';
import type { Coordinator } from '../handoff/index.ts';
import { listGenerated } from './matter-files.ts';
import { page } from './page.ts';

export type { Hooks, Receipt } from './uploads.ts';

const sessionName = '__Host-cleo-intake';
function cookie(value: string) {
  return sessionName + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + (value ? 7200 : 0);
}
function json(res: ServerResponse, data: unknown, status = 200) {
  const text = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}
// Progress is a client-facing DTO. Keep internal routing and provider fields out even
// if a hook accidentally includes a receipt, a session or a credential in its result.
function progressView(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    if (/-----BEGIN .*PRIVATE KEY-----|Bearer\s|https?:\/\/[^\s]*googleapis\.com|[\w.+-]+@[\w.-]+\.gserviceaccount\.com/i.test(value)) return null;
    return value;
  }
  if (Array.isArray(value)) return value.map(v => progressView(v,depth+1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([field]) =>
      !/^owner(_?id)?$|phone|pass(word)?$|secret|token|key$|credential|cookie|session|invitation|drive|authorization|^url$|__proto__|constructor/i.test(field))
      .map(([field,v]) => [field,progressView(v,depth+1)]));
  }
  return typeof value === 'boolean' || typeof value === 'number' ? value : null;
}
async function read(req: IncomingMessage, limit: number) {
  ensure(!req.headers['content-encoding'],415);
  ensure(Number(req.headers['content-length'] ?? 0) <= limit,413);
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    length += chunk.length;
    ensure(length <= limit,413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function input(req: IncomingMessage): Promise<Record<string, unknown>> {
  ensure(req.headers['content-type']?.split(';')[0] === 'application/json',415);
  const bytes = await read(req,16 * 1024);
  let value;
  try { value = JSON.parse(bytes.toString()); } catch { throw new Problem(400); }
  ensure(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

export class Intake {
  private pool: Pool;
  private hooks: Hooks;
  private env: NodeJS.ProcessEnv;
  private access: Access;
  private uploads: Uploads;

  private handoff?:Coordinator;
  private preferences?:(s:Session,b:Record<string,unknown>)=>Promise<unknown>;
  constructor(pool: Pool, hooks: Hooks, env: NodeJS.ProcessEnv,handoff?:Coordinator,preferences?:Intake['preferences']) {
    this.handoff=handoff;this.preferences=preferences;
    this.pool = pool;
    this.hooks = hooks;
    this.env = env;
    this.access = new Access(pool,env);
    this.uploads = new Uploads(pool,hooks,env);
  }
  async migrate(): Promise<void> { await this.pool.query(schema); }

  async invite(owner: string, matterId: string): Promise<string> {
    ensure(owner && matterId);
    key(this.env);
    secureOrigin(this.env.PUBLIC_URL);
    const room = await provision(this.pool,this.uploads.vault,owner,matterId);
    return transaction(this.pool,async db => {
      ensure((await db.query('SELECT 1 FROM intake_rooms WHERE id=$1 AND owner=$2 AND matter=$3 AND provisioned FOR UPDATE',
        [room.id,owner,matterId])).rowCount,503);
      await this.access.invalidate(db,room.id);
      return (await this.access.issue(db,room.id,owner)).url;
    });
  }

  async revoke(owner: string, matterId: string): Promise<void> {
    await transaction(this.pool,async db => {
      const room = (await db.query('SELECT id FROM intake_rooms WHERE owner=$1 AND matter=$2 FOR UPDATE',[owner,matterId])).rows[0];
      ensure(room,404);
      await this.access.invalidate(db,room.id);
    });
  }

  async download(owner: string, matterId: string, driveId: string): Promise<ReadableStream<Uint8Array>> {
    return this.uploads.download(owner,matterId,driveId);
  }

  private async status(s: Session) {
    const files = (await this.pool.query(`SELECT id,name,size,position,created,sha256, revision IS NULL AS unfinished,
      CASE WHEN stage='checking' AND deadline<now() THEN 'retry' ELSE stage END AS stage
      FROM intake_receipts WHERE room=$1 AND stage<>'discarded' AND
      (($2::uuid[] IS NULL AND NOT $3::boolean) OR (stage='received' AND ($4::boolean OR id=ANY($2)))) ORDER BY created`,[s.room,s.files,!!s.profile,s.whole])).rows;
    const common = { context: s.id, files, generated:await listGenerated(this.pool,s), expires: s.expires };
    if (s.profile) return { ...common, recipient: visible(s.profile) };
    const grants = (await this.pool.query(`SELECT id,profile->>'name' AS name,profile->>'organization' AS organization,
      expires,revoked,files,whole FROM intake_passes WHERE room=$1 AND profile IS NOT NULL ORDER BY expires DESC`,[s.room])).rows;
    const events = (await this.pool.query(`SELECT a.event,a.happened,a.target,p.profile->>'name' AS name
      FROM intake_audit a JOIN intake_passes p ON p.id=a.pass WHERE p.room=$1 AND
      (p.profile IS NOT NULL OR a.event IN ('approved','approved_matter','done')) ORDER BY a.seq DESC LIMIT 50`,[s.room])).rows;
    // The status hook supplies the authenticated client's public progress summary only.
    const progress = await this.hooks.status(s.owner,s.matter).catch(() => null);
    return { ...common, preferences:!!this.preferences,handoff:await this.handoff?.view(s), lawyers: this.access.lawyers(s.owner), grants, events, progress: progressView(progress) };
  }

  private async route(req: IncomingMessage, res: ServerResponse, url: URL) {
    const nonce = randomBytes(18).toString('base64');
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Cross-Origin-Opener-Policy','same-origin');
    res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; media-src blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
    ensure(!url.search,400);
    if (req.method === 'GET' && ['/intake','/intake/'].includes(url.pathname)) {
      res.writeHead(200,{ 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page(nonce));
      return;
    }
    ensure(req.method === 'POST',405);
    ensure(req.headers.origin === secureOrigin(this.env.PUBLIC_URL),403);
    const action = url.pathname.substring('/intake/'.length);
    if (action === 'challenge' || action === 'verify') {
      const data = await input(req);
      if (action === 'challenge') await this.access.challenge(data.token,(owner,code,lawyer) => this.hooks.sendCode(owner,code,lawyer));
      else res.setHeader('Set-Cookie',cookie(await this.access.verify(data.token,data.code)));
      return json(res,{ ok: true });
    }
    const token = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(sessionName + '='))?.slice(sessionName.length + 1);
    const s = await this.access.authenticate(token);
    if (action === 'status') return json(res,await this.status(s));
    ensure(req.headers['x-intake-context'] === s.id,403);
    if (action === 'chunk') {
      ensure(!s.profile,403);
      ensure(req.headers['content-type'] === 'application/octet-stream',415);
      const id = uuid(req.headers['x-file']);
      const position = Number(req.headers['x-position']);
      return json(res,await this.uploads.chunk(s,id,position,await read(req,chunkSize)));
    }
    const body = await input(req);
    if (action === 'logout') {
      await this.pool.query('UPDATE intake_passes SET session_hash=NULL WHERE id=$1 AND session_hash=$2',[s.id,hash(token!)]);
      res.setHeader('Set-Cookie',cookie(''));
      return json(res,{ ok: true });
    }
    if (action === 'file') {
      const file = await this.uploads.shared(s,body.id);
      try {
        ensure((await this.access.authenticate(token)).id === s.id,403);
        await audit(this.pool,s.id,'download_started',file.id);
      } catch (error) {
        await file.stream.cancel();
        throw error;
      }
      res.writeHead(200,{ 'Content-Type': 'application/octet-stream','Content-Length': file.size,
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/'/g,'%27') });
      await pipeline(file.stream,res);
      await audit(this.pool,s.id,'download_completed',file.id);
      return;
    }
    ensure(!s.profile,403);
    switch (action) {
      case 'begin': return json(res,await this.uploads.begin(s,body));
      case 'resume': return json(res,await this.uploads.resume(s,uuid(body.id)));
      case 'finish': await this.uploads.finish(s,uuid(body.id)); break;
      case 'discard': await this.uploads.discard(s,uuid(body.id)); break;
      case 'done': await this.uploads.done(s); break;
      case 'preferences': ensure(this.preferences,404);return json(res,await this.preferences(s,body));
      case 'verify_email': ensure(this.handoff,404);return json(res,await this.handoff.verify(s,body.email));
      case 'confirm_intro': ensure(this.handoff,404);return json(res,await this.handoff.authorize(s,body));
      case 'save_answer':
      case 'send_answer': ensure(this.handoff,404);return json(res,await this.handoff.answer(s.owner,s.matter,body,action==='send_answer'));
      case 'approve': ensure(body.whole!==true,403);return json(res,await this.access.approve(s,body));
      case 'revoke': await transaction(this.pool,db => this.access.invalidate(db,s.room,uuid(body.id))); break;
      default: throw new Problem(404);
    }
    json(res,{ ok: true });
  }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== '/intake' && !url.pathname.startsWith('/intake/')) return false;
    try { await this.route(req,res,url); }
    catch (error) {
      if (res.headersSent) res.destroy();
      else json(res,{ error: 'Request could not be completed.' },error instanceof Problem ? error.status : 503);
    }
    return true;
  }
}
