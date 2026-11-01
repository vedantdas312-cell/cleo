// Desktop credential covers the paired user's context and requested Meet links.
// It cannot invoke redlining, retrieve source files, or select another user's identity.
export class DesktopContextClient {
  constructor(base, token, fetchImpl=fetch) {
    const url=new URL(base);
    if ((url.protocol!=='https:' && !(url.protocol==='http:' && url.hostname==='127.0.0.1')) || url.username || url.password || url.search || url.hash || url.pathname!=='/') throw new Error('Context server must be an HTTPS origin or local loopback.');
    if (!token || token.length<32) throw new Error('Missing desktop pairing token.');
    this.base=url.origin;this.token=token;this.fetch=fetchImpl;
  }
  async request(action,input={}) {
    const response=await this.fetch(`${this.base}/desktop/${action}`, {method:'POST',headers:{'Content-Type':'application/json','x-cleo-desktop-key':this.token},
      body:JSON.stringify({input}),redirect:'error',signal:AbortSignal.timeout(action === 'meeting' ? 45000 : 8000)});
    if(!response.ok)throw new Error('Shared contract context is unavailable.');
    return response.json();
  }
  createMeeting(request_id) { return this.request('meeting',{request_id}); }
  list() { return this.request('list'); }
  recall(_owner,source,query='',before) { return this.request('recall',{source_id:source,query,before}); }
  async byDocument(_owner,id) { return (await this.request('resolve',{document_id:id})).source_id; }
  append(_owner,source,event) { return this.request('remember',{source_id:source,events:[event]}); }
  async sync() { return 'handled_by_server'; }
}
