import test from 'node:test';
import assert from 'node:assert/strict';
import { planLesson } from '../src/review/scene.ts';
import { renderLesson } from '../src/review/scene-view.ts';
import { Investigator, type Page } from '../src/investigation/index.ts';
import { shareIssue, workings, type calculations } from '../src/investigation/calculations.ts';

type Scenario = ReturnType<typeof calculations.parse>[number];
const quote = 'If approved, the buyer receives 1,200 shares alongside 7,200 existing shares.';
const page: Page = { id: 'purchase', name: 'Purchase schedule', page: 2, text: quote };
const scenario: Scenario = {
  condition: 'If approved and issued with no other changes',
  steps: [
    { label: 'Outstanding', left: '7200', operator: '+', right: '1200', unit: 'shares' },
    { label: 'Buyer interest', left: '1200', operator: '/', right: '#1', unit: 'fraction' },
    { label: 'Buyer ownership', left: '#2', operator: '*', right: '100', unit: '%' },
  ],
};

test('conditional ownership is computed from quoted figures and independently rechecked', async () => {
  const sources = [{ pageId: page.id, quote }];
  const candidate = {
    title: 'The buyer would receive a minority stake', priority: 'medium', sources,
    consequence: 'Issuance would dilute existing holders.', counterpoint: 'Approval is outstanding.',
    action: 'Confirm the approval requirement.', question: 'Has approval been obtained?', calculations: [scenario],
  };
  const observations = [{
    conclusion: 'The issuance changes ownership.', limitation: 'Approval may be withheld.', sources, calculations: [scenario],
  }];
  const decision = { citations: [{ ...sources[0], verdict: 'accurate' }], agreement: 'supported',
    assumptions: 'explicit', arithmetic: 'correct', concern: null, question: null };
  const covered=[page.id];
  const answers = [
    { findings: [candidate],covered }, { observations, gaps: [],covered }, decision,
    { observations: [{ ...observations[0], calculations: [] }], gaps: [],covered }, decision,
    { observations, gaps: [],covered }, { ...decision, arithmetic: 'none' },
  ];
  const investigator = new Investigator({KEIKI_WORKER_KEY:'synthetic',KEIKI_REVIEW_AGENT:'review'},async()=>Response.json({
    choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(answers.shift())}}],
  }));
  const objective = 'How would ownership change?';
  const [finding] = await investigator.analyze({ objective, role: 'finance', answers: [],
    notes: [{ pageId: page.id, summary: 'Conditional issuance', quotes: [quote], issues: [] }] });
  assert.equal(finding.question, candidate.question);
  assert.equal(finding.verified, false);
  assert.ok(finding.consequence.includes(scenario.condition));
  assert.match(finding.consequence, /7200 \+ 1200 = 8,400 shares/);
  assert.match(finding.consequence, /1200 \/ #1 ≈ 0\.142857 fraction/);
  assert.match(finding.consequence, /#2 \* 100 ≈ 14\.29 %/);
  const checked=await investigator.verify({ objective, finding, pages: [page] });
  assert.equal(checked.verified,true);
  assert.equal(checked.checkedScenarios?.[0].condition,scenario.condition);
  assert.match(checked.checkedScenarios![0].steps[2],/14\.29 %/);
  const lesson=planLesson(checked,[{id:page.id,page:page.page,path:page.name,content:page.text,digest:'c'.repeat(64),kind:'pdf'}])!;
  assert.ok(lesson);
  assert.match(renderLesson(lesson),/14\.29 %/);
  assert.deepEqual(checked.checkedScenarios![0].issue,{existing:7200,added:1200});
  assert.match(renderLesson(lesson),/85\.71%/);
  assert.match(renderLesson(lesson),/Issue shares/);
  assert.equal(lesson.scenes.find(s=>s.kind==='effect')?.text,candidate.consequence);
  const missing = await investigator.verify({ objective, finding, pages: [page] });
  assert.equal(missing.verified, false);
  assert.match(missing.counterpoint, /calculation could not be independently confirmed/);
  assert.equal((await investigator.verify({ objective, finding, pages: [page] })).verified, false);
});

test('share illustration needs both quoted blocks and a checked issuance calculation',()=>{
  assert.equal(shareIssue(scenario.steps,['There are 7,200 shares and 1,200 options.']),undefined);
  assert.equal(shareIssue(scenario.steps,[quote.replace('1,200','2,400')]),undefined);
  assert.equal(shareIssue(scenario.steps.slice(0,2),[quote]),undefined);
  assert.equal(shareIssue(scenario.steps.map((s,i)=>i===1?{...s,right:'7200'}:s),[quote]),undefined);
});

test('fractional inputs, threshold, top-up and unprotected cash are separate steps', () => {
  const result = workings([{
    condition: 'Assuming no participation and protection on only the first $400',
    steps: [
      { label: 'Protected issuance', left: '400', operator: '/', right: '0.20', unit: 'shares' },
      { label: 'Protected rate', left: '20', operator: '/', right: '100', unit: 'fraction' },
      { label: 'Other holders', left: '1', operator: '-', right: '#2', unit: 'fraction' },
      { label: 'Rate times shares', left: '#1', operator: '*', right: '#2', unit: 'shares' },
      { label: 'Top-up including new shares', left: '#4', operator: '/', right: '#3', unit: 'shares' },
      { label: 'Unprotected cash', left: '950', operator: '-', right: '400', unit: 'USD' },
    ],
  }], ['Maintain 20% for the first $400 only. Cash of $950 buys shares at $0.20 each.']);
  assert.match(result, /Top-up including new shares +#4 \/ #3 = 500 shares/);
  assert.match(result, /Unprotected cash +950 - 400 = 550 USD/);
});

test('intermediate rounding never changes later results', () => {
  const output = workings([{ condition: 'If evenly divided', steps: [
    { label: 'One third', left: '1', operator: '/', right: '3', unit: 'USD' },
    { label: 'Total', left: '#1', operator: '*', right: '3', unit: 'USD' },
  ] }], ['3 installments']);
  assert.match(output, /≈ 0\.33 USD/);
  assert.match(output, /= 1 USD/);
});

test('zero denominators, invented figures, expressions and references outside this scenario fail closed', () => {
  for (const right of ['0', '120', '9', '#1', '#-1', '1200+7200', 'NaN', '1e100', '']) {
    assert.throws(() => workings([scenario, { condition: 'Invalid variant', steps: [
      { label: 'Result', left: '1', operator: '/', right, unit: 'fraction' },
    ] }], [quote]), /denominator|input/);
  }
  assert.throws(() => workings([{ condition: 'Unknown', steps: [] }], [quote]), /step count/);
  assert.equal(workings([], []), '');
});
