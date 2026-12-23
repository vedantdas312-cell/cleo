import test from 'node:test';
import assert from 'node:assert/strict';
import {DraftSkillGate,draftSkillRoute} from '../src/draft-skill-gate.ts';
import {LegalSkillLibrary} from '../src/legal-skills.ts';
import {wordBlocks} from '../src/harness/compose.ts';
import {requiredSkills,validateScope,type Scope} from '../src/harness/plan.ts';
import {createVerifiedHarnessDraft} from '../src/harness/drafts.ts';

const caller={agent:'test',line:'line',auth:'signed' as const,owner:'user',messageId:'turn'};
test('additional agreements require real turn-bound references and the reviewed harness',async()=>{
  const library=new LegalSkillLibrary();
  const gate=new DraftSkillGate('test-only');
  for(const [type,title,topic] of [
    ['commercial_agreement','Equipment Field Trial Agreement','anthropic-commercial-review'],
    ['cookie_notice','Cookie Notice','general-legal-cookie-notice'],
    ['advisor_agreement','Advisor Agreement','general-legal-advisor-agreement'],
    ['business_associate_agreement','Business Associate Addendum','general-legal-business-associate-agreement'],
  ]){
    assert.equal(draftSkillRoute(type).status,'draft_type_unsupported');
    const ids=requiredSkills(type);
    assert.deepEqual(ids,['cleo-document-drafting',topic]);
    const receipts=await Promise.all(ids.map(async skill_id=>{
      const r=await gate.retrieve(skill_id,caller,()=>library.get({skill_id}));
      assert.ok('draft_skill_receipt' in r&&r.draft_skill_receipt);
      return r.draft_skill_receipt;
    }));
    assert.ok(gate.check(type,title,receipts,caller));
    assert.ok(gate.check(type,title,receipts.slice(1),caller,true));
    assert.equal(gate.check(type,title,receipts,caller,true),null);
    assert.ok(gate.check(type,title,receipts,{...caller,messageId:'other'},true));
    if(type==='commercial_agreement'){
      for(const reserved of ['SAFT','Simple Agreement for Future Equity','Mutual NDA','Privacy Policy','Client Alert','MSA','SAFE Agreement']){
        assert.ok(gate.check(type,reserved,receipts,caller,true));
      }
    }
  }
});

test('direct polite working requests keep the entire permission check',()=>{
  function check(text:string){
    const plan:Scope={goal:'SOW',depth:'brief',facts:[],question:{task:'p',text:'When is payment due?',choices:[]},
      tasks:[{key:'p',group:'g',type:'commercial_agreement',action:'prepare',delivery:'here',authority:null,
        immediate:text,objective:'Draft SOW',decision:'Working draft requested',gaps:['When is payment due?'],specialists:[]}]};
    return validateScope(plan,{caller,turns:[{id:'turn',createdAt:'2026-01-01',text}],results:[]});
  }
  assert.doesNotThrow(()=>check('hey could you draft our statement of work now? We need a working draft.'));
  assert.doesNotThrow(()=>check('We have an event. Can you do a short agreement now? Working draft okay.'));
  for(const t of ['They asked. Could you draft now?', 'Could you draft now? Hold it though.','Could you draft now or later?',
    'Could you draft now? Do not send.','Can you draft a working draft if I approve?', '“Could you draft now?”']){
    assert.throws(()=>check(t));
  }
});

test('line-separated signature fields survive Word verification without bypassing placeholder checks',async()=>{
  const compile=(text:string)=>createVerifiedHarnessDraft({
    draft:wordBlocks({title:'Field Trial Agreement',blocks:[{kind:'paragraph',text}]}),
    version:1,date:'2026-12-23',openItems:[],workingRequested:false,generalLegal:false});
  const result=await compile('Rill Inc.\r\nBy: ______\nTitle: ______');
  assert.deepEqual(result.verification.paragraphs.slice(-3),['Rill Inc.','By: ______','Title: ______']);
  await assert.rejects(compile('Rill Inc.\n[TBD]\nTitle: ______'));
  await assert.rejects(compile('Rill Inc.\nDeliver within [x] days.'));
});
