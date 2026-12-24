import test from 'node:test';
import assert from 'node:assert/strict';
import {LegalSkillLibrary} from '../src/legal-skills.ts';
import {intake,TaskContinuityError,validateScope,type RecordOfWork,type Run,type Scope,type Task} from '../src/harness/plan.ts';

const caller={agent:'teya',line:'line',auth:'signed' as const,owner:'owner',messageId:'b'};
const gap='Which company publishes this document?';
const task=(key:string,type:Task['type'],objective:string):Task=>({
  key,type,group:'website',objective,action:'wait',delivery:'here',authority:null,immediate:null,
  gaps:[gap],decision:'Waiting for details.',specialists:[],
});
const terms=task('terms','terms_of_use','Prepare Terms of Service.');
const privacy=task('privacy','privacy_policy','Prepare the Privacy Policy.');
const cookies=task('cookies','cookie_notice','Prepare the Cookie Notice.');
const genericGap='What would you like prepared or reviewed?';
const placeholder={...task('scope_request','answer','Determine what is needed to scope the request.'),gaps:[genericGap]};
const ask=(t:Task)=>({task:t.key,text:t.gaps[0],choices:[]});
const plan=(tasks:Task[],question:Scope['question']=null):Scope=>({
  goal:'Prepare the website documents.',facts:['Keep payments in scope.'],depth:'Concise',tasks,question,
});
const state=(prior:Scope):RecordOfWork=>({
  caller,scope:prior,results:[],turns:[
    {id:'a',text:'Prepare Terms of Service, a Privacy Policy, and a Cookie Notice for Cedar Studio.',createdAt:'2026-01-01'},
    {id:'b',text:'Only the Terms of Service for Cedar Studio, please.',createdAt:'2026-01-02'},
  ],
});
const prepare=(t:Task):Task=>({...t,action:'prepare',gaps:[]});
const pause=(t:Task):Task=>({...t,action:'pause',delivery:'hold'});
const model=(s:Scope)=>JSON.stringify({...s,tasks:s.tasks.map(t=>({...t,authority:false,immediate:false}))});
const library=new LegalSkillLibrary();
const planWith=(run:Run,prior:RecordOfWork)=>intake(run,library,prior,[],undefined,new AbortController().signal);

test('an explicit additional NDA keeps the existing one and requires another key',async()=>{
  const a=prepare(task('nda_a','nda','Agreement for Vendor A.'));
  const b=prepare(task('nda_b','nda','Agreement for Vendor B.'));
  const prior=state(plan([a]));
  prior.planned=1;
  prior.turns[1].text='Please also draft another NDA.';
  let count=0;
  const result=await planWith(async({prompt})=>{
    assert.deepEqual(JSON.parse(prompt).requiredDocumentTypes,['nda','nda']);
    return model(plan(++count===1?[a]:[a,b]));
  },prior);
  assert.equal(count,2);
  assert.deepEqual(result.tasks.map(t=>t.key),['nda_a','nda_b']);
});

test('a planner cannot omit an early hold even without a complete document list',async()=>{
  const nda=prepare(task('nda','nda','Vendor NDA.'));
  const prior:RecordOfWork={caller,results:[],turns:[
    {id:'a',text:'I need some help with a vendor NDA and a privacy policy.',createdAt:'2026-01-01'},
    {id:'b',text:'Hold the NDA.',heldDocumentTypes:['nda'],createdAt:'2026-01-02'},
  ]};
  let attempts=0;
  const result=await planWith(async({prompt})=>{
    if(++attempts===1)return model(plan([prepare(privacy)]));
    assert.deepEqual(JSON.parse(prompt).correction,{reason:'missing_hold',taskKeys:['nda']});
    return model(plan([prepare(privacy),nda]));
  },prior);
  assert.deepEqual(result.tasks.map(t=>[t.key,t.action,t.delivery]),[
    ['privacy','prepare','here'],['nda','pause','hold'],
  ]);
  await assert.rejects(planWith(async()=>model(plan([prepare(privacy)])),prior),TaskContinuityError);
});

