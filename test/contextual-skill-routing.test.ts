import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { investigationWorkflowGuidance, routeInvestigationWorkflow as route } from '../src/investigation/workflow-routing.ts';

const cases = [
  ['Draft a client alert on the new regulation.', 'client-alert-drafting', 'transaction'],
  ['Where should we incorporate?', 'jurisdiction-advisor', 'transaction'],
  ['Can we distribute this under our open-source license?', 'open-source-license', 'IP'],
  ['Review this offshore securities offering under Regulation S.', 'reg-s-offering', 'transaction'],
  ['Compare the post-money SAFE terms.', 'safe-review', 'finance'],
  ['Assess the token warrant before we commit.', 'saft-review', 'finance'],
  ['Prepare an investor due diligence request list.', 'startup-due-diligence', 'transaction'],
  ['Flag the risks in this Series A term sheet.', 'term-sheet-review', 'transaction'],
] as const;

test('structured selection pairs substantive intent and a recognized subject, then loads once for the owning reviewer', async () => {
  for (const [objective, slug, owner] of cases) {
    const id = 'skala-' + slug;
    const selected = route(objective, [], []);
    assert.deepEqual(selected, {ids: [id], clarify: false}, objective);
    const loaded: string[] = [];
    for (const role of ['transaction', 'finance', 'IP', 'chronology', 'contradictions']) {
      const instructions = await investigationWorkflowGuidance(selected, role, async key => {
        loaded.push(key);
        return 'Distinct verified reference content';
      });
      if (role === owner) {
        assert.match(instructions, /Distinct verified reference content/);
        assert.match(instructions, /operative term, missing prerequisite or exception/);
        assert.match(instructions, /Do not repeat a checklist or claim completion/);
      } else assert.equal(instructions, '');
    }
    assert.deepEqual(loaded, [id]);
  }
});

test('SAFE, SAFT and Cooley convertible notes stay distinct across corrections', () => {
  const objective = 'Review the post-money SAFE.';
  assert.deepEqual(route(objective, ['Thanks!'], []).ids, ['skala-safe-review']);
  assert.deepEqual(route(objective, ['Actually, this is a SAFT, not a SAFE.'], []).ids, ['skala-saft-review']);
  assert.deepEqual(route(objective, ['Actually, it is a SAFT.', 'Switch to the convertible note instead.'], []).ids, ['cooley-series-seed-notes']);
  assert.deepEqual(route(objective, ['Switch to a different document.'], []), {ids: [], clarify: true});
  assert.deepEqual(route('Compare the YC SAFE versus the convertible note.', [], []).ids,
    ['skala-safe-review', 'cooley-series-seed-notes']);
});

test('vague substantive work uses a unique literal heading, not a fabricated subject', () => {
  const nda = {quotes: ['Mutual Non-Disclosure Agreement']};
  const safe = {quotes: ['Simple Agreement for Future Equity']};
  assert.deepEqual(route('Anything worrying here?', [], [nda]), {ids: ['mike-nda-review'], clarify: false});
  assert.deepEqual(route('Anything worrying here?', [], [nda, safe]), {ids: [], clarify: true});
  assert.deepEqual(route('Anything worrying here?', [],
    [{quotes: [], summary: 'SAFE', issues: ['SAFT']} as {quotes:string[]}]), {ids: [], clarify: false});
  for (const objective of ['Thanks!', 'Send me the Drive link.', 'What is a SAFE?', 'How is the review status?',
    'Check whether it is safe to open the upload link.', 'Check the term sheet for my apartment lease.']) {
    assert.deepEqual(route(objective, [], []), {ids: [], clarify: false}, objective);
  }
  assert.deepEqual(route('Thank you.', [], [nda]), {ids: [], clarify: false});
});

