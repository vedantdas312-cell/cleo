import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Ledger, Matter } from './ledger.ts';
import type { Proof } from './approvals.ts';
import { cardPolicy, screen } from './card-layout.ts';
import { renderLesson, unlockPage } from './scene-view.ts';
import { lessonFor } from './scene.ts';
import type { WebApprovals } from './web-approvals.ts';

const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const random=()=>randomBytes(32).toString('base64url');
const expired=()=>screen('Private review','<h1>Request a fresh card</h1><p>This one is unavailable. Ask Teya in your private conversation.</p>');
// A forwarded Keiki bubble includes its recipient token. A URL alone can only
// show a public profile or a lock screen. Never include a quote, PIN or matter ID
// in the URL or presentation. Private unlocks are consumed under a row lock.
export class MatterCards {
  origin:string;
  db:Ledger;
  #key:string;
  #web?:WebApprovals;
  constructor(db:Ledger,origin:string,key:string,web?:WebApprovals) {
    this.db=db; this.origin=new URL(origin).origin; this.#key=key; this.#web=web;
  }
  async issue(m:Matter,ctx:Proof|undefined,mode:'auto'|'explain',focus?:string) {
    const ch=ctx?.channel as {channel?:string;isDirect?:boolean}|undefined;
    if(ctx?.preflight||ch?.channel!=='imessage'||ch.isDirect!==true||!this.origin.startsWith('https://')||this.#key.length<32)return;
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
      const plan=await lessonFor(q,current,focus);
      if(!plan)return;
      const ref=plan.id;
      await q.query("DELETE FROM cr_visual_cards WHERE expires<=now()");
      const prior=await q.query(`SELECT 1 FROM cr_visual_cards WHERE matter=$1 AND revision=$2 AND ref=$3 FOR UPDATE`,[m.id,m.revision,ref]);
      if(mode==='auto'&&prior.rowCount)return;
      const token=random(),id=digest(token);
      const pin=String(randomInt(10000000,100000000));
      const proof=this.#proof(id,pin);
      await q.query(`INSERT INTO cr_visual_cards(id,matter,revision,ref,proof,expires)
        VALUES($1,$2,$3,$4,$5,now()+interval '15 minutes')
        ON CONFLICT(matter,revision,ref) DO UPDATE SET id=EXCLUDED.id,proof=EXCLUDED.proof,
          expires=EXCLUDED.expires,used=false,failures=0,session=NULL`,[id,m.id,m.revision,ref,proof]);
      return {presentation:{type:'app',live:true,id,url:this.origin+'/walk/'+token,
          caption:'A closer look at your documents',
          subcaption:'Private walkthrough · expires in 15 minutes'},
        unlock_code:pin,finding_id:plan.id,
        instruction:
          'Send unlock_code as a separate private text in this same iMessage thread as a fallback for a new browser. An already Google-verified browser for this exact matter opens directly; the client enters the code only if asked. Never put it in the card, URL, voice or mail. This explains one checked finding. Continue reviewing the others.'};
    });
  }
  #proof(id:string,pin:string){return createHmac('sha256',this.#key).update('walk:'+id+':'+pin).digest('hex');}
  async handle(req:IncomingMessage,res:ServerResponse,url:URL){
    if(!url.pathname.startsWith('/walk/'))return false;
    const token=url.pathname.slice(6);
    const send=(status:number,body:string)=>{
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Cache-Control','private, no-store, no-transform');
      res.setHeader('X-Robots-Tag','noindex, nofollow');
      res.setHeader('Content-Security-Policy',cardPolicy('walk').replace("form-action 'none'","form-action 'self'")+" frame-ancestors 'none';");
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
    const grant=req.headers.cookie?.match(/(?:^|;\s*)__Host-teya-device=([\w-]{43})(?:;|$)/)?.[1];
    const action=await this.db.tx(async q=>{
      const {rows:[row]}=await q.query(`SELECT c.*,m.owner FROM cr_visual_cards c JOIN cr_matters m
        ON m.id=c.matter AND m.revision=c.revision AND m.sealed
        WHERE c.id=$1 AND c.expires>now() AND c.failures<5
        AND NOT EXISTS(SELECT FROM intake_rooms i LEFT JOIN intake_receipts r ON i.id=r.room
          WHERE i.matter=m.id::text AND (i.sync_failed OR r.stage NOT IN ('discarded','received')))
        FOR UPDATE OF m,c`,[id]);
      if(!row)return;
      if(row.ref==='lawyer')return; // Expire old tap-to-request cards.
      const unlocked=!post&&row.session&&session&&/^[\w-]{43}$/.test(session)&&digest(session)===row.session;
      const verified=!post&&grant&&await this.#web?.mayViewMatter(q,row.owner,row.matter,grant);
      if(!post&&!unlocked&&!verified)return {html:unlockPage()};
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
    if(action.device)res.setHeader('Set-Cookie',cookie+'='+action.device+'; Max-Age=900; Path=/; HttpOnly; Secure; SameSite=Strict');
    return send(action.wrong?403:200,action.html);
  }
}