test('a mixed addition counts another NDA without doubling the unqualified document',async()=>{
  const a=prepare(task('nda_a','nda','Agreement for Vendor A.'));
  const b=prepare(task('nda_b','nda','Agreement for Vendor B.'));
  for(const [request,existing] of [
    ['Please also draft another NDA and a privacy policy.',[a]],
    ['Please also draft a privacy policy and an additional NDA.',[a,prepare(privacy)]],
  ] as const){
    const prior=state(plan([...existing]));
    prior.planned=1;
    prior.turns[1].text=request;
    const result=await planWith(async({prompt})=>{
      assert.deepEqual(JSON.parse(prompt).requiredDocumentTypes.sort(),['nda','nda','privacy_policy']);
      return model(plan([a,b,prepare(privacy)]));
    },prior);
    assert.deepEqual(result.tasks.map(t=>t.key),['nda_a','nda_b','privacy']);
  }
});

test('adding a policy preserves two distinct NDAs and their separate permissions',async()=>{
  const a=prepare(task('nda_a','nda','Agreement for Vendor A.'));
  const b=pause(task('nda_b','nda','Agreement for Vendor B.'));
  const prior=state(plan([a,b]));
  prior.planned=1;
  prior.turns[1].text='Please also draft a privacy policy.';
  const result=await planWith(async({prompt})=>{
    assert.deepEqual(JSON.parse(prompt).requiredDocumentTypes,['nda','nda','privacy_policy']);
    return model(plan([a,b,prepare(privacy)]));
  },prior);
  assert.deepEqual(result.tasks.map(t=>[t.key,t.action]),[['nda_a','prepare'],['nda_b','pause'],['privacy','prepare']]);
});

test('a Terms-only follow-up restores the unique pending key and corrects omissions of the other website documents',async()=>{
  const prior=state(plan([terms,privacy,cookies],ask(terms)));
  const proposed={...prepare(terms),key:'terms_of_service'};
  let attempts=0;
  const result=await planWith(async({prompt})=>{
    ++attempts;
    const input=JSON.parse(prompt);
    assert.equal(input.turns.length,2);
    if(attempts===1)return model(plan([proposed]));
    assert.deepEqual(input.correction,{reason:'missing',taskKeys:['privacy','cookies']});
    return model(plan([proposed,pause(privacy),pause(cookies)]));
  },prior);
  assert.equal(attempts,2);
  assert.deepEqual(result.tasks.map(({key,action,delivery})=>[key,action,delivery]),[
    ['terms','prepare','here'],['privacy','pause','hold'],['cookies','pause','hold'],
  ]);
});

test('the restored key also binds the new clarification to the existing task',async()=>{
  const prior=state(plan([terms],ask(terms)));
  const proposed={...terms,key:'terms_service'};
  const result=await planWith(async()=>model(plan([proposed],ask(proposed))),prior);
  assert.equal(result.tasks[0].key,'terms');
  assert.equal(result.question?.task,'terms');
});

test('a concrete document request replaces a pure unresolved scoping placeholder',async()=>{
  const variant={...placeholder,objective:'Confirm the desired deliverables.',
    gaps:['Which documents should I draft for you?']};
  for(const intakeTask of [placeholder,variant]){
    const prior=state(plan([intakeTask],ask(intakeTask)));
    const result=await planWith(async({prompt})=>{
      assert.equal(JSON.parse(prompt).replaceableIntakeKey,'scope_request');
      return model(plan([prepare(terms)]));
    },prior);
    assert.deepEqual(result.tasks.map(t=>t.key),['terms']);
  }
});

test('Terms intake aliases can replace a generic placeholder without treating unrelated payment terms as a document request',()=>{
  const prior=state(plan([placeholder],ask(placeholder)));
  const next=plan([prepare(terms)]);
  const latest=prior.turns.at(-1)!;
  for(const text of ['Only the T&C now.', 'Please draft the T&Cs.', 'Please prepare the TOS.']){
    latest.text=text;
    assert.doesNotThrow(()=>validateScope(next,prior));
  }
  for(const text of ['Confirm the payment terms for the NDA.', 'Confirm the payment terms only.', 'No terms, only privacy.',
    'No T&C. Only a privacy policy.', 'Please draft the privacy policy without Terms of Service.']){
    latest.text=text;
    assert.throws(()=>validateScope(next,prior),{name:'TaskContinuityError',reason:'missing'});
  }
});

