import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {PoolClient} from 'pg';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {hash,uuid} from '../intake/access.ts';
import {address} from '../handoff/mail.ts';
import {DocumentError} from '../docx.ts';
import type {Ledger,Matter} from './ledger.ts';
import type {Approved,Proof} from './approvals.ts';
import {approvalPage} from './approval-page.ts';

const origin='https://pages.teyalaw.com';
export const clientId='205606378228-i7rgrflpptib7mhfkbebirr6jm1fqgc1.apps.googleusercontent.com';
const googleKeys=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const random=()=>randomBytes(32).toString('base64url');
function check(ok:unknown):asserts ok {
  if(!ok)throw new DocumentError('Private link unavailable. Check your Google account and request a fresh link in Messages.');
}
export async function google(token:string,keys:import("jose").JWTVerifyGetKey=googleKeys){
  const {payload}=await jwtVerify(token,keys,{
    algorithms:['RS256'],issuer:['https://accounts.google.com','accounts.google.com'],audience:clientId,
    maxTokenAge:'15m',requiredClaims:['sub','exp','nonce','email']
  });
  return payload;
}
type Row={id:string;owner:string;matter:string;kind:Approved['kind'];revision:number;
  payload:{title:string;details:string;data:Approved['data']};expires:Date};
type Session=Row & {binding:string;failures:number;session_hash:string;subject:string};
const outcomes={
  drive:'Drive access is ready. Open Client Documents to upload your files, then tell Teya when you’re done.',
  intro:'The introduction and private briefing with transcript are queued. Email delivery and access are still pending.'
};

