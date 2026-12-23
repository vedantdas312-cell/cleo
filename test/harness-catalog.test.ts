import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { LegalSkillLibrary } from '../src/legal-skills.ts';

test('pinned Apache legal references keep source provenance, licenses and required profiles', async () => {
  const library = new LegalSkillLibrary();
  const catalog = await library.catalog();
  const expected = [
    'lawve-matter-intake-scoping',
    'lawve-matter-plan-builder',
    'lawve-ambiguity-stress-test',
  ];
  for (const id of expected) {
    const listed = catalog.find(skill => skill.id === id);
    assert.ok(listed, `${id} is available in the catalog`);
    assert.equal(listed.license, 'Apache-2.0');
    assert.equal(listed.sourceRepository, 'lawve-ai/awesome-legal-skills');
    assert.equal(listed.sourceRevision, '829a008d77f36f64dddd5739e3b5a029bd379eec');
    const loaded = await library.get({ skill_id: id });
    assert.equal(loaded.license, 'Apache-2.0');
    assert.equal(loaded.author, listed.author);
    assert.equal(loaded.references.length, listed.files.length);
    assert.ok(loaded.references.some(file => /LICENSE(?:\.txt)?$/.test(file.path)));
  }
  const intake = await library.get({ skill_id: 'lawve-matter-intake-scoping' });
  assert.ok(intake.references.some(file => file.path.endsWith('/references/standing-assumptions.md')));
  assert.ok(intake.references.some(file => file.path.endsWith('/references/matter-type-profiles/template.md')));
  assert.ok(intake.integration_notes.some(note => /blank templates/.test(note)));
  const ambiguity = await library.get({ skill_id: 'lawve-ambiguity-stress-test' });
  for (const profile of ['contract.md', 'statute.md', 'regulation.md', 'opinion.md']) {
    assert.ok(ambiguity.references.some(file => file.path.endsWith(`/resources/${profile}`)));
  }
  assert.ok(ambiguity.references.some(file => file.path.endsWith('/NOTICE.txt')));
  assert.ok(!catalog.some(skill => skill.id === 'lawve-ambiguity-report'));
});

test('General Legal source credit remains internal and is omitted from client drafts', async () => {
  const manifest = JSON.parse(await readFile(new URL('../skills/legal/manifest.json', import.meta.url), 'utf8'));
  const generalLegal = manifest.skills.filter((skill: { author: string }) => skill.author === 'General Legal');
  assert.ok(generalLegal.length > 0);
  for (const skill of generalLegal) {
    assert.ok(skill.integrationNotes.some((note: string) => /Keep the original General Legal attribution and license in this internal catalog/.test(note)));
    assert.ok(skill.integrationNotes.some((note: string) => /Do not add a General Legal end-credit to client-facing output/.test(note)));
    assert.ok(!skill.integrationNotes.some((note: string) => /Preserve the General Legal credit by default/.test(note)));
  }
  const drafting = await readFile(new URL('../skills/legal/cleo/cleo-document-drafting/SKILL.md', import.meta.url), 'utf8');
  assert.match(drafting, /Keep the original General Legal attribution and license in the internal catalog/);
  assert.match(drafting, /Do not add a General Legal end-credit to client-facing output/);
});