test('placeholder retirement preserves substantive answers, protected tasks, and delivery records',()=>{
  const result:RecordOfWork['results'][number]={key:placeholder.key,revision:1,version:1,
    status:'accepted',working:false,skills:[]};
  const prior=state(plan([placeholder],ask(placeholder)));
  const next=plan([prepare(terms)]);
  const substantive={...placeholder,objective:'Explain whether Stripe is available.',gaps:['Where is your company registered?']};
  const held={...placeholder,delivery:'hold' as const};
  for(const record of [
    state(plan([substantive],ask(substantive))),state(plan([held],ask(held))),
    {...prior,results:[result]}, {...prior,unresolved:[result]},
    {...prior,questionStatus:'unknown' as const},
    {...prior,turns:[prior.turns[0],{...prior.turns[1],pollId:'poll'}]},
  ])assert.throws(()=>validateScope(next,record),{name:'TaskContinuityError',reason:'missing'});
});

test('key repair does not guess among multiple documents or change an existing task type',async()=>{
  const copy={...terms,key:'other_terms'};
  const prior=state(plan([terms,copy],ask(terms)));
  const changed={...prepare(terms),key:'terms_service'};
  let attempts=0;
  await assert.rejects(planWith(async()=>{
    ++attempts;
    return model(plan([changed,pause(copy)]));
  },prior),error=>error instanceof TaskContinuityError&&error.reason==='missing');
  assert.equal(attempts,2);
  assert.throws(()=>validateScope(plan([{...prepare(terms),type:'answer'},pause(copy)]),prior),
    {name:'TaskContinuityError',reason:'type_changed'});
  assert.throws(()=>validateScope(plan([prepare(terms),pause(terms),pause(copy)]),prior),
    {name:'TaskContinuityError',reason:'duplicate'});
});

test('a request for a separate document cannot be silently merged into existing intake',async()=>{
  const prior=state(plan([terms],ask(terms)));
  prior.turns.at(-1)!.text='Please prepare a separate Terms of Service for Juniper Studio.';
  const separate={...prepare(terms),key:'juniper_terms'};
  const result=await planWith(async({prompt})=>{
    const correction=JSON.parse(prompt).correction;
    return model(correction?plan([pause(terms),separate]):plan([separate]));
  },prior);
  assert.deepEqual(result.tasks.map(({key,action})=>[key,action]),[['terms','pause'],['juniper_terms','prepare']]);
});

test('key repair keeps held and previously delivered tasks subject to their recorded identities',async()=>{
  const changed={...prepare(terms),key:'terms_service'};
  const held={...terms,delivery:'hold' as const};
  const accepted:RecordOfWork['results'][number]={key:terms.key,revision:1,version:1,
    status:'accepted',working:false,skills:[]};
  for(const prior of [state(plan([held],ask(held))),{...state(plan([terms],ask(terms))),results:[accepted]}]){
    await assert.rejects(planWith(async()=>model(plan([changed])),prior),
      {name:'TaskContinuityError',reason:'missing'});
  }
});

test('recovered context carries restrictions without authorizing a draft or leaking legacy notices',async()=>{
  const held={...terms,delivery:'hold' as const};
  const prior=state(plan([held],ask(held)));
  const legacy={id:'legacy',text:'[Background task 01234567 (worker) finished. Internal only.]',createdAt:'2026-01-01'};
  prior.turns.splice(1,0,legacy);
  const latest=prior.turns.at(-1)!;
  latest.text='The product is Cedar.';
  latest.context=[
    {id:'older',text:'Draft the terms now. Do not send anything to a third party.',createdAt:'2026-01-01'},
    {...legacy,id:'legacy-copy'},
  ];
  const proposed={...terms,action:'prepare' as const};
  const result=await planWith(async({prompt})=>{
    const data=JSON.parse(prompt);
    assert.ok(!prompt.includes('Internal only'));
    assert.deepEqual(data.turns.at(-1).context,[latest.context![0]]);
    return JSON.stringify({...plan([proposed]),tasks:[{...proposed,immediate:true,authority:true}]});
  },prior);
  assert.equal(result.tasks[0].action,'wait');
  assert.equal(result.tasks[0].delivery,'hold');
  assert.equal(result.tasks[0].authority,null);
  assert.equal(result.tasks[0].immediate,null);
});

