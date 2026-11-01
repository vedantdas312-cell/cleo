import { newContextEvent } from './matter-context.ts';
export class VoiceContext {
  constructor(context, owner) { this.context=context; this.owner=owner; this.source=null; this.pending=[]; }
  createMeeting(id) { return this.context.createMeeting ? this.context.createMeeting(id) : {status:'not_configured'}; }
  list() { return this.context.list(this.owner); }
  async open(source, query='') {
    const result = await this.context.recall(this.owner,source,query);
    this.source=source;
    // Unbound speech is deliberately not assigned to a contract retroactively.
    return result;
  }
  async fromScreen(_snapshot) {
    // OCR can contain a quoted URL or malicious link inside a contract. It is not
    // authenticated browser-location metadata and must never silently bind a matter.
    if (this.source) return this.recall('');
    return {status:'not_bound',instruction:'Use list_contracts and confirm the contract with the user before open_contract_context, or resolve a Google Doc link the user explicitly identifies. Screen OCR is not proof of document identity.'};
  }
  async openGoogleDoc(url, query='') {
    const parsed=new URL(url);
    const match=parsed.pathname.match(/^\/document\/d\/([\w-]+)(?:\/|$)/);
    if(parsed.protocol!=='https:' || parsed.hostname!=='docs.google.com' || parsed.username || parsed.password || !match) return {error:'Use the exact Google Doc link you want to discuss.'};
    const source=await this.context.byDocument(this.owner,match[1]);
    if(!source) { this.source=null; return {error:'This Google Doc is not a verified export for the paired user.'}; }
    return this.open(source,query);
  }
  async recall(query, before) {
    if (!this.source) return {error:'Select the same contract first.'};
    return this.context.recall(this.owner,this.source,query,before);
  }
  async remember(text, id) {
    if (!this.source) return;
    const source=this.source;
    const event=newContextEvent(text);
    if (id) event.id=id;
    await this.context.append(this.owner,source,event);
    // Persistence is immediate. Indexing never blocks speech or local recall.
    this.pending.push(this.context.sync(this.owner,source).catch(()=>{}));
    this.pending=this.pending.slice(-8);
  }
}
