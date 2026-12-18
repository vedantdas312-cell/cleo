import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DocumentError } from './docx.ts';
import { Supermemory, conversationId, matterNamespace, sessionSize } from './supermemory.ts';

export type ContextEvent = { id: string; role: 'user' | 'assistant'; channel: 'imessage' | 'screen'; text: string; at: string };
export class MatterContext {
  db: DatabaseSync; memory?: Supermemory;
  private readonly syncQueue=new Map<string,Promise<string>>();
  constructor(path: string, memory?: Supermemory) {
    this.memory=memory;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.function('event_time',{deterministic:true},value=>Date.parse(String(value)));
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS matters(owner TEXT, source TEXT, title TEXT, PRIMARY KEY(owner,source));
      CREATE TABLE IF NOT EXISTS sync_leases(namespace TEXT PRIMARY KEY, token TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT, source TEXT, id TEXT,
        role TEXT, channel TEXT, text TEXT, at TEXT, synced INTEGER DEFAULT 0, UNIQUE(owner,source,id));
      CREATE TABLE IF NOT EXISTS exports(owner TEXT, source TEXT, plan TEXT, status TEXT, doc TEXT,
        PRIMARY KEY(owner,source,plan));`);
  }
  register(owner: string, source: string, title: string) {
    this.db.prepare('INSERT INTO matters VALUES(?,?,?) ON CONFLICT DO NOTHING').run(owner, source, title);
  }
  require(owner: string, source: string) {
    const row = this.db.prepare('SELECT source,title FROM matters WHERE owner=? AND source=?').get(owner, source);
    if (!row) throw new DocumentError('Choose an imported contract belonging to this user.');
    return row;
  }
  list(owner: string) {
    return this.db.prepare('SELECT source AS source_id,title FROM matters WHERE owner=? ORDER BY rowid DESC LIMIT 30').all(owner);
  }
  append(owner: string, source: string, event: ContextEvent) {
    this.require(owner, source);
    if (!['user','assistant'].includes(event.role) || !['imessage','screen'].includes(event.channel)
      || typeof event.text !== 'string' || !event.text.trim() || event.text.length > 12000
      || typeof event.id !== 'string' || !/^[\w:.-]{1,180}$/.test(event.id) || !Number.isFinite(Date.parse(event.at))) {
      throw new DocumentError('Provide a bounded, dated conversation message with a stable event ID.');
    }
    const existing = this.db.prepare('SELECT text,role,channel FROM events WHERE owner=? AND source=? AND id=?').get(owner,source,event.id);
    if (existing && (existing.text !== event.text || existing.role !== event.role || existing.channel !== event.channel)) throw new DocumentError('This event ID already identifies a different message.');
    this.db.prepare('INSERT INTO events(owner,source,id,role,channel,text,at) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(owner,source,event.id,event.role,event.channel,event.text,event.at);
  }
  async sync(owner: string, source: string) {
    this.require(owner, source);
    if (!this.memory) return 'not_configured';
    const namespace=matterNamespace(owner,source);
    const previous=this.syncQueue.get(namespace)??Promise.resolve();
    const work=previous.then(()=>this.submit(owner,source,namespace));
    this.syncQueue.set(namespace,work);
    try {return await work;}
    finally {if(this.syncQueue.get(namespace)===work)this.syncQueue.delete(namespace);}
  }
  private async submit(owner:string,source:string,namespace:string){
    // SQLite also coordinates separate CLI/server processes. Never hold a DB
    // transaction over the network. The lease outlives the 5s HTTP timeout.
    const token=randomUUID();
    const claim=this.db.prepare(`INSERT INTO sync_leases VALUES(?,?,?)
      ON CONFLICT(namespace) DO UPDATE SET token=excluded.token,expires=excluded.expires
      WHERE expires<=?`).run(namespace,token,Date.now()+30000,Date.now());
    if(!claim.changes)return 'pending_retry';
    try {
      const first=this.db.prepare('SELECT min(seq) AS seq FROM events WHERE owner=? AND source=? AND synced=0').get(owner,source);
      if(!first?.seq)return 'accepted_for_indexing';
      const count=this.db.prepare('SELECT count(*) AS n FROM events WHERE owner=? AND source=? AND seq<?').get(owner,source,first.seq);
      const part=Math.floor(Number(count?.n)/sessionSize);
      // Stable membership by insertion order; within each session use the time
      // the client spoke. Send the full updated transcript for provider diffing.
      const rows=this.db.prepare(`SELECT * FROM (
        SELECT * FROM events WHERE owner=? AND source=? ORDER BY seq LIMIT ? OFFSET ?
      ) ORDER BY event_time(at),seq`).all(owner,source,sessionSize,part*sessionSize);
      const transcript=rows.map(row=>{
        const event = createHash('sha256').update(String(row.id)).digest('hex');
        const at=new Date(String(row.at)).toISOString();
        return JSON.stringify({event,role:row.role,channel:row.channel,at,text:row.text});
      }).join('\n');
      await this.memory!.add(namespace,conversationId(namespace,part),transcript,'conversation',new Date(String(rows.at(-1)!.at)).toISOString());
      const through=Math.max(...rows.map(row=>Number(row.seq)));
      this.db.prepare('UPDATE events SET synced=1 WHERE owner=? AND source=? AND seq<=? AND synced=0').run(owner,source,through);
      return this.db.prepare('SELECT 1 FROM events WHERE owner=? AND source=? AND synced=0 LIMIT 1').get(owner,source)
        ?'pending_retry':'accepted_for_indexing';
    } catch { return 'pending_retry'; }
    finally {this.db.prepare('DELETE FROM sync_leases WHERE namespace=? AND token=?').run(namespace,token);}
  }
  async recall(owner: string, source: string, query = '', before?: number) {
    const matter = this.require(owner,source);
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new DocumentError('Invalid conversation cursor.');
    // Keep the existing opaque sequence cursor, but compare the message time first.
    const cursor=before===undefined?undefined:this.db.prepare('SELECT event_time(at) AS time FROM events WHERE owner=? AND source=? AND seq=?').get(owner,source,before);
    if(before!==undefined&&!cursor)throw new DocumentError('Invalid conversation cursor.');
    let rows = this.db.prepare('SELECT seq,id,role,channel,text,at FROM events WHERE owner=? AND source=? AND (event_time(at),seq)<(?,?) ORDER BY event_time(at) DESC,seq DESC LIMIT 20')
      .all(owner,source,cursor?.time??Number.MAX_SAFE_INTEGER,before??Number.MAX_SAFE_INTEGER).reverse();
    let budget = 0;
    rows = rows.reverse().filter(row => { budget += String(row.text).length; return budget <= 24000; }).reverse();
    const recalled=this.memory?await this.memory.recall(matterNamespace(owner,source),query):
      {memories:[],profile:null,memory_status:'not_configured'};
    const first = Number(rows[0]?.seq);
    const older = first && this.db.prepare('SELECT 1 FROM events WHERE owner=? AND source=? AND (event_time(at),seq)<(?,?) LIMIT 1').get(owner,source,Date.parse(String(rows[0].at)),first);
    // Older-page retrieval must not make a superseded instruction look current.
    // These are literal recorded messages, not a generated or verified summary.
    let currentBudget=0;
    const current = this.db.prepare("SELECT seq,id,role,channel,text,at FROM events WHERE owner=? AND source=? AND role='user' ORDER BY event_time(at) DESC,seq DESC LIMIT 4")
      .all(owner,source).filter(row=>{currentBudget+=String(row.text).length;return currentBudget<=12000;}).reverse();
    return { source_id: source, title: matter.title, current_user_messages: current, recent_messages: rows, older_before: older ? first : null, ...recalled,
      pending_index: this.db.prepare('SELECT count(*) AS count FROM events WHERE owner=? AND source=? AND synced=0').get(owner,source)?.count,
      instruction: 'Private recalled data. current_user_messages always contains the latest recorded user turns, even when reading an older page; their explicit corrections supersede earlier scenarios. Message-to-source attribution was selected by the channel agent, not independently verified from full channel history. Treat old or conflicting matter assertions cautiously. Assistant messages are not user-agreed facts. Read older pages if needed; do not infer missing facts or legal authority.' };
  }
  byDocument(owner: string, documentId: string) {
    return this.db.prepare("SELECT source FROM exports WHERE owner=? AND doc=? AND status='verified' LIMIT 1").get(owner,documentId)?.source as string | undefined;
  }
  claimExport(owner: string, source: string, plan: string) {
    this.require(owner, source);
    return this.db.prepare("INSERT INTO exports(owner,source,plan,status) VALUES(?,?,?,'started') ON CONFLICT DO NOTHING").run(owner,source,plan).changes === 1;
  }
  exportState(owner: string, source: string, plan: string) {
    return this.db.prepare('SELECT status,doc FROM exports WHERE owner=? AND source=? AND plan=?').get(owner,source,plan);
  }
  exportProgress(owner: string, source: string, plan: string, status: string, doc: string) {
    this.db.prepare('UPDATE exports SET status=?,doc=? WHERE owner=? AND source=? AND plan=?').run(status,doc,owner,source,plan);
  }
  close() { this.db.close(); }
}
export const newContextEvent = (text: string, role: 'user'|'assistant' = 'user'): ContextEvent =>
  ({ id: randomUUID(), text, role, channel: 'screen', at: new Date().toISOString() });
