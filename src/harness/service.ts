import { z } from 'zod';
import { sha256 } from '../docx.ts';
import type { DraftSkillCaller } from '../draft-skill-gate.ts';
import type { History } from '../handoff/history.ts';
import { matterNamespace, type Supermemory } from '../supermemory.ts';
import { HarnessLedger, type HarnessJob } from './ledger.ts';
import { compose, originals, type Dependencies } from './compose.ts';
import { intake, foundations, type RecordOfWork, type Scope } from './plan.ts';
import type { Send } from './transport.ts';

const id=z.string().regex(/^[a-f0-9]{64}$/);
const handoff=z.strictObject({workflow:z.literal('legal-v1'),work_id:id.optional(),source_id:id.optional(),draft_id:id.optional()});
type Options=Dependencies & {ledger:HarnessLedger; history:Pick<History,'latest'>; send:Send;
  memory?:Pick<Supermemory,'add'|'recall'>; waitMs?:number};
const lease=15*60_000;
const stopped={status:'unverified',instruction:'Do not draft, send or claim completion. Confirm the current private request and exact work or source ID.'};
type Question=NonNullable<Scope['question']>;
type Offer=(question:Question)=>boolean;

export class LegalHarness {
  private readonly options:Options;
  private running=new Map<string,{controller:AbortController;revision:number}>();
  private timer?:NodeJS.Timeout;
  private polling=false;

  constructor(options:Options){this.options=options;}
  async start(){
    await this.options.ledger.init();
    this.timer=setInterval(()=>{void this.poll().catch(()=>console.warn('Legal queue unavailable.'));},1500);
    this.timer.unref();
  }
  stop(){
    clearInterval(this.timer);
    for(const entry of this.running.values())entry.controller.abort();
  }
  async poll(){
    if(this.polling||this.running.size>=2)return;
    this.polling=true;
    try{
      const job=await this.options.ledger.claim(lease);
      if(job)await this.execute(job);
    }finally{this.polling=false;}
  }

  async submit(caller:DraftSkillCaller,input:unknown,stamped?:string){
    const parsed=handoff.safeParse(input);
    if(!caller.messageId||!parsed.success)return stopped;
    const {work_id,source_id,draft_id}=parsed.data;
    const {owner,messageId}=caller;
    if(source_id&&draft_id)return stopped;
    const {ledger,history,store}=this.options;
    const latest=await history.latest(owner).catch(()=>undefined);
    if(!latest||latest.id!==messageId||!latest.text?.trim()||latest.text.length>12000||
      (stamped!==undefined&&stamped!==latest.text))return stopped;
    const matter=work_id??sha256(JSON.stringify(['work',owner,messageId]));
    if(source_id&&!await store.getSource(source_id,owner))return stopped;
    if(draft_id&&!await store.getDraft(draft_id,owner))return stopped;
    const queued={status:'queued',work_id:matter,instruction:'Work is recorded. Keep work_id for follow-ups. No promises about completion or delivery. Never create or resend a file yourself.'};
    for(let attempt=0;attempt<3;attempt++){
      const current=await ledger.read(owner,matter);
      if(work_id&&!current.revision)return stopped;
      const prior=current.state as RecordOfWork;
      if(prior.turns?.some(turn=>turn.id===messageId))return {...queued,status:'recorded'};
      if(current.revision&&(!work_id||Date.parse(prior.turns.at(-1)!.createdAt)>=Date.parse(latest.createdAt)))return stopped;
      const state:RecordOfWork={...prior,caller,results:prior.results??[],turns:[...(prior.turns??[]),
        {id:latest.id,text:latest.text,createdAt:latest.createdAt}],questionStatus:undefined,blocked:undefined,
        ...(source_id||draft_id?{sourceId:source_id,draftId:draft_id}:{})};
      const status=await ledger.update(owner,matter,messageId,current.revision,state,{kind:'legal',payload:{}},current.stateVersion);
      if(status==='stale')continue;
      if(status==='duplicate')return {...queued,status:'recorded'};
      const active=this.running.get(matter);
      if(active&&active.revision<=current.revision)active.controller.abort();
      if(this.running.size>=2)return queued;
      const job=await ledger.claim(lease,owner,matter);
      if(!job)return queued;
      if(job.revision!==current.revision+1){void this.background(job);return queued;}
      // Return the question through the invoking worker when intake is fast.
      // After the deadline only the durable sender can ask it.
      return new Promise<Record<string,unknown>>(resolve=>{
        let waiting=true;
        const finish=()=>{waiting=false;clearTimeout(timer);resolve(queued);};
        const timer=setTimeout(finish,this.options.waitMs??12000);
        const offer:Offer=q=>{
          if(!waiting)return false;
          waiting=false;clearTimeout(timer);
          resolve({status:'clarify',work_id:matter,question:q.text,choices:q.choices,
            instruction:'Ask once here. For distinct choices use ask_question if available on this line. Otherwise number the options and accept free text. Pass the next reply with work_id.'});
          return true;
        };
        void this.background(job,offer).finally(finish);
      });
    }
    return stopped;
  }
  private async background(job:HarnessJob,offer?:Offer){
    try{await this.execute(job,offer);}catch{console.warn('Legal queue unavailable.');}
  }

