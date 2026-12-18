import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LegalSkillLibrary } from '../src/legal-skills.ts';

const draftId = 'mike-msa-draft';
const reviewId = 'mike-msa-review';
const publicId = 'general-legal-master-services-agreement';
const library = new LegalSkillLibrary();

test('MSA catalog descriptions are folded from approved source text', async () => {
  const catalog = await library.catalog();
  for (const [id, opening] of [
    [draftId, 'Drafts a provider-side Master Services Agreement'],
    [reviewId, 'Reviews supplied Master Services Agreements'],
  ]) {
    const entry = catalog.find(skill => skill.id === id);
    assert.ok(entry);
    assert.ok(entry.description.startsWith(opening));
    assert.doesNotMatch(entry.description, /\r|\n/);
    const { skills: [first] } = await library.list({ query: id });
    assert.equal(first.id, id);
    assert.equal(first.description, entry.description.slice(0, 360));
  }
});

test('explicit review and drafting queries route to different MSA workflows', async () => {
  for (const [query, expected, excluded] of [
    ['Review our SaaS agreement', reviewId, draftId],
    ['Review this draft SaaS MSA', reviewId, draftId],
    ['Redline this software subscription', reviewId, draftId],
    ['Check our Master Services Agreement', reviewId, draftId],
    ['Draft a SaaS contract', draftId, reviewId],
    ['Prepare a provider-side software subscription agreement', draftId, reviewId],
    ['Draft an MSA for legal review', draftId, reviewId],
  ]) {
    const result = await library.list({ query });
    assert.equal(result.skills[0]?.id, expected, query);
    assert.ok(!result.skills.some(skill => skill.id === excluded), query);
  }
});

test('general SaaS and MSA queries surface both workflows without assuming an intent', async () => {
  for (const query of ['SaaS', 'software subscription', 'MSA', 'Master Services Agreement']) {
    const { skills } = await library.list({ query });
    assert.deepEqual(new Set(skills.slice(0, 2).map(skill => skill.id)), new Set([draftId, reviewId]), query);
  }
  const { skills } = await library.list({ query: 'anthropic-commercial-saas-msa-review' });
  assert.equal(skills[0]?.id, 'anthropic-commercial-saas-msa-review');
  assert.ok(!(await library.list({ query: 'draft a SaaS DPA' })).skills.slice(0, 2)
    .some(skill => skill.id === draftId || skill.id === reviewId));
  assert.ok((await library.list({ query: 'GDPR' })).skills.some(skill => skill.id === 'grc-gdpr-compliance'));
});

test('eligibility distinguishes provider drafting, house-form comparison and public templates', async () => {
  const { skills } = await library.list({ query: 'software subscription' });
  const draft = skills.find(skill => skill.id === draftId);
  const review = skills.find(skill => skill.id === reviewId);
  assert.equal(draft?.requires_user_template, true);
  assert.equal(draft.eligibility?.task, 'draft');
  assert.match(draft.eligibility.requirements, /provider-side drafting only.*user’s house DOCX template/i);
  assert.equal(review?.requires_user_template, true);
  assert.equal(review.eligibility?.task, 'review');
  assert.match(review.eligibility.requirements, /supplied agreement.*house-form comparison requires the user’s house template/i);
  assert.ok(!(await library.list({ query: 'draft a buyer-side SaaS agreement' })).skills
    .some(skill => skill.id === draftId));
  const missingTemplate = await library.list({ query: 'draft a SaaS MSA without a house template' });
  assert.equal(missingTemplate.skills[0]?.id, draftId);
  assert.equal(missingTemplate.skills[0]?.requires_user_template, true);
  const { skills: [publicTemplate] } = await library.list({ query: publicId });
  assert.equal(publicTemplate.id, publicId);
  assert.equal(publicTemplate.requires_user_template, false);
  assert.equal(publicTemplate.eligibility?.task, 'public_template');
  assert.match(publicTemplate.eligibility.requirements, /explicit catalog ID.*never substitute/i);
  for (const skill of [draft, review, publicTemplate]) {
    const loaded = await library.get({ skill_id: skill.id });
    assert.deepEqual(loaded.eligibility, skill.eligibility);
    assert.equal(loaded.requires_user_template, skill.requires_user_template);
  }
});

test('folded descriptions fail closed when source bytes no longer match their manifest hash', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cleo-skill-routing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestPath = 'skills/legal/manifest.json';
  const manifest = JSON.parse(await readFile(join(library.root, manifestPath), 'utf8'));
  const entry = manifest.skills.find((skill: { id: string }) => skill.id === draftId);
  assert.ok(entry);
  const path = join(root, entry.path);
  const source = await readFile(join(library.root, entry.path), 'utf8');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(join(root, manifestPath), JSON.stringify({ ...manifest, skills: [entry] }));
  await writeFile(path, source);
  const localLibrary = new LegalSkillLibrary(root);
  assert.equal((await localLibrary.list({ query: draftId })).skills[0]?.id, draftId);
  const tampered = source.replace('Drafts a provider-side', 'Drafts a customer-side');
  assert.notEqual(tampered, source);
  assert.equal(Buffer.byteLength(tampered), Buffer.byteLength(source));
  await writeFile(path, tampered);
  await assert.rejects(localLibrary.list({ query: draftId }), /Skill content changed/);
});
