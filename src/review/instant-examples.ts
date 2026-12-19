import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Narration } from '../speech/narration.ts';
import type { Ownership } from './ownership.ts';
import type { Board } from './board-script.ts';

const site = 'https://pages.teyalaw.com';
const lifetime = 15 * 60 * 1000;

// This store has no reference to a review, owner, identity or document.
export class InstantExamples {
  private entries = new Map<string, { data: Ownership; board?: Board; expires: number }>();
  private narration?: Narration;
  constructor(narration?: Narration) { this.narration = narration; }

  issue(data: Ownership, now: number, board?: Board) {
    if (this.entries.size >= 2000) throw Error('Example capacity reached.');
    const token = randomBytes(32).toString('base64url');
    const expires = now + lifetime;
    this.entries.set(token, { data, board, expires });
    setTimeout(() => this.entries.delete(token), Math.max(0, expires - Date.now())).unref();
    return {
      web_url: site + '/examples/' + token,
      access: 'instant' as const,
      delivery: 'front' as const,
      answer: `Your stake goes from ${data.before} to ${data.after}. You still own ${data.holding} of the ${data.existing + data.added} shares after the issue, assuming equal share rights and no new shares for you.`,
      instruction: 'Front agent: use ordinary reply to send web_url alone in this verified direct thread, then use answer without recalculating. No PIN, widget or attachment. Anyone with the link can view it for 15 minutes.',
    };
  }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
    res.setHeader('Cache-Control', 'private, no-store, no-transform');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const end = (status: number, body: string | Buffer = '', type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, {'Content-Type': type});
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    };
    const match = /^\/examples\/([\w-]{43})(\/narration)?$/.exec(url.pathname);
    if (!match || url.search || url.hash) return end(404);
    const [, token, audio] = match;
    const entry = this.entries.get(token);
    const expired = () => end(410, 'This example expired. Ask Teya for a fresh one.');
    if (!entry || entry.expires <= Date.now()) return expired();
    if (!audio) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return end(405);
      const {html,policy} = entry.board
        ? (await import('./board-view.ts')).renderBoard(entry.board,entry.expires)
        : (await import('./ownership-view.ts')).renderOwnership(entry.data, entry.expires);
      if (entry.expires <= Date.now()) return expired();
      res.setHeader('Content-Security-Policy', policy);
      return end(200, html, 'text/html; charset=utf-8');
    }
    return serveCue(req,res,this.narration,token,entry.expires,
      entry.board?.beats.map(beat=>beat.line) ?? entry.data.lines, site);
  }
}

// Called only after authorizing the corresponding example or unlocked session.
export async function serveCue(req: IncomingMessage,res: ServerResponse,narration: Narration|undefined,
  token:string,expires:number,lines:string[],origin:string) {
  const end = (status:number, body?:Buffer, type='text/plain') => {
    res.writeHead(status, {'Content-Type':type, 'Cache-Control':'private, no-store, no-transform',
      'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer'});
    res.end(body);
    return true;
  };
  if (req.method !== 'POST') return end(405);
  if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return end(403);
  let body = '';
  for await (const chunk of req) {
    if (body.length + chunk.length > 32) return end(413);
    body += chunk;
  }
  if (!/^\{"cue":[0-5]\}$/.test(body)) return end(400);
  if (expires <= Date.now()) return end(410);
  const cue: 0 | 1 | 2 | 3 | 4 | 5 = JSON.parse(body).cue;
  if (cue >= lines.length) return end(400);
  if (!narration) return end(503);
  try {
    const bytes = await narration.clip(token, expires, cue, lines[cue]);
    if (expires <= Date.now()) return end(410);
    return end(200, bytes, 'audio/wav');
  } catch (error) {
    const status = (error as {status?: number})?.status;
    return end(status === 429 || status === 410 ? status : 503);
  }
}
