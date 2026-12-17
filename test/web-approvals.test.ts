import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign,randomBytes,randomUUID} from 'node:crypto';
import {setup} from './handoff-fixture.ts';
import {WebApprovals} from '../src/review/web-approvals.ts';
import {Vault} from '../src/intake/storage.ts';
import {Supermemory} from '../src/supermemory.ts';

const opts={skip:!process.env.INTAKE_TEST_DATABASE_URL};
const direct={channel:{channel:'imessage',isDirect:true}};
const native=()=>({...direct,approval:{actionId:randomUUID(),decidedVia:'keiki_vault'}});
async function fixture(t:TestContext){
  const f=await setup();
  t.after(f.close);
  const {review,owner,env,db,m,email}=f;
  const receipts:string[]=[];
  const web=review.web=new WebApprovals(db,env.INTAKE_SECRET,{line:'line',agentId:'agent'},
    review['execute'].bind(review),async(who,text)=>{assert.equal(who,owner);receipts.push(text);return 'queued'});
  review.memory=new Supermemory('synthetic');
  const tool=(name:string,input:Record<string,unknown>,context=direct):Promise<any>=>review.tool(owner,name,{matter_id:m.id,...input},context);
  const send=(b:Record<string,unknown>):Promise<any>=>web.submit(b);
  async function prepare(action='show_review_card',input:Record<string,unknown>={topic:'lawyer',expected_revision:m.revision}){
    const {approval_input:card}=await tool(action,input);
    const link=await web.offer(m,card,direct);
    const token=new URL(link.web_url).hash.slice(1);
    const unlock={token,step:'unlock',code:link.unlock_code};
    const {session,nonce}=await send(unlock);
    const claims={email,email_verified:true,sub:'one',nonce};
    web.verify=async jwt=>({...claims,...JSON.parse(jwt)});
    const login={token,session,step:'google',jwt:'{}'};
    async function signIn(){
      const page=await send(login);
      assert.equal(page.details,card.details);
      const base={token,session:page.session};
      const decide=()=>({...base,step:'introduce'});
      return {base,decide};
    }
    return {link,card,unlock,login,signIn};
  }
  return {...f,web,tool,send,prepare,receipts};
}

test('verified Google sign-in connects Drive directly, once, and records the result',opts,async t=>{
  const {prepare,send,receipts,m,pool,tool,email,web}=await fixture(t);
  const shares:string[]=[];
  t.mock.method(Vault.prototype,'allocate',async()=>randomUUID());
  t.mock.method(Vault.prototype,'folder',async()=> 'folder');
  t.mock.method(Vault.prototype,'share',async(folder:string,to:string,role:string)=>{shares.push(folder+' '+to+' '+role);return 'permission'});
  await pool.query('UPDATE intake_rooms SET sync_due=NULL,client_email=NULL');
  const lookup=(input={})=>tool('review_invitation',input);
  const checkUnavailable=(result:any,status:string)=>{
    assert.equal(result.status,status);
    assert.equal(result.connected,false);
    for(const field of ['folder','upload','web_url','unlock_code','approval_input'])assert.equal(result[field],undefined);
  };
  checkUnavailable(await lookup(),'not_connected');
  const {login,card}=await prepare('review_invitation',{email});
  checkUnavailable(await lookup(),'sign_in_pending');
  checkUnavailable(await lookup({email}),'sign_in_pending');
  const execute=web.execute;
  let inFlight;
  web.execute=async(...args)=>{
    inFlight=await lookup();
    return execute(...args);
  };
  await assert.rejects(tool('approve_review_action',card,native()));
  await assert.rejects(send({...login,jwt:JSON.stringify({email:'wrong@example.org'})}));
  assert.equal(shares.length,0);
  const connected=await send(login);
  assert.match(connected.upload,/folders\/uploads$/);
  checkUnavailable(inFlight,'connecting');
  await assert.rejects(lookup({email:'different@example.org'}));
  await assert.rejects(lookup({email:'invalid'}));
  for(const input of [{},{email},{email:email.toUpperCase()}]){
    const response=await lookup(input);
    assert.equal(response.connected,true);
    assert.equal(response.matter_id,m.id);
    assert.equal(response.upload,connected.upload);
    for(const field of ['folder','web_url','unlock_code','approval_input'])assert.equal(response[field],undefined);
  }
  assert.match(receipts[0],/review_invitation with this matter_id only, without email/);
  assert.equal((await pool.query("SELECT FROM drive_decisions WHERE kind='drive'")).rowCount,1);
  await assert.rejects(send(login));
  assert.deepEqual(shares,['folder '+email+' reader','uploads '+email+' writer']);
  assert.equal(receipts.length,1);
  assert.equal((await pool.query("SELECT FROM drive_actions WHERE outcome='completed' AND notice='queued'")).rowCount,1);
});

