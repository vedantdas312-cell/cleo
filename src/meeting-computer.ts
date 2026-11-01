import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {MeetingBinding} from './meeting-session.ts';

export type DocumentFrame={imageB64:string;mimeType:'image/jpeg'};
export interface MeetingPresenter {
  prepare(binding:MeetingBinding,documentId:string,queries:string[],valid:()=>boolean):Promise<void>;
  frame(binding:MeetingBinding,valid:()=>boolean):Promise<DocumentFrame|undefined>;
  close(binding:MeetingBinding):Promise<void>;
}
type BrowserState={computer:string;document:string;query:string;ready:boolean;frame?:DocumentFrame;at:number};
const quote=(s:string)=>"'"+s.replace(/'/g,"'\\''")+"'";
// A separate, anonymous, read-only Google review browser per owner. Neither
// private notes nor Google OAuth credentials are ever sent to this computer.
export class MaritimeMeetingPresenter implements MeetingPresenter {
  private states=new Map<string,BrowserState>();
  private queues=new Map<string,Promise<unknown>>();
  private key:string;private request:typeof fetch;
  constructor(key:string,request:typeof fetch=fetch) {this.key=key;this.request=request;}
  private async api(path:string,body?:unknown,method=body===undefined?'GET':'POST') {
    const r=await this.request('https://api.maritime.sh/api/v1/computers'+path,{method,redirect:'error',signal:AbortSignal.timeout(45000),headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(!r.ok)throw new Error('Presentation computer unavailable.');return r.json();
  }
  private serial<T>(owner:string,fn:()=>Promise<T>):Promise<T> {
    const pending=(this.queues.get(owner)??Promise.resolve()).catch(()=>{}).then(fn);
    this.queues.set(owner,pending);void pending.finally(()=>{if(this.queues.get(owner)===pending)this.queues.delete(owner);}).catch(()=>{});return pending;
  }
  private async run(binding:MeetingBinding,state:BrowserState,action:string,queries?:string[]) {
    const payload={action,session:binding.sessionId,documentId:state.document,...(queries?{queries}: {})};
    const r=await this.api('/'+state.computer+'/exec',{command:'node --experimental-websocket /data/cleo-presenter.mjs '+quote(JSON.stringify(payload)),timeoutS:30});
    if(r.exitCode!==null&&r.exitCode!==0)throw new Error('Google review browser unavailable.');
    let result;try{result=JSON.parse(r.stdout);}catch{throw new Error('Google review browser did not confirm the view.');}
    if(action==='blank')return;
    const path='/data/cleo-frame-'+binding.sessionId+'.jpg';
    if(result.ready!==true||result.mimeType!=='image/jpeg'||result.path!==path)throw new Error('Invalid public document frame.');
    const image=await this.request('https://api.maritime.sh/api/v1/computers/'+state.computer+'/files?path='+encodeURIComponent(path),{redirect:'error',headers:{Authorization:'Bearer '+this.key},signal:AbortSignal.timeout(10000)});
    if(!image.ok)throw new Error('Public document frame unavailable.');const bytes=Buffer.from(await image.arrayBuffer());
    if(bytes.length>3000000||bytes[0]!==0xff||bytes[1]!==0xd8)throw new Error('Invalid public document image.');
    state.frame={imageB64:bytes.toString('base64'),mimeType:'image/jpeg'};state.at=Date.now();
  }
  async prepare(binding:MeetingBinding,documentId:string,queries:string[],valid:()=>boolean) {
    return this.serial(binding.owner,async()=>{
      if(!valid())throw new Error('Sharing stopped.');
      let state=this.states.get(binding.sessionId);
      if(!state) {
        const created=await this.api('',{externalUserId:'cleo-presenter-'+createHash('sha256').update(binding.owner).digest('hex').slice(0,32),name:'Cleo document presenter',os:'linux'});
        if(!/^[\w-]{1,100}$/.test(created.id??''))throw new Error('Invalid presentation computer.');
        state={computer:created.id,document:documentId,query:'',ready:false,at:0};this.states.set(binding.sessionId,state);
        const r=await this.request('https://api.maritime.sh/api/v1/computers/'+state.computer+'/files?path=/data/cleo-presenter.mjs',{method:'PUT',redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/octet-stream'},body:await readFile(new URL('./meeting-browser.mjs',import.meta.url),'utf8')});
        if(!r.ok)throw new Error('Presentation browser setup failed.');
      }
      if(!valid())throw new Error('Sharing stopped.');
      if(!state.ready||state.document!==documentId) {state.ready=false;state.document=documentId;state.query='';await this.run(binding,state,'open');}
      const query=JSON.stringify(queries);
      if(queries.length&&state.query!==query) {state.ready=false;await this.run(binding,state,'locate',queries);state.query=query;}
      if(!valid()){state.ready=false;throw new Error('Sharing stopped.');}
      state.ready=true;
    });
  }
  async frame(binding:MeetingBinding,valid:()=>boolean) {
    return this.serial(binding.owner,async()=>{
      const state=this.states.get(binding.sessionId);if(!state?.ready||!valid())return undefined;
      if(Date.now()-state.at>1200)await this.run(binding,state,'frame');
      return valid()&&state.ready?state.frame:undefined;
    });
  }
  async close(binding:MeetingBinding) {
    const current=this.states.get(binding.sessionId);if(current)current.ready=false;
    await this.serial(binding.owner,async()=>{
      const state=this.states.get(binding.sessionId);if(!state)return;
      this.states.delete(binding.sessionId);
      if([...this.states.values()].some(other=>other.computer===state.computer))return;
      try{await this.run(binding,state,'blank');}finally{await this.api('/'+state.computer+'/sessions/close',{});}
    });
  }
}
