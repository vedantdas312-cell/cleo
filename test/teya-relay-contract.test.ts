import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {Scope} from '../src/harness/plan.ts';
import {clarification,questionText} from '../src/harness/question-relay.ts';

const workId='0123456789abcdef'.repeat(4);
const questionId='fedcba9876543210'.repeat(4);
const textQuestion:NonNullable<Scope['question']>={
  task:'privacy',
  text:'Where is the business registered?\nWhere are its customers located?',
  choices:[],
};
const choiceQuestion:NonNullable<Scope['question']>={
  task:'privacy',
  text:'Which document should come first?',
  choices:['Privacy policy','Terms of use','Both together'],
};

function assertRelay(q:NonNullable<Scope['question']>,mode:'text'|'exact_options'){
  const {instruction,...result}=clarification(workId,questionId,q);
  assert.deepEqual(result,{
    status:'clarify',work_id:workId,question_id:questionId,question:q.text,
    choices:q.choices,relay_mode:mode,
  });
  assert.match(instruction,/return this exact result to Maru/i);
  assert.match(instruction,/no more calls for this message/i);
  assert.match(instruction,/do not promise progress or delivery/i);
  assert.match(instruction,/ask once here, verbatim, only if not already shown/i);
  assert.match(instruction,/typed answers and explicit skip/i);
  assert.match(instruction,/privately.*original work_id.*reply_to.*question_id/i);
  assert.match(instruction,/never.*transport UUIDs/i);
  return instruction;
}

test('text clarification preserves the whole question without a poll or invented options',()=>{
  const instruction=assertRelay(textQuestion,'text');
  assert.match(instruction,/With no choices send the entire text once/);
  assert.match(instruction,/do not .*polls.*invent options.*ask_question/i);
  assert.doesNotMatch(instruction,/use native ask_question|number the options/i);
  assert.equal(questionText(textQuestion),'Where is the business registered?\nWhere are its customers located?');
});

test('exact options use a native question or the same numbered fallback in order',()=>{
  const instruction=assertRelay(choiceQuestion,'exact_options');
  assert.match(instruction,/use native ask_question with the exact question and options in order/i);
  assert.match(instruction,/number the same options.*if unavailable/i);
  assert.doesNotMatch(instruction,/With no choices/);
  assert.equal(questionText(choiceQuestion),
    'Which document should come first?\n1. Privacy policy\n2. Terms of use\n3. Both together\nReply with a number or in your own words.');
});

const {legal_harness:{instructions:priority}}=JSON.parse(
  readFileSync(new URL('../config/cleo-skill-tools.json',import.meta.url),'utf8'),
) as {legal_harness:{instructions:string}};

test('priority instructions consume the relay mode without premature drafting claims or sandbox sends',()=>{
  assert.match(priority,/relay_mode=text.*no polls.*invented options.*ask_question/i);
  assert.match(priority,/relay_mode=exact_options.*native ask_question.*exact.*order.*numbered fallback/i);
  assert.match(priority,/accepted, queued or uncertain poll do not send a duplicate fallback/i);
  assert.match(priority,/never announce drafting.*task startup.*timers.*queue.*lease/i);
  assert.match(priority,/if a heads-up is unavoidable.*neutral receipt/i);
  assert.match(priority,/never send sandbox files for managed legal documents/i);
  assert.match(priority,/For selected native voice: No progress or user-visible reply/);
});

test('priority instructions route useful first-turn visuals before prose and require a successful receipt',()=>{
  assert.match(priority,/verified direct iMessage.*ordinary first-turn.*consequence.*comparison.*show_context_example before prose.*even without.*asking/i);
  assert.match(priority,/basic definitions and simple questions/i);
  assert.match(priority,/never claim.*visual.*without an actual successful tool receipt/i);
  assert.match(priority,/for managed legal work the current manage_legal_work relay always comes first/i);
});
