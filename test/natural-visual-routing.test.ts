import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ownership } from '../src/review/ownership.ts';

const instructions = readFileSync(new URL('../config/cleo-instructions.md', import.meta.url), 'utf8');
const tools = JSON.parse(readFileSync(new URL('../config/cleo-skill-tools.json', import.meta.url), 'utf8')) as {
  tools: Array<{ name: string; description: string; input_schema: { properties: Record<string, unknown> } }>;
};
const contextExample = tools.tools.find(tool => tool.name === 'show_context_example');

test('ordinary hypothetical questions route naturally while simple answers use the selected format', () => {
  assert.match(instructions, /first questions even when the client has not asked for an example/i);
  assert.match(instructions, /Choose a useful diagram without asking/i);
  assert.match(instructions, /request for text only does not require a page/i);
  assert.match(instructions, /Simple answers use the selected reply format and do not get a decorative page/i);
  assert.match(instructions, /verified finding exists, use show_review_card with its actual finding_id/i);
});

test('a failed visual keeps the previously selected reply format', () => {
  assert.match(instructions, /If the page fails, answer the question clearly in the previously selected reply format/i);
  assert.doesNotMatch(instructions, /If the page fails[^.]*\bin text\b/i);
  assert.match(instructions, /Default to text for a typed message/i);
});

test('unchanged-holder ownership uses the server contract and distinguishes allocation cases', () => {
  assert.ok(contextExample);
  assert.match(contextExample.description, /ordinary first questions/i);
  assert.match(contextExample.description, /dilution counts/i);
  assert.match(contextExample.description, /Only the browser handles narration/);
  assert.ok(contextExample.input_schema.properties.dilution);
  assert.match(instructions, /If the holder receives new shares, omit the dilution object/i);
  assert.match(instructions, /If the user changes numbers, change only the named count/i);
  assert.match(instructions, /If allocation is ambiguous, ask one material clarification/i);
  assert.match(instructions, /Never use real or confidential data/i);
  assert.deepEqual(ownership({ holding: 20, existing: 100, added: 25 }), {
    holding: 20,
    existing: 100,
    added: 25,
    before: '20%',
    after: '16%',
    lines: [
      'Hey! You own twenty out of one hundred equal shares.',
      'The company issues twenty five more to someone else. You still own twenty.',
      'Now there are one hundred twenty five shares. Your stake falls from twenty percent to sixteen percent.',
    ],
  });
});

test('follow-ups use a fresh link, not an additional issuance or an iMessage voice note', () => {
  assert.match(instructions, /replace the previous issue size with 100 and request a fresh link/i);
  assert.match(instructions, /never call render_voice_note or send_file for it/i);
  assert.match(instructions, /Instant ownership examples need no PIN or code/i);
  const initial = { holding: 20, existing: 100, added: 25 };
  assert.equal(ownership({ ...initial, added: 100 }).after, '10%');
  assert.equal(ownership(initial).after, '16%');
});
