import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { revisionConfig } from '../scripts/sync-keiki.mjs';

const { prompt, tools } = revisionConfig('0'.repeat(40),
  path => readFileSync(new URL('../' + path, import.meta.url), 'utf8'));

test('deployed prompt includes an early, group-only voice handoff contract', () => {
  const start = prompt.indexOf('<!-- group-voice:start -->');
  const end = prompt.indexOf('<!-- group-voice:end -->');
  const shared = prompt.indexOf('<!-- shared-policy:start -->');
  assert.ok(start >= 0 && end > start && shared > end, 'group block must precede shared policy');
  assert.equal(prompt.lastIndexOf('<!-- group-voice:start -->'), start);
  const group = prompt.slice(start, end).replace(/[`*]/g, '');
  assert.match(group, /only.*imsg:chat:.*channelId.*isDirect: false/);
  assert.match(group, /honor text overrides.*ordinary typed turns stay text/);
  assert.match(group, /typed introduction.*send that as a voice note.*current voice note/);
  assert.match(group, /script-only result is not success/);
  assert.match(group, /wording alone and never rendered.*request rendering once/);
  assert.match(group, /Do not send again.*same group and inbound message ID/);
  assert.match(group, /Worker:.*render_voice_note.*then download_url.*saved sandbox path.*Never call send_file or reply/);
  assert.match(group, /Front:.*send_file once.*same current group.*voice: true.*Omit the caption field entirely/);
  assert.match(group, /userId.*never the destination/);
  assert.match(group, /uncertain.*do not claim delivery, retry or send a substitute/);
});

test('deployed voice tool contract keeps group delivery front-only and caption-free', () => {
  const render = tools.find(t => t.name === 'render_voice_note');
  assert.ok(render, 'render_voice_note is deployed');
  assert.match(render.description, /only the front agent calls send_file once/i);
  assert.match(render.description, /voice=true/i);
  assert.match(render.description, /without a caption/i);
});
