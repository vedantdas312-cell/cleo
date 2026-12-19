import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const instructions = await readFile(new URL('../config/cleo-instructions.md', import.meta.url), 'utf8');
const groupPolicy = instructions.split('## AUTHORIZED GROUP DOCUMENT DELIVERY')[1]?.split('\n## ')[0] ?? '';

test('group files require explicit same-group authorization and group-local or public contents', () => {
  assert.match(groupPolicy, /participant explicitly asks for or authorizes that file in this same group/i);
  assert.match(groupPolicy, /only from material shared in this group or public information/i);
});

test('worker-generated group output is delivered only by the front agent once to the active group', () => {
  assert.match(groupPolicy, /worker return the exact saved sandbox path privately to the front agent/i);
  assert.match(groupPolicy, /front agent downloads only that approved output when needed, then calls send_file once for that exact file in the current group conversation/i);
  assert.match(groupPolicy, /front agent and worker must never use a path or URL from another conversation or turn, or send an unapproved source\/original/i);
  assert.match(groupPolicy, /worker must never call send_file or reply to the group/i);
  assert.match(groupPolicy, /Confirm delivery only on a successful send result/i);
  assert.match(groupPolicy, /For a definitive Keiki rejection of an otherwise valid send, capture the sanitized error and trace ID for support without including client content, credentials or signed URLs/i);
  assert.match(groupPolicy, /Never retry a successful or uncertain send/i);
  assert.match(groupPolicy, /retry a reported failure only after confirming that no attachment was sent/i);
});

test('group delivery keeps private materials and Drive matter restrictions intact', () => {
  assert.match(groupPolicy, /never grants access to private chats, client memory, matter files, approvals, or Drive contents/i);
  assert.match(groupPolicy, /Keep full matter reviews and drafts in their private Drive matter/i);
  assert.match(groupPolicy, /never attach them to a group or replace Drive access controls/i);
  assert.match(instructions.split('\n')[0], /In groups use only public information and what was shared in that group.*Never use private chats, client memory, matter files, approvals or private links/i);
  assert.match(groupPolicy, /When the request, source, authorization, destination or send outcome is unclear, stop and clarify/i);
});

test('existing direct-thread standalone delivery stays direct-only', () => {
  const directRule = instructions.split('## DRAFTS AND REDLINES')[1]?.split('\n## ')[0] ?? '';
  assert.match(directRule, /in a verified private iMessage thread, return the actual edited files to that same sender/i);
  assert.match(directRule, /For a full matter, keep files in Drive/i);
  assert.match(instructions, /only in the same verified private thread.*except for a group-local file that meets the AUTHORIZED GROUP DOCUMENT DELIVERY rule/i);
});