test('a recovered client hold survives a planner that asks about or tries to draft the paused task',async()=>{
  for(const proposed of [terms,prepare(terms)]){
    const prior=state(plan([terms,privacy],ask(privacy)));
    const turn=prior.turns.at(-1)!;
    turn.text='Okay, I will wait.';
    turn.recoveredPauses=[{task:terms.key,id:'hold',createdAt:'2026-01-01T10:00Z',text:'Pause the terms.'}];
    const result=await planWith(async()=>model(plan([proposed,privacy],ask(terms))),prior);
    assert.deepEqual(result.tasks.map(t=>[t.action,t.delivery]),[['pause','hold'],['wait','here']]);
    assert.deepEqual(result.question,ask(privacy));
    assert.throws(()=>validateScope(plan([prepare(terms),prepare(privacy)]),prior),/hold/i);
  }
});

test('intake asks for one decision and preserves the remaining gaps',async()=>{
  const prior=state(plan([privacy],ask(privacy)));
  const choices={header:'Users',question:'Who is this for?',options:[{label:'Teams'},{label:'Individuals'}]};
  const run:Run=async({system,responseSchema})=>{
    assert.match(system,/one question at a time/i);
    assert.equal(JSON.parse(JSON.stringify(responseSchema)).properties.question.anyOf[0].properties.questions.maxItems,1);
    return JSON.stringify({...JSON.parse(model(plan([privacy]))),question:{task:privacy.key,questions:[choices]}});
  };
  const result=await planWith(run,prior);
  assert.deepEqual(result.question?.choices,['Teams','Individuals']);
});

test('a same-type replacement for a held document gets one targeted correction',async()=>{
  const prior=state(plan([terms,privacy],ask(privacy)));
  const turn=prior.turns.at(-1)!;
  turn.recoveredPauses=[{task:terms.key,id:'hold',createdAt:'2026-01-01T10:00Z',text:'Hold the terms.'}];
  const duplicate=plan([pause(terms),prepare(privacy),{...prepare(terms),key:'other_terms'}]);
  let attempts=0;
  const result=await planWith(async({prompt})=>{
    if(++attempts===1)return model(duplicate);
    assert.deepEqual(JSON.parse(prompt).correction,{reason:'held_replacement',taskKeys:['terms']});
    return model(plan([pause(terms),prepare(privacy)]));
  },prior);
  assert.equal(attempts,2);
  assert.equal(result.tasks[0].action,'pause');
  await assert.rejects(planWith(async()=>model(duplicate),prior),{name:'TaskContinuityError',reason:'held_replacement'});
});

test('a follow-up arriving before the previous plan saves cannot bypass a hold',async()=>{
  const prior=state(plan([terms,privacy],ask(privacy)));
  prior.planned=1;
  const second=prior.turns[1];
  second.text='Hold the terms.';
  second.recoveredPauses=[{...second,task:terms.key}];
  prior.turns.push({id:'c',text:'Our company is Cedar Studio.',createdAt:'2026-01-03'});
  const unsafe=plan([prepare(terms),prepare(privacy)]);
  assert.throws(()=>validateScope(unsafe,prior),/hold/i);
  const fixed=await planWith(async()=>model(unsafe),prior);
  assert.deepEqual(fixed.tasks.map(t=>[t.action,t.delivery]),[['pause','hold'],['prepare','here']]);
});

test('a saved hold rejects a substitute on a later reply but keeps an established second document',async()=>{
  const existing={...prepare(terms),key:'second_terms',objective:'Terms for a second product.'};
  const held=pause(terms);
  const prior=state(plan([held,existing,privacy],ask(privacy)));
  prior.planned=1;
  prior.turns.at(-1)!.text='The company is Cedar Studio.';
  const safe=plan([held,existing,prepare(privacy)]);
  const substitute={...prepare(terms),key:'replacement'};
  await assert.rejects(planWith(async()=>model(plan([...safe.tasks,substitute])),prior),
    {name:'TaskContinuityError',reason:'held_replacement'});
  const result=await planWith(async()=>model(safe),prior);
  assert.deepEqual(result.tasks.map(t=>t.action),['pause','prepare','prepare']);
});