test('definitions and resends skip routing even with a required heading', () => {
  const safe = {quotes: ['Simple Agreement for Future Equity']};
  for (const objective of ['Can you resend the SAFE draft?', 'What is a SAFE review?']) {
    assert.deepEqual(route(objective, [], [safe]), {ids: [], clarify: false}, objective);
  }
  assert.deepEqual(route('Review the Simple Agreement for Future Equity', [], []),
    {ids: ['skala-safe-review'], clarify: false});
});

test('material questions on the required NDA route even after a simple opening turn', () => {
  const nda = {quotes: ['Mutual Non-Disclosure Agreement']};
  for (const question of ['What if we change it to two years?', 'Is this safe to sign?']) {
    const expected = {ids: ['mike-nda-review'], clarify: false};
    assert.deepEqual(route(question, [], [nda]), expected);
    assert.deepEqual(route('Thanks!', ['Can you resend the SAFE draft?', question], [nda]), expected);
  }
  assert.deepEqual(route('What is a SAFE review?', ['Review the Simple Agreement for Future Equity'], []),
    {ids: ['skala-safe-review'], clarify: false});
});

test('missing reference never yields guidance content or a claim of application', async () => {
  const out = await investigationWorkflowGuidance(route(cases[4][0], [], []), 'finance', async () => undefined);
  assert.match(out, /reference is unavailable/);
  assert.match(out, /do not claim/);
  assert.doesNotMatch(out, /End contextual workflow reference/);
});

test('ordered corrections select only the replacement instrument', () => {
  const safe = 'Review the post-money SAFE.';
  const heading = [{quotes:['Simple Agreement for Future Equity']}];
  for (const turn of ['Use the SAFT instead', 'Not the SAFE but the SAFT.',
    'No, I meant a SAFT.', 'No, this is a SAFT.']) {
    assert.deepEqual(route(safe, [turn], heading), {ids:['skala-saft-review'], clarify:false}, turn);
  }
  assert.deepEqual(route(safe, ['Use the SAFT instead', 'Can we review the NDA instead?'], heading),
    {ids:['mike-nda-review'], clarify:false});
});

test('additive contrasts select both instruments without weakening replacements', () => {
  const expected = {ids:['skala-safe-review', 'skala-saft-review'], clarify:false};
  for (const turn of ['Review not only the SAFE but also the SAFT.',
    'Please assess not only the post-money SAFE, but also the token warrant.']) {
    assert.deepEqual(route(turn, [], []), expected, turn);
    assert.deepEqual(route('Review the SAFE.', [turn], []), expected, turn);
  }
  assert.deepEqual(route('Review not the SAFE but the SAFT.', [], []),
    {ids:['skala-saft-review'], clarify:false});
});

test('administrative turns neither load from headings nor change a substantive route', () => {
  const headings = [{quotes:['Mutual NDA', 'Simple Agreement for Future Equity']}];
  for (const turn of ['Check whether it is safe to open the upload link.',
    'I have a problem with the Drive link.', 'Please send me the review.', 'Send the NDA review.',
    'Can you check the status of the SAFE review?', 'I uploaded the NDA draft for review.',
    'Where should I upload the SAFE draft?', 'Please resend the review and redline.',
    'Send the NDA review to my colleague.', 'Please resend the SAFE draft to Alex.',
    'Could you forward the draft, redline, and review to Alex and Sam, please?',
    'Share the NDA redline and the SAFE draft with me.']) {
    assert.deepEqual(route(turn, [], headings), {ids:[], clarify:false}, turn);
    assert.deepEqual(route('Review the SAFT.', [turn], headings), {ids:['skala-saft-review'], clarify:false}, turn);
  }
  for (const turn of ['Review the NDA and then send it to Alex.',
    'Send the redline to Alex and review the NDA.', 'Send the redline and review the NDA.']) {
    assert.deepEqual(route(turn, [], headings), {ids:['mike-nda-review'], clarify:false}, turn);
  }
});

