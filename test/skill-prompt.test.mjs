import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {revisionConfig} from '../scripts/sync-keiki.mjs';

test('Keiki exposes the standalone skill handshake to the drafting worker',()=>{
  const {tools,prompt}=revisionConfig('0'.repeat(40),path=>readFileSync(path,'utf8'));
  const fields=name=>tools.find(tool=>tool.name===name).input_schema.properties;
  const draft=fields('create_legal_draft');
  assert.ok(draft.draft_type.enum.includes('nda'));
  assert.deepEqual(fields('list_review_skills').draft_type.enum,draft.draft_type.enum);
  assert.equal(fields('get_review_skill').skill_id.type,'string');
  assert.equal(draft.draft_skill_receipts.items.type,'string');
  assert.match(prompt,/drafting worker must itself call list_review_skills.*get_review_skill.*draft_skill_receipts/);
  assert.match(prompt,/draft_skills_required/);
});
