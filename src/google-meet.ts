import { DatabaseSync } from 'node:sqlite';
import { DocumentError } from './docx.ts';

// Durable request IDs prevent duplicate spaces after an uncertain external write.
export class GoogleMeet {
  db: DatabaseSync;
  token: () => Promise<string>; fetchImpl: typeof fetch;
  constructor(path: string, token: () => Promise<string>, fetchImpl: typeof fetch = fetch) {
    this.token=token; this.fetchImpl=fetchImpl;
    this.db = new DatabaseSync(path);
    this.db.exec('CREATE TABLE IF NOT EXISTS meeting_requests (owner TEXT, id TEXT, result TEXT, PRIMARY KEY(owner,id))');
  }
  async create(owner: string, input: { request_id?: string }) {
    if (!input || typeof input.request_id !== 'string' || !/^[\w-]{1,180}$/.test(input.request_id)) throw new DocumentError('Provide a stable meeting request_id; reuse it for retries.');
    const id = input.request_id;
    const previous = this.db.prepare('SELECT result FROM meeting_requests WHERE owner=? AND id=?').get(owner,id);
    if (previous) return JSON.parse(String(previous.result));
    let token: string;
    try { token = await this.token(); } catch { return {status:'not_configured',instruction:'Connect Google Meet before creating a meeting.'}; }
    const unknown = {status:'needs_inspection',instruction:'Meeting creation may have reached Google. Do not automatically retry with a new request ID.'};
    const claim = this.db.prepare('INSERT OR IGNORE INTO meeting_requests VALUES (?,?,?)').run(owner,id,JSON.stringify(unknown));
    if (!claim.changes) return JSON.parse(String(this.db.prepare('SELECT result FROM meeting_requests WHERE owner=? AND id=?').get(owner,id)!.result));
    const request = async (path: string, body?: unknown) => {
      const response = await this.fetchImpl('https://meet.googleapis.com/v2/'+path, {method:body ? 'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body ? {body:JSON.stringify(body)} : {})});
      if (!response.ok) throw new Error('Meet request failed.');
      return response.json();
    };
    try {
      const created = await request('spaces',{config:{accessType:'OPEN',entryPointAccess:'ALL'}});
      if (!/^spaces\/[\w-]+$/.test(created.name ?? '')) throw new Error('Invalid space.');
      const verified = await request(created.name);
      if (verified.name !== created.name || !/^https:\/\/meet\.google\.com\/[a-z]+-[a-z]+-[a-z]+$/.test(verified.meetingUri ?? '') || verified.config?.accessType !== 'OPEN') throw new Error('Meeting not verified.');
      const result = {status:'created',url:verified.meetingUri,access:'anyone_with_link',scheduled:false,invitations_sent:false,
        instruction:'Return this exact Google Meet link. Anyone with the link can join without knocking. No calendar event, invitations, recording or Cleo attendance was created.'};
      this.db.prepare('UPDATE meeting_requests SET result=? WHERE owner=? AND id=?').run(JSON.stringify(result),owner,id);
      return result;
    } catch { return unknown; }
  }
  close() { this.db.close(); }
}