test('only substantive clauses select instruments in mixed delivery turns', () => {
  const headings = [{quotes:['Mutual NDA', 'Simple Agreement for Future Equity']}];
  for (const [turn, ids] of [
    ['Send the redline to Alex and review not only the SAFE but also the SAFT.',
      ['skala-safe-review', 'skala-saft-review']],
    ['Send the SAFE draft to Alex and review the SAFT.', ['skala-saft-review']],
    ['Review the SAFT and then send the SAFE draft to Alex.', ['skala-saft-review']],
    ['Assess not only the SAFE but also the SAFT, then forward the NDA redline.', ['skala-safe-review', 'skala-saft-review']],
    ['Could you forward the SAFE draft, NDA redline, and review to Alex and Sam, then analyze the token warrant?',
      ['skala-saft-review']],
    ['Share the SAFE draft with Alex and Sam; redline the SAFT.', ['skala-saft-review']],
    ['Send the SAFE draft to Alex. Please review SAFT.', ['skala-saft-review']],
    ['Forward the NDA redline to Alex and review post-money SAFE terms.', ['skala-safe-review']],
    ['Send the NDA redline to Alex; check the status of the SAFE review; assess the SAFT.', ['skala-saft-review']],
    ['Actually, send the NDA redline and review not the SAFE but the SAFT.', ['skala-saft-review']],
    ['Resend the SAFE draft to Alex and Morgan, please.', []],
    ['Please resend the NDA redline, review of the SAFE, and draft to Alex and Sam.', []],
    ['Send the SAFE draft to the Review Team and Alex.', []],
  ] as const) {
    assert.deepEqual(route(turn, [], headings), {ids, clarify:false}, turn);
    assert.deepEqual(route('Review the NDA.', [turn], headings), {
      ids: ids.length ? ids : ['mike-nda-review'], clarify:false,
    }, turn);
  }
  assert.deepEqual(route('Send the SAFE draft to Alex; what if we change it to two years?', [],
    [{quotes:['Mutual NDA']}]), {ids:['mike-nda-review'], clarify:false});
});

test('ordered focus changes apply equally within and across turns', () => {
  const saft = {ids:['skala-saft-review'], clarify:false};
  assert.deepEqual(route('Review the NDA.', ['Please review the SAFT.'], []), saft);
  assert.deepEqual(route('Review the SAFE. Actually, I meant the SAFT.', [], []), saft);
  assert.deepEqual(route('Review the SAFE. Also review the SAFT.', [], []),
    {ids:['skala-safe-review', 'skala-saft-review'], clarify:false});

  for (const [first, next, firstId, nextId] of [
    ['SAFE', 'SAFT', 'skala-safe-review', 'skala-saft-review'],
    ['NDA', 'convertible note', 'mike-nda-review', 'cooley-series-seed-notes'],
    ['Series A term sheet', 'NDA', 'skala-term-sheet-review', 'mike-nda-review'],
  ]) {
    const opening = 'Review the ' + first;
    for (const [follow, ids] of [
      ['Please review the ' + next, [nextId]],
      ['Actually, I meant the ' + next, [nextId]],
      ['Also assess the ' + next, [firstId, nextId]],
      ['In addition, redline the ' + next, [firstId, nextId]],
      ['Check the ' + next + ' review status', [firstId]],
      ['Send the ' + next + ' draft to Alex and Sam', [firstId]],
      ['What if we extend it by two years?', [firstId]],
    ] as const) {
      for (const [objective, answers] of [
        [opening + '.', [follow]],
        ...['. ', '; ', '\n'].map(separator => [opening + separator + follow, []] as const),
      ] as const) {
        assert.deepEqual(route(objective, answers, []), {ids, clarify:false}, [objective, ...answers].join(' / '));
      }
    }
    assert.deepEqual(route(opening + ' and assess the ' + next, [], []),
      {ids:[firstId, nextId], clarify:false});
    assert.deepEqual(route(opening + ' or the ' + next, [], [{quotes:['Mutual NDA']}]),
      {ids:[], clarify:true});
  }
  assert.deepEqual(route('Review the NDA. Switch to a different document. Send the SAFT draft.', [],
    [{quotes:['Mutual NDA']}]), {ids:[], clarify:true});
  assert.deepEqual(route('Review the NDA. Switch to a different document. Assess the SAFT.', [], []), saft);
  assert.deepEqual(route('Review the NDA.', ['Actually, I meant the purchase agreement.'], [{quotes:['Mutual NDA']}]),
    {ids:[], clarify:true});
  assert.deepEqual(route('Review the NDA. The SAFE draft is ready.', ['The SAFT review is complete.'], []),
    {ids:['mike-nda-review'], clarify:false});
  assert.deepEqual(route('Review the offering under Reg. S. Send the SAFE draft.', [], []),
    {ids:['skala-reg-s-offering'], clarify:false});
});

