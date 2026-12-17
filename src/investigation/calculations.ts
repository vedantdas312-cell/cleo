import { choice, list, record, sentence } from './structured.ts';

const step = record({
  label: sentence, left: sentence, operator: choice('+', '-', '*', '/'), right: sentence, unit: sentence,
});
export const calculations = list(record({ condition: sentence, steps: list(step) }));

export const calculationInstructions = `When a result can be computed, supply a calculation for each
scenario. State timing, assumptions, inputs with units and denominator basis in condition.
Give each step a plain-language label and result unit. Use only unsigned decimal strings
copied from cited quotations (remove currency signs, % and thousands commas), 0, 1, 100,
or #1, #2 etc. to reference an earlier step within that scenario. For a percentage rate
divide the quoted percent by 100. To display a ratio as a percent multiply by 100.
The system computes and appends all results. Explain implications without guessing results.
If a necessary input is missing, name the gap and ask for it. Never assume a denominator.
Use an empty calculations list when no arithmetic applies.`;

// Keep exact fractions through chained calculations. Only round for display.
type Fraction = { n: bigint; d: bigint };

function decimal(value: string): Fraction {
  if (!/^\d{1,24}(?:\.\d{1,12})?$/.test(value)) throw new Error('Invalid calculation input.');
  const [whole, fraction = ''] = value.split('.');
  return { n: BigInt(whole + fraction), d: 10n ** BigInt(fraction.length) };
}

function compute(a: Fraction, op: string, b: Fraction): Fraction {
  let n: bigint, d: bigint;
  switch (op) {
    case '+': n = a.n * b.d + b.n * a.d; d = a.d * b.d; break;
    case '-': n = a.n * b.d - b.n * a.d; d = a.d * b.d; break;
    case '*': n = a.n * b.n; d = a.d * b.d; break;
    case '/': n = a.n * b.d; d = a.d * b.n; break;
    default: throw new Error('Invalid calculation operation.');
  }
  if (!d) throw new Error('Unknown or zero denominator.');
  if (d < 0n) { n = -n; d = -d; }
  // Limit repeated squaring even for hostile expressions.
  if (d > 10n ** 256n || n > 10n ** 256n || n < -(10n ** 256n)) throw new Error('Calculation out of range.');
  let x = n < 0n ? -n : n, y = d;
  while (y) [x, y] = [y, x % y];
  return { n: n / x, d: d / x };
}

function display({ n, d }: Fraction, unit: string): string {
  const places = /%|percent|USD|dollars?|\$/i.test(unit) ? 2 : 6;
  const scale = 10n ** BigInt(places);
  const magnitude = (n < 0n ? -n : n) * scale;
  const rounded = (magnitude + d / 2n) / d;
  const fraction = String(rounded % scale).padStart(places, '0').replace(/0+$/, '');
  const number = String(rounded / scale).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${magnitude % d ? '≈' : '='} ${n < 0n ? '-' : ''}${number}${fraction ? '.' + fraction : ''} ${unit}`;
}

export function workings(scenarios: ReturnType<typeof calculations.parse>, quotes: string[]): string {
  const literals = new Set(['0', '1', '100']);
  for (const quote of quotes) {
    for (const match of quote.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
      literals.add(match[0].replaceAll(',', ''));
    }
  }
  return scenarios.map(({ condition, steps }) => {
    if (!steps.length || steps.length > 32) throw new Error('Invalid calculation step count.');
    const results: Fraction[] = [];
    function operand(value: string): Fraction {
      if (literals.has(value)) return decimal(value);
      if (/^#[1-9]\d?$/.test(value)) {
        const previous = results[Number(value.slice(1)) - 1];
        if (previous) return previous;
      }
      throw new Error('Calculation input missing from citations or prior steps.');
    }
    const lines = steps.map(({ label, left, operator, right, unit }, index) => {
      const result = compute(operand(left), operator, operand(right));
      results.push(result);
      return `#${index + 1} ${label}  ${left} ${operator} ${right} ${display(result, unit)}`;
    });
    return ['\n' + condition, ...lines].join('\n');
  }).join('\n');
}

export type ShareIssue = {existing:number; added:number};
// The drawing represents two blocks of shares, never a guess at who owns
// the existing block. Require the exact three operations and the same base
// in the evidence. Other capital structures keep their original workings.
export function shareIssue(steps:ReturnType<typeof calculations.parse>[number]['steps'], quotes:string[]):ShareIssue|undefined {
  if(steps.length!==3)return;
  const [total,ratio,percent]=steps;
  if(total.operator!=='+'||total.unit.toLowerCase()!=='shares'||
     ratio.operator!=='/'||ratio.right!=='#1'||!['ratio','fraction'].includes(ratio.unit.toLowerCase())||
     percent.operator!=='*'||percent.left!=='#2'||percent.right!=='100'||percent.unit!=='%')return;
  const added=Number(ratio.left);
  const existing=Number(total.left===ratio.left?total.right:total.right===ratio.left?total.left:NaN);
  if(![existing,added,existing+added].every(n=>Number.isSafeInteger(n)&&n>0))return;
  const text=quotes.join(' ').replace(/(\d),(?=\d{3}\b)/g,'$1');
  const matches=(re:RegExp,n:number)=>[...text.matchAll(re)].some(match=>Number(match[1])===n);
  if(!matches(/(?:^|\s)(\d+) (?:existing|outstanding) shares\b/gi,existing)||
     !matches(/\b(?:receives?|issu(?:e|es|ing)|issued) (\d+) (?:new )?shares\b/gi,added))return;
  return {existing,added};
}
