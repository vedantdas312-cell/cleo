import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const instructions = await readFile(new URL('../config/cleo-instructions.md', import.meta.url), 'utf8');
const toolConfig = JSON.parse(await readFile(new URL('../config/cleo-skill-tools.json', import.meta.url), 'utf8'));
const reviewEvidence = toolConfig.tools.find(tool => tool.name === 'review_evidence');

function matchesSchema(schema, value) {
  if (schema.const !== undefined && value !== schema.const) return false;
  if (schema.type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) return false;
  if (schema.required && (!value || typeof value !== 'object' || schema.required.some(key => !(key in value)))) return false;
  if (schema.additionalProperties === false && Object.keys(value).some(key => !(key in (schema.properties ?? {})))) return false;
  if (schema.properties && Object.entries(value).some(([key, item]) => schema.properties[key] && !matchesSchema(schema.properties[key], item))) return false;
  if (schema.type === 'string' && (typeof value !== 'string' || schema.pattern && !new RegExp(schema.pattern).test(value))) return false;
  if (schema.type === 'boolean' && typeof value !== 'boolean') return false;
  if (schema.type === 'integer' && (!Number.isInteger(value) || schema.minimum !== undefined && value < schema.minimum)) return false;
  if (schema.anyOf && !schema.anyOf.some(branch => matchesSchema(branch, value))) return false;
  if (schema.oneOf && schema.oneOf.filter(branch => matchesSchema(branch, value)).length !== 1) return false;
  if (schema.not && matchesSchema(schema.not, value)) return false;
  return true;
}

test('review evidence pagination offsets are non-negative integers and mutually exclusive', () => {
  assert.ok(reviewEvidence);
  for (const name of ['decision_offset', 'draft_offset', 'preference_offset']) {
    assert.deepEqual(reviewEvidence.input_schema.properties[name], { type: 'integer', minimum: 0 });
  }
  assert.deepEqual(reviewEvidence.input_schema.properties.context_snapshot, {
    type: 'string', pattern: '^[a-f0-9]{64}$',
  });
  assert.equal(reviewEvidence.input_schema.oneOf.length, 4);
  assert.ok(reviewEvidence.input_schema.oneOf[0].not.anyOf.some(condition => condition.required.includes('context_snapshot')));
  for (const branch of reviewEvidence.input_schema.oneOf.slice(1)) {
    assert.ok(branch.required.includes('recall_context'));
    assert.ok(branch.required.includes('context_snapshot'));
    assert.equal(branch.properties.recall_context.const, true);
    const selector = branch.required.find(name => ['decision_offset', 'draft_offset', 'preference_offset'].includes(name));
    assert.ok(selector);
    assert.deepEqual(branch.not.anyOf.map(condition => condition.required[0]).sort(),
      ['decision_offset', 'draft_offset', 'preference_offset'].filter(name => name !== selector).sort());
  }
  assert.match(reviewEvidence.description, /exactly one of decision_offset, draft_offset or preference_offset, recall_context=true and the same context_snapshot/);
});

test('tool schema accepts initial, token-paged and large literal-page calls but rejects invalid continuation tokens', () => {
  const schema = reviewEvidence.input_schema;
  const token = 'a'.repeat(64);
  for (const payload of [
    { matter_id: 'm1', recall_context: true },
    { matter_id: 'm1', recall_context: true, context_snapshot: token, decision_offset: 0 },
    { matter_id: 'm1', recall_context: true, context_snapshot: token, draft_offset: 8 },
    { matter_id: 'm1', recall_context: true, context_snapshot: token, preference_offset: 16 },
    { matter_id: 'm1', page_id: 'page-1', offset: 1_500_000 },
  ]) assert.equal(matchesSchema(schema, payload), true, JSON.stringify(payload));

  for (const payload of [
    { matter_id: 'm1', recall_context: true, decision_offset: 0 },
    { matter_id: 'm1', recall_context: true, context_snapshot: 'bad', draft_offset: 0 },
    { matter_id: 'm1', recall_context: false, context_snapshot: token, preference_offset: 0 },
    { matter_id: 'm1', recall_context: true, context_snapshot: token, decision_offset: 0, draft_offset: 0 },
    { matter_id: 'm1', page_id: 'page-1', offset: -1 },
  ]) assert.equal(matchesSchema(schema, payload), false, JSON.stringify(payload));
});

test('private review continuations stay on the same matter and revision', () => {
  assert.match(instructions, /re-resolve the same authorized private matter after every follow-up or compaction using its confirmed matter_id/);
  assert.match(instructions, /On every continuation verify the same matter_id and revision; stop on a matter mismatch/);
  assert.match(instructions, /If revision changed, discard accumulated pages and start a fresh recall from the beginning; never combine revisions/);
  assert.match(instructions, /If context_status=restart, discard all accumulated context and pages and start again with review_evidence\(matter_id, recall_context=true\) only: no offset or context_snapshot, even if the revision is unchanged/);
});

test('review context and literal evidence are fully paged without copying source text into summaries', () => {
  assert.match(instructions, /client_decisions \(oldest first\), draft_versions \(newest first, with name\/version\/digest\) and existing preferences/);
  assert.match(instructions, /For any continuation of client_decisions, draft_versions or preferences, pass recall_context=true, the same matter_id, the valid context_snapshot and exactly one of decision_offset, draft_offset or preference_offset/);
  assert.match(instructions, /same matter_id and page_id and continue with offset=next_offset until null; literal page offsets need no context_snapshot and may exceed 1,000,000/);
  assert.match(instructions, /Keep page_id and digest as references, not raw source contents, in summaries/);
  assert.match(instructions, /If source_status=unavailable, reopen the authorized original or name the missing file and ask for it; never use summaries or Supermemory as evidence/);
});

test('partial work and stale drafts do not authorize a final review or edit', () => {
  assert.match(instructions, /review_status includes length_stops and incomplete_worker_jobs: a length stop alone is not proof of failure, and incomplete work is not final/);
  assert.match(instructions, /Verify the current revision before review_draft/);
  assert.match(instructions, /Treat prior drafts as pointers only; an amendment revises a copy of the same authorized original/);
  assert.match(instructions, /Never claim a review, edit or delivery is complete while pages, edits or sends remain partial or unconfirmed/);
  assert.match(instructions, /never retry it blindly/);
});