test('delivery and tracking clauses never act as substantive review', () => {
  const headings = [{quotes:['Simple Agreement for Future Equity']}];
  for (const turn of [
    'Send the redline to Alex and check the SAFE review status.',
    'Send the redline to Alex and check on the SAFE review.',
    'Send the redline to Alex and review the status of the SAFE review.',
    'Could you check in on the SAFE review and forward the redline to Alex?',
    'Forward it to Alex; how is the SAFE review progressing?',
    'Is the review done?',
    'Did you finish the SAFE review?',
    'Is the review ready?',
    'Has the SAFE redline been finalized yet?',
    'Have you wrapped up reviewing the SAFE?',
    'Are you done with the SAFE review now?',
  ]) {
    assert.deepEqual(route(turn, [], headings), {ids:[], clarify:false}, turn);
    assert.deepEqual(route('Review the NDA.', [turn], headings), {ids:['mike-nda-review'], clarify:false}, turn);
    assert.deepEqual(route(turn + ' Assess the token warrant.', [], headings),
      {ids:['skala-saft-review'], clarify:false}, turn);
  }
  assert.deepEqual(route('Check the effect of Regulation S on the offering.', [], headings),
    {ids:['skala-reg-s-offering'], clarify:false});
  assert.deepEqual(route('Send it to Alex and is the SAFE review done and assess the SAFT?', [], headings),
    {ids:['skala-saft-review'], clarify:false});
  assert.deepEqual(route('Review the NDA and is the SAFE review ready?', [], headings),
    {ids:['mike-nda-review'], clarify:false});
  assert.deepEqual(route('Is the SAFE ready to sign?', [], headings),
    {ids:['skala-safe-review'], clarify:false});
});

test('tracking subjects can name an instrument before or after the artifact', () => {
  const headings = [{quotes:['Simple Agreement for Future Equity']}];
  const none = {ids:[], clarify:false};
  const nda = {ids:['mike-nda-review'], clarify:false};
  for (const [instrument, artifact] of [['SAFE', 'review'], ['SAFT', 'redline'], ['NDA', 'draft']]) {
    for (const subject of ['the ' + instrument + ' ' + artifact, 'the ' + artifact + ' of the ' + instrument]) {
      for (const status of [
        'Has ' + subject + ' been completed',
        'Is ' + subject + ' ready yet',
        'Did you finish ' + subject,
        'How is ' + subject + ' coming along',
        'Can you check the status of ' + subject,
      ]) {
        assert.deepEqual(route(status + '?', [], headings), none, status);
        assert.deepEqual(route('Review the NDA.', [status + '?'], headings), nda, status);
        assert.deepEqual(route('Review the NDA and ' + status + '?', [], headings), nda, status);
        assert.deepEqual(route(status + ' and review the NDA.', [], headings), nda, status);
      }
    }
  }
  for (const turn of ['Have you reviewed the SAFE?', 'Could you check whether the review of the SAFE is complete?']) {
    assert.deepEqual(route(turn, [], headings), none, turn);
    assert.deepEqual(route('Review the NDA.', [turn], headings), nda, turn);
  }
});

