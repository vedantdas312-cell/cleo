import assert from 'node:assert/strict';
import test from 'node:test';
import { DraftSkillGate } from '../src/draft-skill-gate.ts';
import type { LegalSkillLibrary } from '../src/legal-skills.ts';
import type { Store, Draft } from '../src/store.ts';
import { compose, type Dependencies } from '../src/harness/compose.ts';
import type { RecordOfWork, Run, Task } from '../src/harness/plan.ts';
import { extractSkillChecklist, isSkillFinding, skillReportFindings } from '../src/harness/skill-check.ts';
import { statusReport } from '../src/harness/receipt.ts';
import type { progress } from '../src/harness/recovery.ts';

const required = ['cleo-document-drafting', 'anthropic-commercial-nda-review'];
const corpus = 'Non-Disclosure Agreement\nConfidentiality\nThe recipient must keep confidential information secret.';

test('self-report checker passes only a complete, accurate report', () => {
  const applied = required.map(id => ({ id, where: 'Confidentiality' }));
  assert.deepEqual(skillReportFindings({ key: 'nda', required, allowed: required, applied, corpus }), []);
  // Missing a required skill is a finding naming it.
  const missing = skillReportFindings({ key: 'nda', required, allowed: required, applied: applied.slice(0, 1), corpus });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /^Skill check \(anthropic-commercial-nda-review\): required skill was not reported/);
  assert.ok(isSkillFinding(missing[0]));
  // Reporting a skill that was not supplied, a duplicate, or a location
  // that is not in the draft are all mismatches.
  for (const bad of [
    [...applied, { id: 'general-legal-terms-of-use', where: 'Confidentiality' }],
    [...applied, applied[0]],
    [{ id: required[0], where: 'Confidentiality' }, { id: required[1], where: 'Governing law' }],
  ]) {
    const findings = skillReportFindings({ key: 'nda', required, allowed: required, applied: bad, corpus });
    assert.equal(findings.length, 1, JSON.stringify(bad));
    assert.ok(isSkillFinding(findings[0]));
  }
  // Specialists may be reported when supplied, but are not required.
  assert.deepEqual(skillReportFindings({ key: 'nda', required, allowed: [...required, 'specialist-x'],
    applied: [...applied, { id: 'specialist-x', where: 'keep confidential information secret' }], corpus }), []);
});

test('reviewer checklist is derived from skill headings and checklist items, bounded', () => {
  const checklist = extractSkillChecklist([
    '# NDA Review', '## Definition of Confidential Information', 'Body text.',
    '### Carveouts', '- [ ] Exclude public information', '- ordinary bullet',
    '## Definition of Confidential Information',
  ].join('\n'));
  assert.deepEqual(checklist, [
    'Exclude public information', 'Definition of Confidential Information', 'Carveouts',
  ]);
  // A detailed-check section's topics outrank workflow headings, and
  // numbered-step skills fall back to their steps.
  assert.deepEqual(extractSkillChecklist([
    '## Matter context', '## The triage', '## Detailed check reference',
    '### Mutuality', '### Carveouts', '## Closing action',
  ].join('\n')), ['Mutuality', 'Carveouts']);
  assert.deepEqual(extractSkillChecklist('# Draft\n1. Verify defined terms. More detail.\n2. Keep notes private.'),
    ['Verify defined terms.', 'Keep notes private.']);
  assert.deepEqual(extractSkillChecklist('no headings here'), []);
});

test('status claims a skill check only with the backend-verified list', () => {
  const base = { status: 'done', revision: 1, planned: true, instruction: '',
    tasks: [{ key: 'nda', type: 'nda', action: 'prepare', blocked: false, reviewed: true,
      currentDelivery: 'accepted' }] } as unknown as ReturnType<typeof progress>;
  assert.doesNotMatch(statusReport(base, true), /checked against/);
  const checked = structuredClone(base) as typeof base;
  (checked.tasks![0] as { skillsChecked?: string[] }).skillsChecked = required;
  assert.match(statusReport(checked, true), /checked against 2 required skills\./);
});

// Compose integration with fake drafting/review agents: a fixture draft
// missing the required NDA skill's clause trips the checker, one bounded
// repair run naming the missing skill fixes it, and only then is the
// candidate delivered to review and returned.
const caller = { owner: 'owner', agent: 'teya', line: 'line', auth: 'signed' as const, messageId: 'turn-1' };
const task: Task = { key: 'nda', group: 'nda', type: 'nda', objective: 'Draft an NDA.', action: 'prepare',
  delivery: 'here', authority: null, immediate: null, gaps: [], decision: 'Client request.', specialists: [] };
const state: RecordOfWork = { caller, results: [],
  turns: [{ id: 'turn-1', text: 'Draft a mutual NDA.', createdAt: '2026-01-01T10:00:00Z' }] };

