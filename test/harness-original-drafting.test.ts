import test from 'node:test';
import assert from 'node:assert/strict';
import {DraftSkillGate,draftSkillRoute} from '../src/draft-skill-gate.ts';
import {LegalSkillLibrary} from '../src/legal-skills.ts';
import {repairSection,reviseParagraphs,wordBlocks} from '../src/harness/compose.ts';
import {requiredSkills,validateScope,type Scope} from '../src/harness/plan.ts';
import {createVerifiedHarnessDraft} from '../src/harness/drafts.ts';

const caller={agent:'test',line:'line',auth:'signed' as const,owner:'user',messageId:'turn'};
test('narrow edits preserve unaffected text and reject ambiguous or cascading edits',()=>{
  const original={title:'Agreement',blocks:[
    {kind:'heading' as const,text:'Survival'},
    {kind:'paragraph' as const,text:'Three years per disclosure. Trade secrets while protected.'},
    {kind:'paragraph' as const,text:'Three years from signing. No waiver. No waiver.'},
  ]};
  const result=reviseParagraphs(original,[{before:'Three years per disclosure',after:'Two years per disclosure'}]);
  assert.equal(result.blocks[1].text,'Two years per disclosure. Trade secrets while protected.');
  assert.deepEqual(result.blocks[2],original.blocks[2]);
  assert.deepEqual(reviseParagraphs(original,[{before:'Survival\n'+original.blocks[1].text,after:'Survival\n'+result.blocks[1].text}]),result);
  assert.throws(()=>reviseParagraphs(original,[{before:'Survival\n'+original.blocks[1].text,after:'Payment\nNew language'}]));
  for(const before of ['Three years','Survival','No waiver','missing','']){
    assert.throws(()=>reviseParagraphs(original,[{before,after:'New'}]));
  }
  assert.throws(()=>reviseParagraphs(original,[{before:'per disclosure',after:'from delivery'},{before:'from delivery',after:'later'}]));
  assert.equal(reviseParagraphs(original,[{before:'per disclosure',after:'at $100'}]).blocks[1].text,'Three years at $100. Trade secrets while protected.');
});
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

test('a narrow review repair cannot change a different clause, the heading or the signatures',()=>{
  const heading=(text:string)=>({kind:'heading' as const,text});
  const paragraph=(text:string)=>({kind:'paragraph' as const,text});
  const draft={title:'Agreement',blocks:[
    heading('3. Logo'),paragraph('Remove the logo from all media within seven days.'),
    heading('5. Data'),paragraph('Some data.'),paragraph('A second paragraph.'),
    heading('Signatures'),paragraph('Signature: ____'),
  ]};
  const reason='Section 5 narrows the agreed restriction.';
  const edit=repairSection(draft,[reason]);
  assert.ok(edit);
  assert.equal(edit.heading,'5. Data');
  assert.deepEqual(edit.replace(['All data.']).blocks,[
    ...draft.blocks.slice(0,3),paragraph('All data.'),...draft.blocks.slice(5),
  ]);
  assert.equal(draft.blocks[3].text,'Some data.');
  assert.deepEqual(edit.replace(['5. Data','All data.']),edit.replace(['All data.']));
  assert.throws(()=>edit.replace(['5. Data']));
  assert.equal(repairSection({...draft,blocks:[...draft.blocks,heading('5. Again')]},[reason]),undefined);
  for(const issues of [[reason,reason],['Section 5 and Section 3 overlap.'],['Section 5.2 is unclear.'],
    ['Section 5 requires a different summary.'],['Fix the agreement.'],['Section 10 has a gap.']]){
    assert.equal(repairSection(draft,issues),undefined);
  }
});

test('intake checks a repeated date against the actual signed turn and leaves unverified or deferred points open',async()=>{
  const {intake}=await import('../src/harness/plan.ts');
  const library=new LegalSkillLibrary();
  const confirmed='The trial begins May 12, 2027.';
  const date='Is May 12, 2027 the start date?';
  const deferred='Supplier retention is unknown.';
  const pending='Who handles delivery?';
  async function check(message:string,gaps:string[],answer:object){
    const task={key:'trial',group:'g',type:'commercial_agreement',action:'prepare',delivery:'here',authority:false,
      immediate:true,objective:'Draft trial agreement',decision:'Working copy',gaps,specialists:[]};
    return intake(async input=>{
      const data=JSON.parse(input.prompt);
      if(data.gapCheck)return JSON.stringify({answers:[answer]});
      return JSON.stringify({goal:'Agreement',depth:'brief',facts:[],tasks:[task],
        question:{task:'trial',text:gaps[0],choices:[]}});
    },library,{caller,turns:[{id:'turn',createdAt:'2026-01-01',text:'Write a working draft now. '+message}],results:[]},
    [],undefined,new AbortController().signal);
  }
  const exact=await check(confirmed,[date],{index:0,status:'confirmed',quote:confirmed});
  assert.equal(exact.question,null);
  assert.deepEqual(exact.tasks[0].gaps,[]);
  for(const quote of ['The trial starts May 12, 2027.','The trial begins','May 12']){
    assert.deepEqual((await check(confirmed,[date],{index:0,status:'confirmed',quote})).tasks[0].gaps,[date]);
  }
  const unknown=await check(deferred,['Does the supplier retain inputs?',pending],{index:0,status:'deferred',quote:deferred});
  assert.equal(unknown.question?.text,pending);
  assert.equal(unknown.tasks[0].gaps.length,2);
});