test('stale after claim, interrupted notices and completed actions are never replayed',opts,async t=>{
  const {prepare,web,send,pool,email,receipts}=await fixture(t);
  await pool.query('UPDATE intake_rooms SET sync_due=NULL,client_email=NULL');
  const {login}=await prepare('review_invitation',{email});
  const execute=web.execute;
  web.execute=async(...args)=>{await pool.query('UPDATE cr_matters SET revision=revision+1');return execute(...args)};
  assert.match((await send(login)).message,/unconfirmed/);
  assert.equal((await pool.query('SELECT client_email FROM intake_rooms')).rows[0].client_email,null);
  await pool.query("UPDATE drive_decisions SET used=now()-interval '1 hour'");
  for(const outcome of ['claimed','completed']){
    await pool.query('UPDATE drive_actions SET notice=NULL,outcome=$1',[outcome]);
    await Promise.all([web.recover(),web.recover()]);
  }
  assert.equal(receipts.length,3);assert.match(receipts[1],/unconfirmed/);assert.match(receipts[2],/Drive access is ready/);
  await pool.query("UPDATE drive_actions SET notice='sending'");await web.recover();
  assert.equal(receipts.length,3);
  assert.equal((await pool.query('SELECT notice FROM drive_actions')).rows[0].notice,'unknown');
});

test('remembered browser opens the private card immediately, forwarded links and assertions cannot send',opts,async t=>{
  const {prepare,send,tool,m,web,receipts,email,pool,sent}=await fixture(t);
  const {card,login}=await prepare();
  await assert.rejects(web.offer(m,{...card,details:'changed'},direct));
  await assert.rejects(web.offer(m,card,{channel:{channel:'imessage',isDirect:false}}));
  await assert.rejects(tool('approve_review_action',card,native()));
  await assert.rejects(send({...login,session:'forwarded'}));
  for(const fake of [{email:'wrong@example.org'},{email_verified:false},{nonce:'wrong'}])
    await assert.rejects(send({...login,jwt:JSON.stringify(fake)}));
  let device='';
  const page:any=await web.submit(login,undefined,value=>{device=value;});
  assert.equal(page.email,email);assert.ok(device);
  await assert.rejects(send(login));
  const next=await prepare();
  await assert.rejects(send({...next.login,jwt:JSON.stringify({sub:'different'})}));
  const open={step:'open',token:next.login.token};
  assert.deepEqual(await web.submit(open),{locked:true});
  assert.deepEqual(await web.submit(open,'wrong'),{locked:true});
  const ready:any=await web.submit(open,device);
  assert.equal(ready.details,next.card.details);
  const secondTab:any=await web.submit(open,device);
  assert.equal(secondTab.details,ready.details);
  assert.equal(receipts.length,0);assert.equal(sent.length,0);
  await assert.rejects(send({...open,step:'introduce',approved:true}));
  await assert.rejects(send({...open,step:'introduce',session:page.session}));
  // Starting but abandoning a different browser login cannot cancel a verified tap.
  const abandoned=await send(next.unlock);
  await assert.rejects(send({...open,step:'introduce',session:abandoned.session}));
  await assert.rejects(send({...next.login,session:abandoned.session}));
  const tap=()=>send({...open,step:'introduce',session:ready.session});
  const race=await Promise.allSettled([tap(),tap()]);
  await assert.rejects(send({...open,step:'introduce',session:secondTab.session}));
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal((await pool.query('SELECT FROM drive_grants WHERE expires IS NULL')).rowCount,1);
  assert.equal((await pool.query('SELECT FROM review_signins')).rowCount,0);
  assert.equal(receipts.length,1);
});

test('expiry, replacement, opt-out, scope changes, retry cap and stale revisions fail closed',opts,async t=>{
  const {send,prepare,pool,tool}=await fixture(t);
  const original=await prepare();
  const second=await prepare();
  await assert.rejects(send(original.unlock));
  for(let i=0;i<5;i++)await assert.rejects(send({...second.unlock,code:second.unlock.code==='00000000'?'11111111':'00000000'}));
  await assert.rejects(send(second.unlock));
  const stopped=await prepare();
  await tool('revoke_handoff',{});
  await assert.rejects(send(stopped.unlock));
  for(const sql of ["UPDATE drive_decisions SET expires=now()-interval '1 second'",
    "UPDATE drive_decisions SET payload=jsonb_set(payload,'{data,voice_notes}','true')",
    'UPDATE cr_matters SET revision=revision+1',"UPDATE intake_rooms SET client_email='changed@example.org'"]){
    const {decide}=await (await prepare('show_review_card',{topic:'lawyer',expected_revision:(await pool.query('SELECT revision FROM cr_matters')).rows[0].revision})).signIn();
    await pool.query(sql);
    await assert.rejects(send(decide()));
    await pool.query("UPDATE cr_matters SET revision=1");
  }
});