test('common substantive alternatives and literal headings route selectively', () => {
  const title = [{quotes:['Term Sheet']}];
  for (const [turn, id] of [
    ['Write a client alert about the new regulation.', 'client-alert-drafting'],
    ['Review this term sheet.', 'term-sheet-review'],
    ['Review this MIT license for obligations.', 'open-source-license'],
    ['Assess our ICO token sale.', 'saft-review'],
    ['Should we form an LLC or C-Corp?', 'jurisdiction-advisor'],
  ]) assert.deepEqual(route(turn, [], title), {ids:['skala-'+id], clarify:false}, turn);
  for (const turn of ['Review this term sheet for my apartment lease.',
    'Review this commercial lease term sheet.', 'Review the loan term sheet.',
    'Assess the bank loan financing term sheet.', 'Review the term sheet for our credit facility.']) {
    assert.deepEqual(route(turn, [], title), {ids:[], clarify:false}, turn);
  }
  for (const turn of ['Review the VC term sheet.', 'Review this Series A financing term sheet.']) {
    assert.deepEqual(route(turn, [], title), {ids:['skala-term-sheet-review'], clarify:false}, turn);
  }
  assert.deepEqual(route('Review the venture term sheet.', ['Switch to the loan term sheet instead.'], title),
    {ids:[], clarify:false});
});

test('heading fallback requires a contextual request or a matching plain title', () => {
  const none = {ids:[], clarify:false};
  for (const [heading, id] of [
    ['Mutual NDA', 'mike-nda-review'],
    ['Term Sheet', 'skala-term-sheet-review'],
    ['Simple Agreement for Future Equity', 'skala-safe-review'],
    ['Simple Agreement for Future Tokens', 'skala-saft-review'],
    ['Convertible Promissory Note', 'cooley-series-seed-notes'],
  ]) {
    const notes = [{quotes:[heading]}];
    for (const subject of ['purchase agreement', 'employment term sheet', 'real-estate term sheet',
      'franchise term sheet', 'apartment-rental term sheet', 'services agreement', 'lease']) {
      for (const turn of ['Review this ' + subject + '.', 'Assess the ' + subject + '.']) {
        assert.deepEqual(route(turn, [], notes), none, heading + ': ' + turn);
        assert.deepEqual(route('Review the NDA.', [turn], notes), none, heading + ': ' + turn);
        assert.deepEqual(route(turn, ['Anything worrying here?'], notes), none, heading + ': ' + turn);
      }
    }
    for (const turn of ['Review this document.', 'Anything worrying here?', 'Safe to sign?']) {
      assert.deepEqual(route(turn, [], notes), {ids:[id], clarify:false}, heading + ': ' + turn);
    }
    assert.deepEqual(route('Review this term sheet.', [], notes),
      {ids:heading === 'Term Sheet' ? [id] : [], clarify:false});
  }
  assert.deepEqual(route('Review this term sheet.', [], [{quotes:['Term Sheet', 'Mutual NDA']}]),
    {ids:['skala-term-sheet-review'], clarify:false});
});

test('an unsupported term sheet focus never borrows a different heading', () => {
  const nda = {quotes:['Mutual NDA']};
  assert.deepEqual(route('Review the venture term sheet.', ['Please review the loan term sheet.'], [nda]),
    {ids:[], clarify:false});
  assert.deepEqual(route('Review the mortgage term sheet.', ['Anything worrying here?'], [nda]),
    {ids:[], clarify:false});
  for (const label of ['Commercial lease', 'Bank loan', 'Residential mortgage', 'Credit facility', 'Debt financing']) {
    for (const quote of ['Term Sheet\n' + label, label + '\nTerm Sheet', 'Term Sheet\n\n' + label]) {
      assert.deepEqual(route('Anything worrying here?', [], [{quotes:[quote]}]),
        {ids:[], clarify:false}, quote);
    }
  }
  assert.deepEqual(route('Anything worrying here?', [],
    [{quotes:['Term Sheet\nCommercial lease', 'Series A term sheet']}]), {ids:['skala-term-sheet-review'], clarify:false});
  assert.deepEqual(route('Anything worrying here?', [],
    [{quotes:['Series A term sheet', 'Commercial lease']}]), {ids:['skala-term-sheet-review'], clarify:false});
});