export class WebApprovals {
  db:Ledger;
  secret:string;
  thread:string;
  execute:(owner:string,id:string,decision:Approved)=>Promise<unknown>;
  notify:(owner:string,text:string)=>Promise<string>;
  verify=(token:string)=>google(token);
  constructor(db:Ledger,secret:string,identity:{agentId:string;line:string},execute:WebApprovals['execute'],notify:WebApprovals['notify']){
    this.db=db;this.secret=secret;this.thread=JSON.stringify([identity.agentId,identity.line]);
    this.execute=execute;this.notify=notify;
  }
  private sign(...values:unknown[]){
    check(this.secret?.length>=32);
    return createHmac('sha256',this.secret).update(JSON.stringify(['teya-web-v2',this.thread,...values])).digest('base64url');
  }
  private pin(binding:string){
    return String(Buffer.from(this.sign('pin',binding),'base64url').readUInt32BE()%100000000).padStart(8,'0');
  }
  // A Google-verified device is an authentication grant only for its original
  // account and matter. Re-check the current room so changed client access revokes it.
  async mayViewMatter(q:PoolClient,owner:string,matter:string,device:string){
    if(!/^[\w-]{43}$/.test(device))return false;
    const {rows:[room]}=await q.query('SELECT client_email FROM intake_rooms WHERE owner=$1 AND matter=$2',[owner,matter]);
    const email=address(room?.client_email);
    if(!email)return false;
    const account=this.sign('account',owner,email);
    const {rows:[grant]}=await q.query(`SELECT 1 FROM review_devices v JOIN review_accounts a USING(account)
      WHERE v.token_hash=$1 AND v.account=$2 AND v.matter=$3
      AND v.expires>clock_timestamp() AND a.subject<>''`,[hash(device),account,matter]);
    return !!grant;
  }
  private async scope(q:PoolClient,r:Row){
    const {rows:[room]}=await q.query('SELECT client_email,sync_due FROM intake_rooms WHERE owner=$1 AND matter=$2',[r.owner,r.matter]);
    const email=r.kind==='drive'?address(r.payload.data.email):address(room?.client_email);
    if(!email||(r.kind==='drive'?room?.client_email&&room.client_email!==email:!room?.sync_due))
      throw new DocumentError('Connect the client’s Google Drive account first. Nothing was approved.');
    return {email,account:this.sign('account',r.owner,email),
      binding:this.sign('scope',r.id,r.owner,r.matter,r.kind,r.revision,r.payload,r.expires,email)};
  }
  async offer(m:Matter,input:Record<string,unknown>,context?:Proof){
    const channel=context?.channel as {channel?:string;isDirect?:boolean}|undefined;
    check(channel?.channel==='imessage'&&channel.isDirect===true&&!context?.preflight&&context?.approval===undefined);
    return this.db.tx(async q=>{
      const current=await this.db.owned(m.owner,m.id,q,true);
      const {rows:[r]}=await q.query<Row>(`SELECT * FROM drive_decisions WHERE id=$1 AND owner=$2 AND matter=$3
        AND revision=$4 AND expires>clock_timestamp() AND used IS NULL FOR UPDATE`,[uuid(input.decision_id),m.owner,m.id,current.revision]);
      check(r&&['drive','intro'].includes(r.kind)&&input.matter_id===m.id&&input.title===r.payload.title&&input.details===r.payload.details);
      const {binding}=await this.scope(q,r);
      const token=this.sign('link',binding);
      await q.query('INSERT INTO review_web(decision,token_hash,binding) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[r.id,hash(token),binding]);
      check((await q.query('SELECT 1 FROM review_web WHERE decision=$1 AND binding=$2 AND failures<5',[r.id,binding])).rowCount);
      return {status:r.kind==='drive'?'google_connection_required':'introduction_card',web_url:origin+'/approve#'+token,unlock_code:this.pin(binding),expires:r.expires,
        ...(r.kind==='drive'?{matter_id:m.id}:{}),
        instruction:r.kind==='drive'?'Send this exact sign-in web_url alone in the original direct iMessage and its unlock_code separately. Never pair a code with a checklist. After sign-in call review_invitation with this matter_id only and send only the returned upload URL.':
          'Send web_url alone in this direct iMessage. Send unlock_code separately for devices that need sign-in. Opening the introduction card sends nothing. Introduce us is final.'};
    });
  }
  async submit(body:Record<string,unknown>,device?:string,setDevice?:(token:string)=>void){
    const {token,step,session}=body;
    check(typeof token==='string'&&/^[\w-]{43}$/.test(token));
    const tokenHash=hash(token);
    const {rows:[target]}=await this.db.pool.query(`SELECT owner,matter FROM review_web w JOIN drive_decisions d ON d.id=w.decision
      WHERE token_hash=$1 AND used IS NULL AND expires>clock_timestamp() AND failures<5`,[tokenHash]);
    check(target);
    // Do not hold database locks during Google's key refresh.
    const claims=step==='google'&&typeof body.jwt==='string'?await this.verify(body.jwt):undefined;
    const result=await this.db.tx(async q=>{
      const m=await this.db.owned(target.owner,target.matter,q,true);
      const {rows:[r]}=await q.query<Session>(`SELECT d.*,w.* FROM review_web w JOIN drive_decisions d ON d.id=w.decision
        WHERE token_hash=$1 AND owner=$2 AND matter=$3 AND revision=$4 AND used IS NULL
        AND expires>clock_timestamp() AND failures<5 FOR UPDATE`,[tokenHash,m.owner,m.id,m.revision]);
      check(r);
      const {binding,account,email}=await this.scope(q,r);
      check(binding===r.binding);
      const show=async(subject:string)=>{
        check(r.kind==='intro'&&r.payload.data.epoch===m.share_epoch);
        // Reopening this exact card in a verified tab must not invalidate another
        // tab. The decision row still expires and can only be claimed once.
        const fresh=this.sign('intro-session',binding,subject);
        await q.query('UPDATE review_web SET session_hash=$2,subject=$3 WHERE decision=$1',[r.id,hash(fresh),subject]);
        return {page:{session:fresh,details:r.payload.details,email,expires:r.expires,transcript:r.payload.data.transcript}};
      };
      if(step==='open'){
        if(r.kind==='intro'&&device){
          const {rows:[known]}=await q.query(`SELECT a.subject FROM review_devices v JOIN review_accounts a USING(account)
            WHERE v.token_hash=$1 AND v.account=$2 AND v.matter=$3 AND v.expires>clock_timestamp()`,[hash(device),account,m.id]);
          if(known)return show(known.subject);
        }
        return {page:{locked:true}};
      }
      if(step==='unlock'){
        if(typeof body.code!=='string'||!/^\d{8}$/.test(body.code)||!timingSafeEqual(Buffer.from(this.pin(binding)),Buffer.from(body.code))){
          await q.query('UPDATE review_web SET failures=failures+1 WHERE decision=$1',[r.id]);
          return {error:true};
        }
        const fresh=random(),nonce=random();
        // Pending Google challenges are separate from every verified tab.
        await q.query('INSERT INTO review_signins(decision,session_hash,challenge) VALUES($1,$2,$3)',[r.id,hash(fresh),nonce]);
        return {page:{session:fresh,nonce,clientId,connect:r.kind==='drive'?r.payload.details:undefined}};
      }
      check(typeof session==='string');
      const claim=async()=>{
        check((await q.query('UPDATE drive_decisions SET used=clock_timestamp() WHERE id=$1 AND used IS NULL AND expires>clock_timestamp()',[r.id])).rowCount);
        await q.query("INSERT INTO drive_actions(action,decision,via,outcome) VALUES($1,$2,'web','claimed')",['web:'+randomUUID(),r.id]);
        await q.query('DELETE FROM review_web WHERE decision=$1',[r.id]);
        return {claimed:r};
      };
      if(step==='google'){
        check(claims?.email_verified===true&&typeof claims.nonce==='string'&&address(claims.email)===email&&
          typeof claims.sub==='string'&&claims.sub&&(!claims.azp||claims.azp===clientId));
        check((await q.query('DELETE FROM review_signins WHERE decision=$1 AND session_hash=$2 AND challenge=$3',
          [r.id,hash(session),claims.nonce])).rowCount);
        const subject=this.sign('google',claims.sub);
        check((await q.query(`INSERT INTO review_accounts(account,subject) VALUES($1,$2)
          ON CONFLICT(account) DO UPDATE SET subject=EXCLUDED.subject WHERE review_accounts.subject=EXCLUDED.subject`,[account,subject])).rowCount);
        const token=random();
        await q.query('DELETE FROM review_devices WHERE expires<=now()');
        await q.query(`INSERT INTO review_devices(token_hash,account,matter,expires)
          VALUES($1,$2,$3,now()+interval '30 days')`,[hash(token),account,m.id]);
        setDevice?.(token);
        if(r.kind==='drive')return claim();
        return show(subject);
      }
      check(step==='introduce'&&r.kind==='intro'&&r.subject&&hash(session)===r.session_hash&&r.payload.data.epoch===m.share_epoch);
      return claim();
    });
    check(!('error' in result));
    if(!('claimed' in result))return result.page;
    const r=result.claimed;
    return this.finish(r);
  }
  async finish(r:Row){
    let upload:string|undefined;
    try{
      const executed=await this.execute(r.owner,r.matter,{decisionId:r.id,kind:r.kind,revision:r.revision,data:r.payload.data,details:r.payload.details});
      if(r.kind==='drive')upload=(executed as {upload:string}).upload;
    }catch{
      // The action may have committed even if the response was lost.
    }
    const {rows:[action]}=await this.db.pool.query(`UPDATE drive_actions SET outcome=CASE WHEN outcome='claimed'
      THEN 'unconfirmed' ELSE outcome END WHERE decision=$1 RETURNING outcome`,[r.id]);
    return this.receipt(r,action.outcome,upload);
  }
  private async receipt(r:Row,outcome:string,upload?:string){
    const message=outcome==='unconfirmed'?
      'Request recorded. Completion is unconfirmed. Check status with Teya before trying again.':outcomes[r.kind];
    // Reserve durably before crossing the provider boundary. Never resend an ambiguous notice.
    const reserved=await this.db.pool.query("UPDATE drive_actions SET notice=$2 WHERE decision=$1 AND notice IS NULL",
      [r.id,'sending']);
    let notice='unknown';
    if(reserved.rowCount){
      notice=await this.notify(r.owner,'Request for matter '+r.matter+' ('+r.kind+'). Reply once in this direct thread. '+message+
        (outcome==='completed'?' Call review_invitation with this matter_id only, without email. Send only its verified upload URL in the original direct thread. Never send a checklist, code, new sign-in or second link for uploads.':' Never repeat the action.')).catch(()=>'unknown');
      await this.db.pool.query('UPDATE drive_actions SET notice=$2 WHERE decision=$1',[r.id,notice]);
    }
    return {message,upload,notice:['queued','accepted_for_agent'].includes(notice),queued:outcome==='queued'};
  }
  async recover(){
    await this.db.pool.query(`DELETE FROM review_web w USING drive_decisions d
      WHERE w.decision=d.id AND d.expires<=now()`);
    const {rows}=await this.db.pool.query(`SELECT d.*,a.outcome FROM drive_actions a JOIN drive_decisions d ON d.id=a.decision
      WHERE d.used<now()-interval '10 minutes' AND a.outcome IS NOT NULL AND a.notice IS NULL LIMIT 10`);
    for(const row of rows){
      const outcome=await this.db.tx(async q=>{
        await this.db.owned(row.owner,row.matter,q,true);
        const {rows:[action]}=await q.query(`UPDATE drive_actions SET outcome=CASE WHEN outcome='claimed'
          THEN 'unconfirmed' ELSE outcome END WHERE decision=$1 AND notice IS NULL RETURNING outcome`,[row.id]);
        return action?.outcome;
      });
      if(outcome)await this.receipt(row,outcome);
    }
    await this.db.pool.query(`UPDATE drive_actions a SET notice='unknown' FROM drive_decisions d
      WHERE a.decision=d.id AND a.notice='sending' AND d.used<now()-interval '20 minutes'`);
  }
  async handle(req:IncomingMessage,res:ServerResponse,url:URL){
    if(url.pathname!=='/approve')return false;
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    if(req.method==='GET'||req.method==='HEAD'){
      const {policy,html}=approvalPage();
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy});
      res.end(req.method==='GET'?html:undefined);return true;
    }
    res.setHeader('Content-Type','application/json');
    try{
      check(req.method==='POST'&&!url.search&&req.headers.origin===origin&&req.headers['content-type']==='application/json');
      const parts:Buffer[]=[];let size=0;
      for await(const part of req){size+=part.length;check(size<=32768);parts.push(part);}
      const device=req.headers.cookie?.match(/(?:^|;\s*)__Host-teya-device=([\w-]{43})(?:;|$)/)?.[1];
      let remember:string|undefined;
      const result=await this.submit(JSON.parse(Buffer.concat(parts).toString()),device,token=>{remember=token;});
      if(remember)res.setHeader('Set-Cookie','__Host-teya-device='+remember+'; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict');
      res.end(JSON.stringify(result));
    }catch{res.writeHead(403);res.end('{}');}
    return true;
  }
}