test('Google token verification checks the signature, audience, issuer and age using synthetic keys',async()=>{
  const {google,clientId}=await import('../src/review/web-approvals.ts');
  const {SignJWT,generateKeyPair,exportJWK,createLocalJWKSet}=await import('jose');
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const keys=createLocalJWKSet({keys:[await exportJWK(publicKey)]});
  const issue=(aud=clientId,iss='https://accounts.google.com',age=0)=>new SignJWT({email:'client@example.org',nonce:'request',email_verified:true})
    .setProtectedHeader({alg:'RS256'}).setSubject('client').setIssuer(iss).setAudience(aud)
    .setIssuedAt(Math.floor(Date.now()/1000)-age).setExpirationTime('1h').sign(privateKey);
  const token=await issue();
  assert.equal((await google(token,keys)).nonce,'request');
  for(const invalid of [await issue('wrong'),await issue(clientId,'invalid'),await issue(clientId,undefined,960),token.slice(0,-5)+'XXXXX'])
    await assert.rejects(google(invalid,keys));
});

test('decision notice resolves only the verified original sender on the pinned agent and line',opts,async t=>{
  const {web,send,prepare,owner}=await fixture(t);
  const {KeikiPrivateMessenger}=await import('../src/keiki.mjs');
  const line='+12025550144',phone='+12025550145';
  let deliveries=0;
  const messenger=new KeikiPrivateMessenger({line,apiKey:'synthetic',agentId:'pinned',
    resolveRecipient:async who=>who===owner?phone:undefined,
    fetchImpl:async(url,params)=>{
      assert.equal(String(url),'https://onkeiki.com/api/v1/developer/agents/pinned/notice');
      const body=JSON.parse(String(params?.body));
      assert.equal(body.phone,phone);assert.equal(body.line,line);
      assert.doesNotMatch(body.text,/Check payment|example.com|#private/);
      deliveries++;
      return Response.json({ok:true,conversations:1,results:[{phone,outcome:'queued'}]});
    }});
  web.notify=async(who,text)=>(await messenger.send({owner:who,text})).status;
  const {decide}=await (await prepare()).signIn();
  assert.equal((await send({...decide(),phone:'+12025550146'})).notice,true);
  assert.equal(deliveries,1);
});

test('Drive retries stay on the original matter and cannot pick a different connected review',opts,async t=>{
  const {tool,pool,email,review,owner,m,web,db}=await fixture(t);
  const original={objective:'Check a new deal',request_id:'new-deal'};
  const {matter_id,instruction}=await tool('open_review',original);
  assert.match(instruction,/Public checklist only/);
  const invitation=await tool('review_invitation',{matter_id,email});
  const link=await web.offer(await db.owned(owner,matter_id),invitation.approval_input,direct);
  assert.equal(link.status,'google_connection_required');
  const retry=await tool('open_review',original);
  assert.equal(retry.status,'sign_in_pending');
  assert.equal(retry.matter_id,matter_id);
  assert.equal(retry.upload,undefined);
  const wrongRequest={...original,request_id:'where-to-upload'};
  const blocked=await tool('open_review',wrongRequest);
  assert.equal(blocked.status,'confirm_matter');
  assert.equal(blocked.matter_id,undefined);
  assert.equal((await pool.query('SELECT FROM cr_matters')).rowCount,2);
  assert.equal((await tool('review_invitation',{matter_id})).upload,undefined);
  assert.equal((await tool('review_invitation',{matter_id:m.id})).upload,'https://drive.google.com/drive/folders/uploads');
  await assert.rejects(review.tool('other','review_invitation',{matter_id:m.id},direct));
  await pool.query("UPDATE drive_decisions SET expires=now()-interval '1 second'");
  assert.equal((await tool('review_invitation',{matter_id})).status,'not_connected');
  const distinct=await tool('open_review',{...wrongRequest,separate_matter:true});
  assert.ok(distinct.matter_id&&distinct.matter_id!==matter_id);
  const connected=await tool('open_review',{objective:m.objective,request_id:'unique'});
  assert.equal(connected.upload,'https://drive.google.com/drive/folders/uploads');
  assert.equal(connected.matter_id,m.id);
});
