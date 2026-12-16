import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {schema as intakeSchema} from '../src/intake/access.ts';
import {Ledger,schema} from '../src/review/ledger.ts';
import {Coordinator,card,profile} from '../src/handoff/index.ts';
import {reportSchema} from '../src/handoff/reports.ts';
import type {Mail} from '../src/handoff/mail.ts';
import {Intake} from '../src/intake/index.ts';
import {Review} from '../src/review/index.ts';
import {Runner} from '../src/review/runner.ts';

export async function setup(url='https://example.invalid'){
  const ns='bridge_'+randomUUID().replaceAll('-','');
  const pool=new Pool({connectionString:process.env.INTAKE_TEST_DATABASE_URL,options:'-c search_path='+ns});
  const close=async()=>{await pool.query('DROP SCHEMA '+ns+' CASCADE');await pool.end();};
  await pool.query('CREATE SCHEMA '+ns);
  const inbox='agent@example.test',owner='founder',room=randomUUID(),email='founder@example.com';
  const env={PUBLIC_URL:url,AGENTMAIL_INBOX_ID:inbox,AGENTMAIL_API_KEY:'synthetic',INTAKE_SECRET:'a'.repeat(48),
    INTAKE_VERIFIED_LAWYERS_JSON:JSON.stringify([profile])};
  const db=new Ledger(pool);
  const sent:{subject:string;text:string;to:string[];cc?:string[];reply_all?:boolean}[]=[],notices:string[]=[],messages:Mail[]=[];
  const provider={status:200,notice:'queued',code:'',found:false};
  const h=new Coordinator(db,env,async(who,text)=>{
    if(who!==owner)throw Error('wrong owner');
    notices.push(text);return provider.notice;
  },async(url,params)=>{
    const path=decodeURIComponent(String(url));
    if(params?.method==='POST'){
      const data=JSON.parse(String(params.body));
      sent.push(data);
      if(provider.status!==200)return new Response(null,{status:provider.status});
      const thread=path.endsWith('/reply')||data.subject.startsWith('Private')?'private':'joint';
      return Response.json({message_id:'sent-'+sent.length,thread_id:thread});
    }
    if(path.includes('/messages?limit='))return Response.json({messages:provider.found?[{message_id:'recovered'}]:[]});
    if(path.endsWith('/threads/private'))return Response.json({thread_id:'private',inbox_id:inbox,messages});
    const message=messages.find(m=>path.endsWith('/messages/'+m.message_id));
    return message?Response.json(message):new Response(null,{status:404});
  });
  const review=Object.assign(Object.create(Review.prototype) as Review,{db,handoff:h,voice:true,call:true});
  const intake=new Intake(pool,{
    sendCode:async(who,code,lawyer)=>{if(lawyer===profile.id&&who===profile.owner)await h.code(card.email,code);else provider.code=code;},
    status:(who,id)=>review.status(who,id),received:async()=>{},done:async()=>{}
  },env,h,(s,b)=>db.setUpdates(s.owner,s.matter,b.enabled,b.voice_notes,b.call_once,b.quiet));
  await pool.query(schema);await pool.query(intakeSchema);await pool.query(reportSchema);
  await h.migrate();await h.migrate();
  const first=await db.create(owner,'Check the signed payment terms','unique',true);
  await pool.query('UPDATE cr_matters SET revision=1,sealed=true WHERE id=$1',[first.id]);
  const m=await db.owned(owner,first.id);
  await pool.query(`INSERT INTO intake_workspaces(owner,principal,request_id,shared_drive) VALUES($1,'test',gen_random_uuid(),'drive')`,[owner]);
  await pool.query(`INSERT INTO intake_rooms(id,owner,matter,folder,shared_drive,provisioned) VALUES($1,$2,$3,'folder','drive',true)`,[room,owner,m.id]);
  await pool.query(`INSERT INTO intake_receipts(id,room,name,mime,size,position,stage,revision) VALUES(gen_random_uuid(),$1,'Agreement.pdf','application/pdf',12100,12100,'received','1')`,[room]);
  await pool.query(`INSERT INTO cr_jobs(id,matter,kind,ref,revision,state,result) VALUES(gen_random_uuid(),$1,'report','preliminary',1,'done',$2)`,
    [m.id,{summary:'Confirm the second payment before relying on the schedule.',lawyerBrief:'Preliminary review for counsel. Confirm the second payment against the signed schedule.'}]);
  const source=randomUUID();
  await pool.query("INSERT INTO cr_files(id,matter,receipt,digest,processed) VALUES($1,$2,$3,$4,true)",
    [source,m.id,{name:'Agreement.pdf'},'a'.repeat(64)]);
  await pool.query("INSERT INTO cr_pages(id,file_id,path,page,kind,content,note) VALUES(gen_random_uuid(),$1,'Agreement.pdf',1,'pdf',$2,$3)",
    [source,'Second payment due upon approval.',{summary:'Conditional second payment.'}]);
  await pool.query("INSERT INTO cr_jobs(id,matter,kind,ref,revision,state,result) VALUES(gen_random_uuid(),$1,'verify','payment',1,'done',$2)",
    [m.id,{verified:false,question:'Was the second payment approved?'}]);
  const pass=await db.tx(q=>h.access.issue(q,room,owner));
  const token=pass.url.split('#')[1];
  function inbound(id:string,text:string,extra:Partial<Mail>={}){
    messages.push({inbox_id:inbox,thread_id:'private',message_id:id,from:card.email,to:[inbox],labels:['received'],in_reply_to:'sent-'+(sent.findIndex(x=>x.subject?.startsWith('Private'))+1),
      authentication_results:{dmarc:'pass',dmarc_domain:'yourfractionalgc.com'},extracted_text:text,...extra});
  }
  async function check(){await pool.query('UPDATE cr_handoffs SET next_poll=now()');await h.poll();}
  const runner=new Runner(db,{handoff:(id,m)=>h.deliver(id,m)} as Runner['services']);
  async function drain(){
    for(let i=0;i<10;i++){
      const {rows:[j]}=await pool.query(`UPDATE cr_jobs SET lease=gen_random_uuid(),due=now()
        WHERE id=(SELECT id FROM cr_jobs WHERE kind='handoff' AND state='pending' ORDER BY created LIMIT 1) RETURNING id,lease`);
      if(!j)return;
      await runner.run(j.id,j.lease);
    }
    throw Error('queue did not drain');
  }
  return {pool,close,review,intake,db,h,m,env,pass,token,provider,email,owner,sent,notices,inbound,check,drain};
}
