import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Coordinator } from '../handoff/index.ts';
import type { Ledger, Matter } from './ledger.ts';
import type { Proof } from './approvals.ts';
import { cardPolicy, lawyerPage, screen } from './card-layout.ts';
import { renderLesson, unlockPage } from './scene-view.ts';
import { lessonFor } from './scene.ts';

const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const random=()=>randomBytes(32).toString('base64url');
const expired=()=>screen('Private review','<h1>Request a fresh card</h1><p>This one is unavailable. Ask Teya in your private conversation.</p>');
const pending=()=>screen('Introduction','<h1>Check Messages</h1><p>Review the introduction and folder access in Messages. Nothing goes to Jesse until you approve with a passkey or Vault.</p>');
const failed=()=>screen('Introduction','<h1>Check with Teya</h1><p>I couldn’t confirm the request. Check Messages for a pending approval before asking again.</p>');

// A forwarded Keiki bubble includes its recipient token. A URL alone can only
// show a public profile or a lock screen. Never include a quote, PIN or matter ID
// in the URL or presentation. Private unlocks are consumed under a row lock.
export class MatterCards {
  origin:string;
  db:Ledger;
  handoff?:Coordinator;
  #key:string;
  constructor(db:Ledger,origin:string,key:string,handoff?:Coordinator) {
    this.db=db; this.origin=new URL(origin).origin; this.#key=key; this.handoff=handoff;
  }
  async issue(m:Matter,ctx:Proof|undefined,mode:'auto'|'explain'|'lawyer',focus?:string) {
    const ch=ctx?.channel as {channel?:string;isDirect?:boolean}|undefined;
    if(ctx?.preflight||ch?.channel!=='imessage'||ch.isDirect!==true||!this.origin.startsWith('https://')||this.#key.length<32)return;
    const profile=mode==='lawyer';
    return this.db.tx(async q=>{
      // The outreach worker may still be awaiting Keiki's notice response.
      // Serialize card issuance separately from the matter's outreach lock.
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))",['cards/'+m.id]);
      const current=await this.db.owned(m.owner,m.id,q);
      if(!current.sealed||m.revision!==current.revision)return;
      const ready=await q.query(`SELECT FROM cr_jobs j WHERE j.matter=$1 AND j.revision=$2 AND j.kind='report' AND j.state='done'
        AND NOT EXISTS(SELECT FROM intake_rooms i LEFT JOIN intake_receipts r ON i.id=r.room
        WHERE i.matter=$1::uuid::text AND (i.sync_failed OR r.stage NOT IN ('discarded','received')))`,[m.id,m.revision]);
      if(!ready.rowCount)return;
      if(profile&&!await this.handoff?.preview(m.owner,m.id,q))return;
      const plan=profile?undefined:await lessonFor(q,current,focus);
      if(!profile&&!plan)return;
      const ref=plan?.id??'lawyer';
      await q.query("DELETE FROM cr_visual_cards WHERE expires<=now()");
      const prior=await q.query(`SELECT used,request_state FROM cr_visual_cards WHERE matter=$1 AND revision=$2 AND ref=$3 FOR UPDATE`,[m.id,m.revision,ref]);
      if((mode==='auto'&&prior.rowCount)||(profile&&prior.rows[0]?.used&&prior.rows[0].request_state!=='failed'))return;
      const token=random(),id=digest(token);
      const pin=profile?'':String(randomInt(10000000,100000000));
      const proof=profile?null:this.#proof(id,pin);
      await q.query(`INSERT INTO cr_visual_cards(id,matter,revision,ref,proof,expires)
        VALUES($1,$2,$3,$4,$5,now()+interval '15 minutes')
        ON CONFLICT(matter,revision,ref) DO UPDATE SET id=EXCLUDED.id,proof=EXCLUDED.proof,
          expires=EXCLUDED.expires,used=false,failures=0,session=NULL,request_state=NULL`,[id,m.id,m.revision,ref,proof]);
      return {presentation:{type:'app',live:true,id,url:this.origin+'/walk/'+token,
          caption:profile?'Jesse Strauss':'A closer look at your documents',
          subcaption:profile?'Your Fractional General Counsel':'Private walkthrough · expires in 15 minutes'},
        ...(profile?{}:{unlock_code:pin,finding_id:plan!.id}),
        instruction:profile?'The Introduce me button requests a separate verified approval. Never announce a send from a tap.':
          'Send unlock_code as a separate private text in this same iMessage thread. Never put it in the card, URL, voice or mail. This explains one checked finding. Continue reviewing the others.'};
    });
  }
  #proof(id:string,pin:string){return createHmac('sha256',this.#key).update('walk:'+id+':'+pin).digest('hex');}
  async handle(req:IncomingMessage,res:ServerResponse,url:URL){
    if(!url.pathname.startsWith('/walk/'))return false;
    const token=url.pathname.slice(6);
    const send=(status:number,body:string,profile=false)=>{
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Cache-Control','private, no-store, no-transform');
      res.setHeader('X-Robots-Tag','noindex, nofollow');
      res.setHeader('Content-Security-Policy',cardPolicy(profile?'lawyer':'walk').replace("form-action 'none'","form-action 'self'")+" frame-ancestors 'none';");
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});
      res.end(body);
      return true;
    };
    if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!['GET','POST'].includes(req.method??''))return send(404,expired());
    const post=req.method==='POST';
    let body='';
    if(post){
      if(req.headers.origin!==this.origin||req.headers['content-type']?.split(';')[0]!=='application/x-www-form-urlencoded')return send(403,expired());
      for await (const chunk of req){body+=chunk;if(body.length>100)return send(413,expired());}
    }
    const id=digest(token);
    const cookie='__Host-teya-'+id.slice(0,20);
    const session=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1);
    const action=await this.db.tx(async q=>{
      const {rows:[row]}=await q.query(`SELECT c.*,m.owner FROM cr_visual_cards c JOIN cr_matters m
        ON m.id=c.matter AND m.revision=c.revision AND m.sealed
        WHERE c.id=$1 AND c.expires>now() AND c.failures<5
        AND NOT EXISTS(SELECT FROM intake_rooms i LEFT JOIN intake_receipts r ON i.id=r.room
          WHERE i.matter=m.id::text AND (i.sync_failed OR r.stage NOT IN ('discarded','received')))
        FOR UPDATE OF m,c`,[id]);
      if(!row)return;
      if(row.ref==='lawyer'){
        if(!post)return row.used?{html:row.request_state==='pending'?pending():failed()}:{html:lawyerPage(true),profile:true};
        if(body!=='request=intro'||row.used||!this.handoff||!await this.handoff.preview(row.owner,row.matter,q))return;
        await q.query('UPDATE cr_visual_cards SET used=true WHERE id=$1',[id]);
        return {request:{owner:String(row.owner),matter:String(row.matter),revision:Number(row.revision)}};
      }
      if(!post&&(!row.session||!session||digest(session)!==row.session))return {html:unlockPage()};
      let device:string|undefined;
      if(post){
        if(row.used||!row.proof)return;
        if(!/^pin=\d{8}$/.test(body)||!timingSafeEqual(Buffer.from(row.proof),Buffer.from(this.#proof(id,body.slice(4))))){
          await q.query('UPDATE cr_visual_cards SET failures=failures+1 WHERE id=$1',[id]);
          return row.failures<4?{html:unlockPage(true),wrong:true}:undefined;
        }
        device=random();
        await q.query('UPDATE cr_visual_cards SET used=true,proof=NULL,session=$2 WHERE id=$1',[id,digest(device)]);
      }
      const m=await this.db.owned(row.owner,row.matter,q);
      const result=await lessonFor(q,m,row.ref);
      if(result)return {html:renderLesson(result.lesson),device};
    });
    if(!action)return send(410,expired());
    if(action.request){
      // A click can only wake the original owner's thread. It cannot grant
      // Drive access, choose a recipient, authorize or send a letter.
      const {owner,matter,revision}=action.request;
      const result=await this.handoff!.notify(owner,'The Introduce me button was tapped. In this direct thread call prepare_handoff for matter '+matter+
        ' with expected_revision '+revision+'. Follow its web approval instructions unless Vault is confirmed working. Nothing is approved or sent yet. Do not ask for another text confirmation.').catch(()=>'unknown');
      const accepted=['queued','accepted_for_agent'].includes(result);
      const state=accepted?'pending':['unavailable','not_configured'].includes(result)?'failed':'uncertain';
      await this.db.pool.query("UPDATE cr_visual_cards SET request_state=$2 WHERE id=$1",[id,state]);
      return accepted?send(202,pending()):send(503,failed());
    }
    if(action.device)res.setHeader('Set-Cookie',cookie+'='+action.device+'; Max-Age=900; Path=/; HttpOnly; Secure; SameSite=Strict');
    return send(action.wrong?403:200,action.html,action.profile);
  }
}
