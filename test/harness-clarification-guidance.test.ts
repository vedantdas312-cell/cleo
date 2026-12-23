import {ask_clarifying_questions, clarificationContext} from '../src/harness/clarifications.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatClarifyingAnswers, clarificationInstructions } from '../src/harness/clarification-guidance.ts';

test('explicit skip creates working draft open items without release authority', () => {
  const text = formatClarifyingAnswers({ answers: [], proceed: true });
  assert.match(text, /user chose to proceed without answering/);
  assert.match(text, /open items/);
  assert.match(text, /does not authorize release or removal of any hold/);
});

test('empty answer never becomes permission to proceed', () => {
  for (const answers of [[], [{ question: 'Which track?', selected: [] }]]) {
    assert.match(formatClarifyingAnswers({ answers, proceed: false }), /No clarification answer was recorded/);
  }
});

test('specific details choice requests exact details and preserves settled selections', () => {
  const text = formatClarifyingAnswers({ proceed: false, answers: [
    { question: 'Who is the party?', selected: ['I will provide specific details'] },
    { question: 'Which term?', selected: ['Annual'] }
  ] });
  assert.match(text, /Do NOT draft yet/);
  assert.match(text, /ONE short, friendly sentence/);
  assert.match(text, /Which term\?: Annual/);
});

test('business choices do not trigger a request for details', () => {
  const text = formatClarifyingAnswers({ proceed: false, answers: [
    { question: 'Who receives data?', selected: ['We share with vendors'] },
    { question: 'Which policy?', selected: ['Share with processors only'] }
  ] });
  assert.match(text, /Proceed now using only these answers/);
  assert.doesNotMatch(text, /Do NOT draft yet/);
});

test('three-part prompt retains strategic gate and working draft safeguards', () => {
  for (const phrase of ['STRUCTURAL or STRATEGIC', 'Can I already infer', 'missing FACT', 'HARD GATE', 'GROUND EVERY QUESTION', 'open items', 'never authorizes release']) {
    assert.ok(clarificationInstructions.includes(phrase), phrase);
  }
});

const path={header:'Coverage',question:'Your app serves teams and consumers. Which notice do you want?',
  options:[{label:'One notice',description:'Covers both audiences together.'},
    {label:'Separate notices',description:'Gives each audience different terms.'}]};
const inputs={header:'Data',question:'Which inputs can teams upload?',multiSelect:true,
  options:[{label:'Text'},{label:'Files'},{label:'Photos'}]};

test('a single strategic choice preserves the actual question, order, and consequences',()=>{
  const q=ask_clarifying_questions('privacy',{questions:[path]});
  assert.equal(q.text,'Coverage — '+path.question+' (Or type an answer or “skip”.)');
  assert.deepEqual(q.choices,['One notice — Covers both audiences together.','Separate notices — Gives each audience different terms.']);
  for(const answer of [{text:'1'},{text:'One notice'},{text:'vote',selected:q.choices[0],pollId:'p'}]){
    assert.ok(clarificationContext({...answer,inReplyTo:q})?.formatted.includes(path.question+': One notice\n'));
  }
  assert.match(clarificationContext({text:'Other: only teams',inReplyTo:q})!.formatted,/only teams/);
  assert.equal(clarificationContext({text:'stop',inReplyTo:q}),undefined);
  assert.equal(clarificationContext({text:'skip',pollId:'p',inReplyTo:q}),undefined);
  assert.throws(()=>ask_clarifying_questions('privacy',{questions:[{...path,options:[path.options[0],path.options[0]]}]}));
  assert.throws(()=>ask_clarifying_questions('privacy',{questions:[path,path,path,path,path]}));
});

test('one batch preserves multi-select and prevents ambiguous partial choices',()=>{
  const q=ask_clarifying_questions('privacy',{questions:[path,inputs]});
  assert.deepEqual(q.choices,[]);
  assert.match(q.text,/1\. Coverage/);
  assert.match(q.text,/2\. Data/);
  assert.match(q.text,/choose any that apply/i);
  const parse=(text:string)=>clarificationContext({text,inReplyTo:q})?.formatted;
  const answers=parse('1B 2A,C')!;
  assert.match(answers,/Separate notices/);
  assert.match(answers,/Text, Photos/);
  for(const invalid of ['1A','1A,B 2A','1B 2A,A','1A 2E','1A 2A cancel instead'])assert.equal(parse(invalid),undefined);
  assert.match(parse('skip and draft now')!,/proceed without answering/);
  const single=ask_clarifying_questions('privacy',{questions:[inputs]});
  assert.match(clarificationContext({text:'A,B',inReplyTo:single})!.formatted,/Text, Files/);
});

test('offers to supply facts wait while substantive sharing choices continue', () => {
  for (const choice of ["I'll provide the dates", 'Let me enter details', 'I have the facts']) {
    assert.match(formatClarifyingAnswers({proceed:false, answers:[{question:'What is missing?',selected:[choice]}]}), /Do NOT draft yet/);
  }
  for (const choice of ['Share with processors only', 'We share with vendors', 'Give users access']) {
    assert.doesNotMatch(formatClarifyingAnswers({proceed:false, answers:[{question:'Who gets access?',selected:[choice]}]}), /Do NOT draft yet/);
  }
});

test('withdrawn votes and ambiguous repeated labels never authorize drafting', () => {
  const q=ask_clarifying_questions('privacy',{questions:[path]});
  assert.equal(clarificationContext({text:'1',pollId:'p',inReplyTo:q}),undefined);
  assert.throws(()=>ask_clarifying_questions('privacy',{questions:[{...path,options:[{label:'One notice'},{label:'ONE NOTICE'}]}]}));
  assert.equal(clarificationContext({text:'99',inReplyTo:q}),undefined);
});