function item(complete: boolean) {
  return { key: 'nda', answer: null, summary: 'A mutual NDA.', openSections: [], citations: [],
    skills_applied: (complete ? required : required.slice(0, 1)).map(id => ({ id, where: 'Confidentiality' })),
    draft: { title: 'Non-Disclosure Agreement', blocks: [
      { kind: 'heading', text: 'Confidentiality' },
      { kind: 'paragraph', text: complete
        ? 'Each party must keep the other party’s confidential information secret and use it only to evaluate the proposed work.'
        : 'The parties will work together.' },
    ] } };
}

function fixture(write: Run, review: Run): Dependencies {
  const saved = new Map<string, Draft>();
  const store = {
    saveDraft: async (draft: Draft) => { saved.set(draft.id, draft); },
    getDraft: async (id: string) => saved.get(id),
  } as unknown as Store;
  const library = {
    get: async ({ skill_id }: { skill_id: string }) => ({ id: skill_id, name: skill_id, jurisdiction: 'US',
      eligibility: undefined, integration_notes: [], requires_user_template: false,
      references: [{ path: 'SKILL.md', content: '# Skill\n## Confidentiality\n- [ ] Define confidential information and permitted use\n### Carveouts\n' }] }),
    investigationText: async () => 'Proofread carefully.',
  } as unknown as LegalSkillLibrary;
  return { store, library, gate: new DraftSkillGate('test-only-secret'), write, review };
}

const approve: Run = async ({ prompt }) => {
  const data = JSON.parse(prompt);
  return JSON.stringify(data.candidate ? { approved: true, issues: [] }
    : { covered: data.sources.map((s: { id: string }) => s.id), expectations: [], findings: [], openItems: [] });
};

test('missing required skill trips the checker, one repair run fixes it, then delivery', async () => {
  const repairs: string[][] = [];
  let writes = 0;
  const write: Run = async ({ prompt, system }) => {
    const data = JSON.parse(prompt);
    repairs.push(data.repair);
    assert.match(system, /skills_applied/);
    writes++;
    return JSON.stringify({ items: [item(writes > 1)] });
  };
  let checklistSeen = false;
  const review: Run = async input => {
    const data = JSON.parse(input.prompt);
    if (data.candidate) {
      assert.deepEqual(data.skillChecklists.map((c: { skillId: string }) => c.skillId), required);
      assert.ok(data.skillChecklists[1].checklist.includes('Define confidential information and permitted use'));
      assert.match(input.system, /Skill check \(<skillId>\):/);
      checklistSeen = true;
    }
    return approve(input);
  };
  const bundle = await compose(fixture(write, review), structuredClone(state), [task], [], new AbortController().signal);
  assert.equal(writes, 2);
  assert.deepEqual(repairs[0], []);
  assert.equal(repairs[1].length, 1);
  assert.match(repairs[1][0], /Skill check \(anthropic-commercial-nda-review\)/);
  assert.ok(checklistSeen);
  assert.ok(bundle.products);
  assert.match(JSON.stringify(bundle.products[0].draft), /keep the other party/);
  assert.deepEqual(bundle.skillCheck, { nda: required });
  assert.equal(bundle.files?.size, 1);
});

test('a repeated skill failure escalates after one repair run instead of looping', async () => {
  let writes = 0, reviews = 0;
  const write: Run = async () => { writes++; return JSON.stringify({ items: [item(false)] }); };
  const review: Run = async input => { reviews++; return approve(input); };
  await assert.rejects(
    compose(fixture(write, review), structuredClone(state), [task], [], new AbortController().signal),
    /Required skill check failed after one bounded repair run/);
  assert.equal(writes, 2);
  assert.equal(reviews, 0);
});

test('reviewer checklist failure uses the same single repair budget', async () => {
  let writes = 0, comparisons = 0;
  const write: Run = async () => { writes++; return JSON.stringify({ items: [item(true)] }); };
  const review: Run = async input => {
    const data = JSON.parse(input.prompt);
    if (!data.candidate) return approve(input);
    comparisons++;
    return JSON.stringify(comparisons === 1
      ? { approved: false, issues: ['Skill check (anthropic-commercial-nda-review): Carveouts are missing; add the standard exclusions.'] }
      : { approved: true, issues: [] });
  };
  const bundle = await compose(fixture(write, review), structuredClone(state), [task], [], new AbortController().signal);
  assert.equal(writes, 2);
  assert.equal(comparisons, 2);
  assert.deepEqual(bundle.skillCheck, { nda: required });

  // A second, distinct checklist failure after the repair escalates.
  writes = 0; comparisons = 0;
  const stubborn: Run = async input => {
    const data = JSON.parse(input.prompt);
    if (!data.candidate) return approve(input);
    comparisons++;
    return JSON.stringify({ approved: false,
      issues: [`Skill check (anthropic-commercial-nda-review): missing topic ${comparisons}.`] });
  };
  await assert.rejects(
    compose(fixture(write, stubborn), structuredClone(state), [task], [], new AbortController().signal),
    /Required skill check failed after one bounded repair run/);
  assert.equal(writes, 2);
  assert.equal(comparisons, 2);
});