test('active focus follows pronouns and clause topics but not new unsupported instruments', () => {
  const nda = {ids:['mike-nda-review'], clarify:false};
  for (const turn of ['What about the confidentiality period?', 'Focus on liability.',
    'Can we sign it?', 'Check the indemnity clause.', 'Assess the payment provision.',
    'What about indemnification?', 'Focus on termination.', 'Can we narrow the warranties?',
    'Does the assignment clause apply after closing?', 'How long does confidentiality survive?',
    'What about exclusivity?']) {
    assert.deepEqual(route('Review the NDA.', [turn], []), nda, turn);
    assert.deepEqual(route('Review the NDA. '+turn, [], []), nda, turn);
  }
  for (const turn of ['Check the purchase agreement.', 'Assess this employment term sheet.',
    'Review the indemnity clause of the purchase agreement.', 'Focus on termination in the purchase agreement.',
    'Focus on the purchase agreement termination clause.']) {
    assert.deepEqual(route('Review the NDA.', [turn, 'Can we sign it?'], [{quotes:['Mutual NDA']}]),
      {ids:[], clarify:false}, turn);
  }
  assert.deepEqual(route('Review the NDA and focus on termination.', [], []), nda);
  assert.deepEqual(route('Review the NDA.', ['What about indemnification in the SAFT?'], []),
    {ids:['skala-saft-review'], clarify:false});
});

test('past-tense review questions do not select a subject in either clause order', () => {
  const none = {ids:[], clarify:false};
  const nda = {ids:['mike-nda-review'], clarify:false};
  const headings = [{quotes:['Simple Agreement for Future Equity']}];
  for (const question of ['Did you review', 'Did you check', 'Did you assess', 'Did you redline',
    'Did you draft', 'Did you verify', 'Have you checked', 'Have you assessed', 'Have you reviewed']) {
    const status = question+' the SAFE';
    assert.deepEqual(route(status+'?', [], headings), none, status);
    assert.deepEqual(route('Review the NDA.', [status+'?'], headings), nda, status);
    assert.deepEqual(route('Review the NDA and '+status+'?', [], headings), nda, status);
    assert.deepEqual(route(status+' and review the NDA.', [], headings), nda, status);
  }
});

test('mixed instrument alternatives clarify in either order instead of selecting the known subject', () => {
  for (const known of ['the NDA', 'the SAFE']) for (const unknown of ['the purchase agreement', 'the services agreement']) {
    for (const [left, right] of [[known, unknown], [unknown, known]]) for (const prefix of ['', 'either ']) {
      const turn = 'Review '+prefix+left+' or '+right+'.';
      assert.deepEqual(route(turn, [], [{quotes:['Mutual NDA']}]), {ids:[], clarify:true}, turn);
      assert.deepEqual(route('Review the SAFT.', [turn], []), {ids:[], clarify:true}, turn);
    }
  }
  for (const turn of ['Review the NDA for confidentiality or the purchase agreement.',
    'Review the purchase agreement for liability or the NDA.',
    'Review the NDA for confidentiality or the purchase agreement for liability.']) {
    const expected = {ids:[], clarify:true};
    assert.deepEqual(route(turn, [], [{quotes:['Mutual NDA']}]), expected, turn);
    assert.deepEqual(route('Review the SAFT.', [turn], []), expected, turn);
    assert.deepEqual(route('Review the SAFT. '+turn, [], []), expected, turn);
  }
  for (const turn of ['Review the NDA for confidentiality or liability issues.',
    'Review the NDA for the confidentiality provision or the liability clause.']) {
    assert.deepEqual(route(turn, [], []), {ids:['mike-nda-review'], clarify:false}, turn);
  }
});

