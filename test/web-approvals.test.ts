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
  async function prepare(action='review_updates',input:Record<string,unknown>={enabled:true}){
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

test('all six browser decisions use existing scoped services and issue truthful receipts once',opts,async t=>{
  const {prepare,send,receipts,db,m,pool,drain,sent,h,inbound,check,owner,email}=await fixture(t);
  const shares:string[]=[],removed:string[]=[];
  t.mock.method(Vault.prototype,'allocate',async()=>randomUUID());
  t.mock.method(Vault.prototype,'folder',async()=> 'folder');
  t.mock.method(Vault.prototype,'share',async(folder:string,to:string,role:string)=>{shares.push(folder+' '+to+' '+role);return 'permission'});
  t.mock.method(Vault.prototype,'remove',async(folder:string)=>{removed.push(folder)});
  await pool.query('UPDATE intake_rooms SET sync_due=NULL,client_email=NULL');
  async function approve(action:string,input:Record<string,unknown>={}){
    const {signIn}=await prepare(action,input);
    const {decide}=await signIn();
    const result=await send(decide());
    assert.equal(result.notice,true);
    await assert.rejects(send(decide()));
    return result;
  }
  assert.match((await approve('review_invitation',{email})).upload,/folders\/uploads$/);
  assert.deepEqual(shares,['folder '+email+' reader','uploads '+email+' writer']);
  await approve('review_updates',{enabled:true,voice_notes:true,quiet:{from:21,until:7,zone:'Europe/Rome'}});
  assert.equal((await db.owned(owner,m.id)).voice_notes,true);
  assert.match((await approve('prepare_handoff',{expected_revision:m.revision})).message,/queued/);
  assert.equal(sent.length,0);await drain();assert.equal(sent.length,2);
  assert.equal(shares.length,3);
  inbound('1','Ask founder: Has anyone signed?');await check();
  const [question]=await h.questions(owner,m.id);
  await approve('draft_lawyer_reply',{answer:'No signatures yet.',question_id:question.id});
  await drain();assert.equal(sent[2].text,'No signatures yet.');assert.equal(sent.length,3);
  await approve('revoke_handoff');assert.deepEqual(removed,['folder']);
  await approve('rebuild_review_memory');
  assert.ok((await pool.query("SELECT 1 FROM cr_jobs WHERE kind='memory' AND state='pending'")).rowCount);
  assert.equal(receipts.length,6);
  assert.equal((await pool.query("SELECT 1 FROM drive_actions WHERE via='web' AND outcome IN ('queued','completed') AND notice='queued'")).rowCount,6);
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
  await tool('review_updates',{enabled:false});
  await assert.rejects(send(stopped.unlock));
  for(const sql of ["UPDATE drive_decisions SET expires=now()-interval '1 second'",
    "UPDATE drive_decisions SET payload=jsonb_set(payload,'{data,voice_notes}','true')",
    'UPDATE cr_matters SET revision=revision+1',"UPDATE intake_rooms SET client_email='changed@example.org'"]){
    const {decide}=await (await prepare()).signIn();
    await pool.query(sql);
    await assert.rejects(send(decide()));
  }
});
