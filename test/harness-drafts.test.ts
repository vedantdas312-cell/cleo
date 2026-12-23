import test from 'node:test';
import assert from 'node:assert/strict';
import { compileHarnessDraft, createVerifiedHarnessDraft, verifyHarnessDraftDocx } from '../src/harness/drafts.ts';
import { DocumentError } from '../src/docx.ts';

const base = {
  draft: { title: 'Services agreement', blocks: [
    { kind: 'heading' as const, text: 'Services' },
    { kind: 'paragraph' as const, text: 'Provider will deliver the agreed services.' },
  ] },
  version: 2,
  date: '2026-12-23',
  openItems: [],
  workingRequested: false,
  generalLegal: false,
};

test('compiles a dated and versioned counsel-review draft', () => {
  const result = compileHarnessDraft(base);
  assert.equal(result.title, base.draft.title);
  assert.equal(result.blocks[0].text, 'Version 2 · 2026-12-23 · Counsel review required');
  assert.equal(result.blocks[1].text, 'Services');
});

test('open items require an explicit working request and attach only to existing headings', () => {
  const openItems = [{ section: 'Services', question: 'Which services are included?' }];
  assert.throws(() => compileHarnessDraft({ ...base, openItems }), DocumentError);
  assert.throws(() => compileHarnessDraft({ ...base, workingRequested: true, openItems: [{ section: 'Fees', question: 'What amount?' }] }), DocumentError);
  const result = compileHarnessDraft({ ...base, workingRequested: true, openItems });
  assert.equal(result.blocks[1].text, 'WORKING DRAFT — DO NOT SIGN OR PUBLISH');
  assert.match(result.blocks[2].text, /^Services \[Open item: Which services are included\?\]$/u);
  assert.deepEqual(result.blocks.slice(-2).map(block => block.text), ['Open items', 'Services: Which services are included?']);
});

test('General Legal adaptation removes only its known footer and ends with the Teya disclaimer', () => {
  const footer = 'This template was prepared and made publicly available by General Legal, PC ("General Legal"). It is provided for general reference purposes only and does not constitute, and should not be construed as, legal advice, or an endorsement or review of any particular transaction in which it is used. Use of this template does not create an attorney-client relationship with General Legal. General Legal has not reviewed, and takes no position on, any modifications made to this document or the deal terms it is used to document.';
  const result = compileHarnessDraft({ ...base, generalLegal: true, draft: { ...base.draft, blocks: [
    ...base.draft.blocks,
    { kind: 'paragraph', text: 'Source credit: Open Templates Initiative, adapted.' },
    { kind: 'paragraph', text: footer },
  ] } });
  assert.match(result.blocks.at(-1)!.text, /^Please note — This document was prepared with the assistance of Teya/u);
  assert.ok(result.blocks.some(block => block.text === 'Source credit: Open Templates Initiative, adapted.'));
  assert.ok(result.blocks.every(block => !block.text.includes('This template was prepared and made publicly available by General Legal')));
});

test('requested open items and the mandatory General Legal ending can coexist without bypassing placeholder checks', () => {
  const result = compileHarnessDraft({ ...base, generalLegal: true, workingRequested: true,
    openItems: [{ section: 'Services', question: 'Which services are included?' }] });
  assert.equal(result.blocks[1].text, 'WORKING DRAFT — DO NOT SIGN OR PUBLISH');
  assert.match(result.blocks[2].text, /\[Open item: Which services are included\?\]/u);
  assert.match(result.blocks.at(-1)!.text, /^Please note —/u);
  assert.throws(() => compileHarnessDraft({ ...base, workingRequested: true,
    openItems: [{ section: 'Services', question: 'Which services are [TBD]?' }] }), DocumentError);
  assert.throws(() => compileHarnessDraft({ ...base, generalLegal: true, draft: { ...base.draft, blocks: [
    ...base.draft.blocks, { kind: 'paragraph', text: 'General Legal credit, adapted.' },
  ] } }), DocumentError);
});

test('rejects invalid date, unresolved placeholders, and unchanged draft versions', () => {
  assert.throws(() => compileHarnessDraft({ ...base, date: '2026-02-30' }), DocumentError);
  assert.throws(() => compileHarnessDraft({ ...base, draft: { ...base.draft, blocks: [...base.draft.blocks, { kind: 'paragraph', text: 'Payment is due within [number] days.' }] } }), DocumentError);
  assert.throws(() => compileHarnessDraft({ ...base, previous: base.draft }), DocumentError);
});