test('advertised Skala scenarios require substantive intent and a relevant legal subject', () => {
  for (const [slug, positive, negative] of [
    ['client-alert-drafting', ['Prepare a legal briefing for clients about the ruling.',
      'Draft a publication about new case law.'], ['Summarize the routine client call.', 'Send the client alert.']],
    ['jurisdiction-advisor', ['Which country should we register our startup in?',
      'Should we incorporate as a PBC?'], ['Review the governing law clause.', 'Check whether our website is registered.']],
    ['open-source-license', ['Can we use GPL code in our proprietary app?', 'Compare MIT and Apache-2.0.',
      'Review our project for OSS compliance.', 'Prepare LICENSE/NOTICE files.'],
      ['Compare MIT and Stanford.', 'Check our business license.', 'Send the GPL code.']],
    ['reg-s-offering', ['Assess eligibility under Rules 903 and 904 for a Regulation S offering.',
      'Assess resales of restricted securities outside the United States.'],
      ['Review our overseas distribution agreement.', 'Check whether our filing is ready.']],
    ['safe-review', ['Analyze our stack of YC SAFEs.', 'Assess the valuation cap on the SAFE.'],
      ['Check if this is safe to open.', 'Assess the valuation cap on the convertible note.']],
    ['saft-review', ['Review this token generation event agreement.', 'Assess the TGE lockup.',
      'Assess this token side letter.'], ['Assess founder vesting and lockup.', 'Review our login token settings.']],
    ['startup-due-diligence', ['Prepare a DD request list for our seed round.',
      'Assess legal due diligence for our Series A startup.'],
      ['Review our seed round timeline.', 'Review the SAFE for the seed round.']],
    ['term-sheet-review', ['Negotiate protective provisions in our seed term sheet.',
      'Review the liquidation preference in the term sheet.'],
      ['Review the commercial loan term sheet.', 'Assess our employment term sheet.']],
  ] as const) {
    const id = `skala-${slug}` as const;
    for (const turn of positive) assert.deepEqual(route(turn, [], []), {ids:[id], clarify:false}, turn);
    for (const turn of negative) assert.ok(!route(turn, [], []).ids.includes(id), turn);
  }
});

test('ordinary prompt routes the same IDs without duplicate attachment retrieval or broader access', () => {
  const prompt = readFileSync(new URL('../config/cleo-instructions.md', import.meta.url), 'utf8');
  for (const [, slug] of cases) assert.match(prompt, new RegExp('^- skala-' + slug + ':', 'm'));
  assert.match(prompt, /Skip legal workflow retrieval for thanks, administration, simple definitions/);
  assert.match(prompt, /In groups use only group-local or public context/);
  assert.match(prompt, /Do not also read an attached Skala copy/);
  assert.match(prompt, /On each substantive turn[^.]+retrieve each applicable Skala workflow afresh/);
  assert.match(prompt, /Dedupe only within the current turn/);
  assert.match(prompt, /After compaction, retrieve again if that turn's reference text is missing/);
  assert.match(prompt, /SAFE, SAFT and client alert are not supported standalone file draft types/);
  assert.match(prompt, /asks for text rather than a file[^.]+drafting text/);
  assert.match(prompt, /Never use text as a substitute to bypass a blocked file request/);
  assert.match(prompt, /Before substantive answers, drafts or revisions, re-resolve the same authorized private matter/);
  assert.match(prompt, /The drafting worker must itself call list_review_skills/);
  assert.match(prompt, /a retrieval receipt is not proof of application/i);
  for (const id of ['teya-client-scope', 'urp-sp2-information-gap-analysis',
    'urp-ip4-information-sufficiency-calibration', 'urp-mc12-depth-calibration',
    'cooley-series-seed-notes', 'cooley-series-seed-equity', 'cleo-contract-intake', 'cleo-contract-risk-review',
    'teya-financing-reconciliation', 'teya-approval-chain', 'teya-conforming-amendments',
    'cleo-document-drafting', 'cleo-redline-quality']) assert.ok(prompt.includes(id), id);
  assert.match(prompt, /If the backend is unavailable, state that the reference could not be retrieved/);
  assert.match(prompt, /Do not search attached bundles as a fallback/);
});
