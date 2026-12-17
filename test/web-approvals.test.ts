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
const sha=(data:string|Buffer)=>createHash('sha256').update(data).digest();
const hex=(s:string)=>Buffer.from(s,'hex');
const origin='https://pages.teyalaw.com';

// Synthetic ES256 authenticator with a CBOR "none" attestation. Exercise the
// actual signature, user-verification flag, RP, origin and challenge checks.
function authenticator(){
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const {x,y}=publicKey.export({format:'jwk'});
  const key=Buffer.concat([hex('a5010203262001215820'),Buffer.from(x!,'base64url'),hex('225820'),Buffer.from(y!,'base64url')]);
  const raw=randomBytes(32),id=raw.toString('base64url');
  function response(challenge:string,create=false,uv=true,site=origin){
    const client=Buffer.from(JSON.stringify({type:create?'webauthn.create':'webauthn.get',challenge,origin:site}));
    const auth=Buffer.concat([sha('pages.teyalaw.com'),Buffer.of(1+(uv?4:0)+(create?64:0)),Buffer.alloc(4)]);
    const result={id,rawId:id,type:'public-key',clientExtensionResults:{}};
    const clientDataJSON=client.toString('base64url');
    if(create){
      const data=Buffer.concat([auth,Buffer.alloc(16),hex('0020'),raw,key]);
      const att=Buffer.concat([hex('a363666d74646e6f6e656761747453746d74a068617574684461746158'),Buffer.of(data.length),data]);
      return {...result,response:{clientDataJSON,attestationObject:att.toString('base64url')}};
    }
    const signature=sign('sha256',Buffer.concat([auth,sha(client)]),privateKey);
    return {...result,response:{clientDataJSON,signature:signature.toString('base64url'),authenticatorData:auth.toString('base64url')}};
  }
  return response;
}
async function fixture(t:TestContext){
  const f=await setup();
  t.after(f.close);
  const {review,owner,env,db,m,email}=f;
  const receipts:string[]=[];
  const web=review.web=new WebApprovals(db,env.INTAKE_SECRET,{line:'line',agentId:'agent'},
    review['execute'].bind(review),async(who,text)=>{assert.equal(who,owner);receipts.push(text);return 'queued'});
  review.memory=new Supermemory('synthetic');
  const response=authenticator();
  const tool=(name:string,input:Record<string,unknown>,context=direct):Promise<any>=>review.tool(owner,name,{matter_id:m.id,...input},context);
  const send=(b:Record<string,unknown>):Promise<any>=>web.submit(b);
  async function prepare(action='prepare_handoff',input:Record<string,unknown>={expected_revision:m.revision}){
    const {approval_input:card}=await tool(action,input);
    const link=await tool('offer_review_link',card);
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
      const {choices}=page.register?await send({...base,step:'register',response:response(page.register.challenge,true)}):page;
      const decide=(step='approve')=>({...base,step,response:response(choices[step].challenge)});
      return {base,choices,decide};
    }
    return {link,card,unlock,login,signIn};
  }
  return {...f,web,tool,send,prepare,response,receipts};
}

test('verified Google sign-in connects Drive directly, once, and records the result',opts,async t=>{
  const {prepare,send,receipts,m,pool,tool,email}=await fixture(t);
  const shares:string[]=[];
  t.mock.method(Vault.prototype,'allocate',async()=>randomUUID());
  t.mock.method(Vault.prototype,'folder',async()=> 'folder');
  t.mock.method(Vault.prototype,'share',async(folder:string,to:string,role:string)=>{shares.push(folder+' '+to+' '+role);return 'permission'});
  await pool.query('UPDATE intake_rooms SET sync_due=NULL,client_email=NULL');
  const {login,card}=await prepare('review_invitation',{email});
  await assert.rejects(tool('approve_review_action',card,native()));
  await assert.rejects(send({...login,jwt:JSON.stringify({email:'wrong@example.org'})}));
  assert.equal(shares.length,0);
  assert.match((await send(login)).upload,/folders\/uploads$/);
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

test('missing proof offers only a link, wrong account, forwarded, forged and replayed decisions fail',opts,async t=>{
  const {prepare,send,tool,db,owner,m,response,receipts,review}=await fixture(t);
  const {card,link,login,signIn}=await prepare();
  assert.deepEqual(await tool('approve_review_action',card),link);
  await assert.rejects(tool('offer_review_link',{...card,details:'changed'}));
  await assert.rejects(tool('offer_review_link',card,{channel:{channel:'imessage',isDirect:false}}));
  await assert.rejects(review.tool('other','offer_review_link',card,direct));
  await assert.rejects(tool('approve_review_action',card,{...native(),approval:{actionId:'fake',decidedVia:'chat'}} as any));
  await assert.rejects(send({...login,session:'forwarded'}));
  for(const fake of [{email:'wrong@example.org'},{email_verified:false},{nonce:'wrong'}])
    await assert.rejects(send({...login,jwt:JSON.stringify(fake)}));
  const {base,decide,choices}=await signIn();
  await assert.rejects(send(login));
  await assert.rejects(send({...base,step:'approve',approved:true}));
  await assert.rejects(send({...decide(),step:'decline'}));
  for(const fake of [response(choices.approve.challenge,false,false),response(choices.approve.challenge,false,true,'https://other.invalid'),authenticator()(choices.approve.challenge)])
    await assert.rejects(send({...decide(),response:fake}));
  assert.equal(receipts.length,0);
  assert.match((await send(decide('decline'))).message,/Declined/);
  await assert.rejects(tool('approve_review_action',card,native()));
  assert.equal((await db.owned(owner,m.id)).voice_notes,false);
  const next=await prepare();
  await assert.rejects(send({...next.login,jwt:JSON.stringify({sub:'different'})}));
  const fresh=await next.signIn();
  await assert.rejects(send({...fresh.decide(),response:decide().response}));
  const race=await Promise.allSettled([send(fresh.decide()),send(fresh.decide()),tool('approve_review_action',next.card,native())]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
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
    const {decide}=await (await prepare('prepare_handoff',{expected_revision:(await pool.query('SELECT revision FROM cr_matters')).rows[0].revision})).signIn();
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
  assert.equal((await send({...decide('decline'),phone:'+12025550146'})).notice,true);
  assert.equal(deliveries,1);
});
