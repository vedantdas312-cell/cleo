import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setup} from './handoff-fixture.ts';
import {extractEvidence} from '../src/evidence/index.ts';
import {hash} from '../src/intake/access.ts';
import {matterVault} from '../src/intake/storage.ts';
import {card} from '../src/handoff/index.ts';

test('verified Google setup, automatic Drive layout, nested uploads, scan, version changes and timed counsel access',
  {skip:!process.env.INTAKE_TEST_DATABASE_URL},async t=>{
  const {review,intake,pool,close,env,owner,db}=await setup();
  t.after(close);
  Object.assign(env,{INTAKE_SCAN_URL:'https://scanner.invalid/scan',INTAKE_SCAN_TOKEN:'synthetic'});
  const email='client@example.com',admin='owner@workspace.test';
  const channel={channel:'imessage',isDirect:true};
  const proof=()=>({channel,approval:{actionId:randomUUID(),decidedVia:'keiki_vault'}});
  const folders=new Map<string,any>(),permissions=new Map<string,any[]>();
  const writes:string[]=[];
  let failWriter=true,wrongExpiry=true,unsafe=false,scans=0,downloads=0,revision='r1';
  const binary=()=>Buffer.from(revision==='r2'?'<p>Signed &amp; revised</p>':'Signed terms '+revision);
  const item=(id:string,parent:string,name:string,mimeType:string)=>({id,parents:[parent],driveId:'drive',trashed:false,name,mimeType});
  const nested=item('nested','f2','Signed','application/vnd.google-apps.folder');
  const terms=()=>({...item('terms','nested',revision==='r2'?'Terms.html':'Terms.txt','text/plain'),size:String(binary().length),sha256Checksum:hash(binary()),headRevisionId:revision});
  const acl=(key:string):any[]=>{
    const parent=folders.get(key)?.parents[0];
    const inherited=parent?acl(parent):[{emailAddress:admin,id:'admin',type:'user',role:'organizer'}];
    const local=permissions.get(key)??[];
    return [...inherited.filter(p=>!local.some(x=>x.emailAddress===p.emailAddress)),...local];
  };
  t.mock.method(globalThis,'fetch',async(input:URL|string,init:RequestInit={})=>{
    const url=new URL(String(input)),query=url.searchParams;
    if(url.pathname==='/token')return Response.json({access_token:'synthetic',expires_in:3600});
    if(url.host==='scanner.invalid'){
      scans++;
      const bytes=Buffer.from(await new Response(init.body).arrayBuffer());
      return Response.json({sha256:hash(bytes),clean:true,encrypted:false,safeStructure:true,mime:revision==='r2'?'text/html':'text/plain'});
    }
    assert.equal(url.origin,'https://www.googleapis.com');
    if(url.pathname.endsWith('/about'))return Response.json({user:{emailAddress:admin}});
    const [,key,op,version]=url.pathname.slice('/drive/v3/'.length).split('/');
    if(key==='generateIds')return Response.json({ids:['f'+(++count)]});
    if(op==='permissions'){
      if(init.method==='POST'){
        const data=JSON.parse(String(init.body));
        assert.equal(query.get('sendNotificationEmail'),'false');
        assert.equal(data.type,'user');
        if(failWriter&&data.role==='writer')return new Response(null,{status:403});
        writes.push(key+' '+data.role+' '+data.emailAddress);
        if(wrongExpiry)delete data.expirationTime;
        const id='permission'+writes.length;
        permissions.set(key,[...permissions.get(key)??[],{id,...data}]);
        return Response.json({id});
      }
      if(init.method==='DELETE'){
        permissions.set(key,permissions.get(key)!.filter(p=>p.id!==version));
        return new Response(null,{status:204});
      }
      const list=acl(key);
      if(unsafe&&key==='terms')list.push({type:'anyone',role:'reader'});
      return Response.json({permissions:list});
    }
    if(!key&&init.method==='POST'){
      const data=JSON.parse(String(init.body));
      folderPosts++;
      if(folders.has(data.id))return new Response(null,{status:409});
      folders.set(data.id,{...data,driveId:'drive',trashed:false});
      if(transient){transient=false;return new Response(null,{status:503});}
      return Response.json({id:data.id});
    }
    if(!key){
      assert.equal(query.get('driveId'),'drive');
      if(query.get('q')?.includes("'nested'"))return Response.json({files:[terms()]});
      assert.ok(query.get('q')?.includes("'f2'"));
      if(query.get('pageToken'))return Response.json({files:[item('doc','f2','Notes','application/vnd.google-apps.document')]});
      return Response.json({files:[nested],nextPageToken:'next'});
    }
    if(query.get('alt')==='media'){
      assert.equal(key,'terms');assert.equal(query.get('supportsAllDrives'),'true');assert.ok(!op);downloads++;
      return new Response(binary());
    }
    return Response.json(key==='terms'?terms():key==='nested'?nested:folders.get(key));
  });
  let count=0,transient=true,folderPosts=0;
  const call=(action:string,data:Record<string,unknown>,context?:any):Promise<any>=>review.tool(owner,action,data,context);
  const {matter_id}=await call('open_review',{objective:'Review all signed agreements',request_id:'drive-setup'});
  const invite=()=>call('review_invitation',{matter_id,email});
  const first=(await invite()).approval_input;
  await assert.rejects(call('approve_review_action',first,{channel,preflight:true}));
  assert.equal(folders.size,0);
  await assert.rejects(call('approve_review_action',{...first,approval:proof().approval},{channel}));
  await assert.rejects(call('approve_review_action',first,proof()));
  await assert.rejects(intake.connect(owner,matter_id,email,0));
  // Transient setup retried on the same IDs. The writer permission rejection
  // was not retried, and the original reader grant was rolled back.
  assert.equal(folderPosts,5);
  assert.equal(folders.size,4);
  assert.equal(count,4);
  assert.equal(writes.length,1);
  assert.equal((await intake.links(owner,matter_id)).connected,false);
  await assert.rejects(intake.refresh(owner,matter_id,true));
  assert.equal((await intake.links(owner,matter_id)).connected,false);
  assert.ok(!acl('f1').some(p=>p.emailAddress===email));
  failWriter=false;
  const result=await intake.connect(owner,matter_id,email,0);
  assert.equal(result.upload,'https://drive.google.com/drive/folders/f2');
  assert.equal(result.folder,'https://drive.google.com/drive/folders/f1');
  const destination=await invite();
  assert.equal(destination.upload,result.upload);
  assert.equal(destination.folder,undefined);
  assert.equal((await call('review_invitation',{matter_id,destination:'matter'})).folder,result.folder);
  assert.deepEqual([...folders.values()].slice(1).map(f=>f.name).sort(),['01 Client Documents','02 Teya Review & Findings','03 Drafts & Revisions']);
  assert.deepEqual(writes,['f1 reader '+email,'f1 reader '+email,'f2 writer '+email]);
  assert.equal(acl('f4').find(p=>p.emailAddress===email).role,'reader');
  await intake.poll();
  const status=await call('review_uploads',{matter_id});
  assert.equal(status.files,2);assert.equal(status.added,0);assert.equal(status.unsupported,1);
  assert.equal(status.progress.pendingUploads[0].name,'Notes');
  const {rows:[file]}=await pool.query('SELECT receipt FROM cr_files WHERE matter=$1',[matter_id]);
  assert.equal(file.receipt.location,'Signed / Terms.txt');
  await assert.rejects(intake.download('other',matter_id,file.receipt.driveId));
  unsafe=true;
  await assert.rejects(intake.download(owner,matter_id,file.receipt.driveId));
  unsafe=false;
  assert.equal(downloads,0);
  const stream=await intake.download(owner,matter_id,file.receipt.driveId);
  assert.equal(await new Response(stream).text(),binary().toString());
  assert.equal(scans,1);assert.equal(downloads,1);
  revision='r2';
  // A pre-upgrade unsupported Drive entry has no validated size. It must
  // become downloadable under the same revision when support is added.
  await pool.query(`INSERT INTO intake_receipts(id,room,name,mime,size,stage,drive_id,revision,sha256,source_id)
    SELECT gen_random_uuid(),id,'Signed / Terms.html','text/plain',0,'unsupported','terms:r2','r2',$2,'terms'
    FROM intake_rooms WHERE matter=$1`,[matter_id,hash(binary())]);
  assert.equal((await intake.refresh(owner,matter_id)).added,1);
  assert.equal((await db.owned(owner,matter_id)).sealed,false);
  const {rows:[updated]}=await pool.query('SELECT receipt FROM cr_files WHERE matter=$1 AND digest=$2',[matter_id,hash(binary())]);
  const html=await intake.download(owner,matter_id,updated.receipt.driveId);
  const rows=[];
  for await(const row of extractEvidence(html,updated.receipt.name))rows.push(row);
  assert.equal(rows[0].text.trim(),'Signed & revised');
  assert.equal(rows[0].sha256,hash(binary()));
  assert.equal(scans,2);
  const until=new Date(Date.now()+86400000);
  await pool.query('INSERT INTO drive_grants(id,room,email,expires) SELECT gen_random_uuid(),id,$2,$3 FROM intake_rooms WHERE matter=$1',[matter_id,card.email,until]);
  const vault=await matterVault(pool,env,owner,matter_id);
  await assert.rejects(vault.share('f1',card.email,'reader',until));
  assert.ok(!acl('f1').some(p=>p.emailAddress===card.email));
  wrongExpiry=false;
  await vault.share('f1',card.email,'reader',until);
  for(const key of folders.keys())assert.equal(acl(key).find(p=>p.emailAddress===card.email).expirationTime,until.toISOString());
  await vault.remove('f1',card.email);
  assert.ok(!acl('f2').some(p=>p.emailAddress===card.email));
  await vault.share('f1',card.email,'reader',until);
  // A new grant must not silently extend an active timed permission.
  await pool.query("UPDATE drive_grants SET expires=now()-interval '1 minute' WHERE email=$1",[card.email]);
  await pool.query('INSERT INTO drive_grants(id,room,email,expires) SELECT gen_random_uuid(),id,$2,NULL FROM intake_rooms WHERE matter=$1',[matter_id,card.email]);
  const ongoing=await matterVault(pool,env,owner,matter_id);
  await assert.rejects(ongoing.share('f1',card.email,'writer',null));
  await assert.rejects(ongoing.share('f1','other@example.org','reader',null));
  const previous=acl('f1').find(p=>p.emailAddress===card.email);
  await assert.rejects(ongoing.folder('drive','f1'));
  await assert.rejects(ongoing.share('f1',card.email,'reader',null));
  assert.equal(acl('f1').find(p=>p.emailAddress===card.email).id,previous.id);
  // Simulate a list response that retains a naturally expired ACL entry.
  previous.expirationTime=new Date(Date.now()-60000).toISOString();
  await ongoing.folder('drive','f1');
  const replacement=await ongoing.share('f1',card.email,'reader',null);
  assert.notEqual(replacement,previous.id);
  assert.equal(acl('f1').filter(p=>p.emailAddress===card.email).length,1);
  for(const key of folders.keys()){
    const granted=acl(key).find(p=>p.emailAddress===card.email);
    assert.equal(granted.role,'reader');assert.equal(granted.expirationTime,undefined);
  }
  await ongoing.remove('f1',card.email);
  assert.ok(!acl('f2').some(p=>p.emailAddress===card.email));
});