test('DOCX verification checks complete round trip and required changes', async () => {
  const previous = { title: 'Services agreement', blocks: [
    { kind: 'heading' as const, text: 'Services' },
    { kind: 'paragraph' as const, text: 'Provider will deliver the agreed services.' },
  ] };
  const draft = { ...base.draft, blocks: [...base.draft.blocks, { kind: 'paragraph' as const, text: 'The service term is twelve months.' }] };
  const file = await createVerifiedHarnessDraft({ ...base, draft, previous, requiredChanges: ['twelve months'] });
  assert.equal(file.verification.paragraphs.at(-1), 'The service term is twelve months.');
  await assert.rejects(() => verifyHarnessDraftDocx(file.bytes, draft, previous, ['ninety days']), DocumentError);
  await assert.rejects(() => verifyHarnessDraftDocx(file.bytes, draft, draft), DocumentError);
});

test('long open items stay with their section without exceeding the Word heading limit',()=>{
  const question='Which services are included? '.repeat(8).trim();
  const result=compileHarnessDraft({...base,workingRequested:true,openItems:[{section:'Services',question}]});
  assert.equal(result.blocks[2].text,'Services');
  assert.deepEqual(result.blocks[3],{kind:'paragraph',text:'Open item: '+question});
  assert.equal(result.blocks.at(-1)?.text,'Services: '+question);
});

test('revision evidence comes from changed paragraphs rather than labels or open-item metadata',async()=>{
  const {changedParagraphs}=await import('../src/harness/compose.ts');
  const previous=compileHarnessDraft({...base,workingRequested:true,
    openItems:[{section:'Services',question:'Which services?'}]});
  const relabelled=compileHarnessDraft({...base,version:3});
  assert.throws(()=>changedParagraphs(previous,relabelled),/Unchanged revision/);
  const added='Delete all notes after 14 days.';
  relabelled.blocks.push({kind:'paragraph',text:added});
  assert.deepEqual(changedParagraphs(previous,relabelled),[added]);
});

test('deletion-only revisions round-trip without requiring invented new wording',async()=>{
  const {changedParagraphs}=await import('../src/harness/compose.ts');
  const previous=compileHarnessDraft({...base,draft:{...base.draft,blocks:[...base.draft.blocks,
    {kind:'paragraph',text:'Provider will also offer storage.'}]}});
  const revised=compileHarnessDraft({...base,version:3,previous});
  const requiredChanges=changedParagraphs(previous,revised);
  assert.deepEqual(requiredChanges,[]);
  const file=await createVerifiedHarnessDraft({...base,version:3,previous,requiredChanges});
  const verified=await verifyHarnessDraftDocx(file.bytes,revised,previous,requiredChanges);
  assert.ok(!verified.paragraphs.some(p=>p.includes('offer storage')));
});

test('heading changes and confirmation of the last gap allow a reviewed revision',async()=>{
  const {changedParagraphs}=await import('../src/harness/compose.ts');
  const previous=compileHarnessDraft({...base,workingRequested:true,
    openItems:[{section:'Services',question:'Is the description accurate?'}]});
  const final=compileHarnessDraft({...base,version:3,previous});
  assert.deepEqual(changedParagraphs(previous,final,true),[]);
  assert.throws(()=>changedParagraphs(final,final,true),/Unchanged revision/);
  const renamed=structuredClone(final);
  renamed.blocks[1].text='Agreed services';
  assert.deepEqual(changedParagraphs(final,renamed),[]);
});

test('the writer cannot silently restore the old working label or invent workflow state on a finished revision',()=>{
  for(const text of ['WORKING DRAFT — DO NOT SIGN OR PUBLISH','Version 1 · 2026-12-23 · Counsel review required',
    'Open items','Services [Open item: Who is the provider?]','Open item: Which services?']){
    assert.throws(()=>compileHarnessDraft({...base,draft:{...base.draft,blocks:[{kind:'heading',text},...base.draft.blocks]}}),/workflow labels/);
  }
});
