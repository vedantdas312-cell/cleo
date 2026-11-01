import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { GoogleMeet } from '../src/google-meet.ts';

test('Meet returns only verified OPEN spaces, isolates owners and reuses durable request IDs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cleo-meet-'));let writes=0;
  const fetchImpl:typeof fetch=async(url,init)=>{
    assert.equal(init?.redirect,'error');
    if(init?.method==='POST') {writes++;assert.deepEqual(JSON.parse(String(init.body)),{config:{accessType:'OPEN',entryPointAccess:'ALL'}});}
    return Response.json({name:'spaces/test',meetingUri:'https://meet.google.com/abc-defg-hij',config:{accessType:'OPEN'}});
  };
  const path=join(dir,'meet.sqlite');let meet=new GoogleMeet(path,async()=>'test',fetchImpl);
  try {
    const result=await meet.create('alice',{request_id:'message-1'});
    assert.equal(result.status,'created');assert.equal(result.invitations_sent,false);assert.equal(writes,1);
    meet.close();meet=new GoogleMeet(path,async()=>'test',fetchImpl);
    assert.deepEqual(await meet.create('alice',{request_id:'message-1'}),result);assert.equal(writes,1);
    await meet.create('bob',{request_id:'message-1'});assert.equal(writes,2);
  } finally {meet.close();rmSync(dir,{recursive:true,force:true});}
});

test('uncertain creation and restrictive readback never invent links or replay writes',async()=>{
  for(const failure of ['timeout','restricted','bad-url']){
    let writes=0;const meet=new GoogleMeet(':memory:',async()=>'test',async(_url,init)=>{
      if(init?.method==='POST')writes++;
      if(failure==='timeout')throw new Error('ambiguous');
      return Response.json({name:'spaces/test',meetingUri:failure==='bad-url'?'https://evil.example':'https://meet.google.com/abc-defg-hij',config:{accessType:failure==='restricted'?'RESTRICTED':'OPEN'}});
    });
    try {
      const result=await meet.create('u',{request_id:'one'});
      assert.equal(result.status,'needs_inspection');assert.equal(result.url,undefined);
      await meet.create('u',{request_id:'one'});assert.equal(writes,1);
    } finally {meet.close();}
  }
});