  private async execute(job:HarnessJob,offer?:Offer){
    const {matter,revision,owner}=job;
    const {ledger,store,write,library,memory,send}=this.options;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(lease-30000)]);
    this.running.set(matter,{controller,revision});
    try{
      const current=await ledger.read(owner,matter);
      if(current.revision!==revision)return;
      const state=current.state as RecordOfWork;
      const messageId=state.caller.messageId!;
      const save=async()=>{
        signal.throwIfAborted();
        if(!await ledger.save(job,state))throw Error('Superseded.');
      };
      const namespace=matterNamespace(owner,matter);
      const turn=state.turns.at(-1)!;
      const recall=memory?.recall(namespace,turn.text).catch(()=>undefined);
      const sources=await originals(store,owner,state);
      if(state.planned!==revision){
        const hints=await Promise.race([recall,new Promise<undefined>(resolve=>setTimeout(()=>resolve(undefined),250).unref())]);
        state.scope=await intake(write,library,state,sources,hints,signal);
        state.planned=revision;
        await save();
        void memory?.add(namespace,sha256(namespace+messageId),JSON.stringify(turn),'conversation',turn.createdAt)
          .catch(()=>console.warn('Legal memory sync unavailable.'));
      }
      const {question,tasks}=state.scope!;
      const dispatch=async(key:string,output:Parameters<Send>[3])=>{
        signal.throwIfAborted();
        const result=await ledger.deliver(job,key,s=>send(owner,messageId,key,output,AbortSignal.any([signal,s])));
        if(result==='stale')throw Error('Superseded.');
        return result==='sent'?'accepted' as const:'unknown' as const;
      };
      if(question&&!state.questionStatus){
        const text=[question.text,...question.choices.map((c,i)=>(i+1)+'. '+c),
          ...(question.choices.length?['Reply with a number or in your own words.']:[])].join('\n');
        let offered=false;
        const outcome=await ledger.deliver(job,'question',async s=>{
          if(offer?.(question)){offered=true;return;}
          await send(owner,messageId,'question',{text},AbortSignal.any([signal,s]));
        });
        state.questionStatus=offered?'offered':outcome==='sent'?'accepted':'unknown';
        await save();
      }
      const active=tasks.filter(t=>t.action==='prepare');
      const groups=Map.groupBy(active,t=>t.group);
      state.blocked=[];
      for(const [group,items] of groups){
        const pending=items.filter(t=>!state.results.some(r=>r.key===t.key&&r.revision===revision));
        if(!pending.length)continue;
        signal.throwIfAborted();
        const bundle=await compose(this.options,state,items,sources,signal).catch(()=>undefined);
        if(!bundle){state.blocked.push(group);continue;}
        for(const t of pending){
          const product=bundle.products.find(p=>p.key===t.key)!;
          const file=bundle.files.get(t.key);
          const previous=state.results.find(r=>r.key===t.key);
          const version=(previous?.version??(state.draftId?1:0))+1;
          const entry:RecordOfWork['results'][number]={key:t.key,revision,version,draftId:file?.id,
            answer:product.answer,working:!!t.gaps.length,status:t.delivery==='hold'?'private':'ready',
            skills:[...new Set([...foundations,...bundle.skills])]};
          state.results=[...state.results.filter(r=>r.key!==t.key),entry];
          await save();
          if(t.delivery==='hold')continue;
          entry.status=await dispatch('result-'+t.key,{text:product.answer??product.summary!,
            ...(file?{bytes:file.bytes,filename:'Teya-'+t.key+'-v'+version+'.docx'}:{})});
          await save();
          if(entry.status==='unknown'){state.blocked.push(group);break;}
        }
      }
      if(state.blocked.length)console.warn('Legal group blocked pending review.');
      await ledger.finish(job,state);
    }catch{
      if(!controller.signal.aborted)await ledger.retry(job,Math.min(job.attempt*5000,30000));
    }finally{
      if(this.running.get(matter)?.controller===controller)this.running.delete(matter);
    }
  }
}
