import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {buildLegalTemplate,packLegalSkill} from '../scripts/create-legal-template.ts';
import {LegalSkillLibrary} from '../src/legal-skills.ts';

test('approved skills build offline into a locked-down reusable template', async () => {
  const library=new LegalSkillLibrary();
  const catalog=await library.catalog();
  const template=await buildLegalTemplate(library);
  assert.equal(template.skills?.length,catalog.length);
  assert.deepEqual(template.network,{access:'disabled'});
  assert.deepEqual(template.desktop,{enabled:false});
  assert.deepEqual(template.env,{});
  assert.deepEqual(template.files,[]);
  assert.deepEqual(template.setup_commands,[]);
  assert.deepEqual(template.plugins,[]);
  const entry=template.skills?.[0];
  assert.ok(entry?.type==='inline');
  const archive=await JSZip.loadAsync(entry.source.data,{base64:true});
  const skill=await archive.file(entry.name+'/SKILL.md')!.async('string');
  assert.match(skill,/Apply Teya’s current instructions/);
  const attribution=JSON.parse(await archive.file(entry.name+'/references/attribution.json')!.async('string'));
  assert.equal(attribution.license,catalog[0].license);
  assert.equal(attribution.author,catalog[0].author);
  for(const name of Object.keys(archive.files)) {
    assert.ok(!name.split('/').some(part=>part.startsWith('.')));
    if(!archive.files[name].dir) assert.match(name,/\.(md|txt|yaml|yml|json)$/);
  }
});

test('rejects unsafe paths, unapproved licenses and credential-shaped content', async () => {
  const catalog=await new LegalSkillLibrary().catalog();
  const skill=await new LegalSkillLibrary().get({skill_id:catalog[0].id});
  await assert.rejects(packLegalSkill({...skill,license:'unknown'}));
  for (const path of ['skills/legal/../secret.md','skills/legal/.hidden.md','skills/legal/run.sh']) {
    await assert.rejects(packLegalSkill({...skill,references:[{path,content:'example'}]}));
  }
  await assert.rejects(packLegalSkill({...skill,references:[{path:'skills/legal/example.md',content:'sk-proj-'+'a'.repeat(32)}]}));
});
