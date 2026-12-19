export type Ownership = {
  holding: number; existing: number; added: number;
  before: string; after: string;
  lines: [string, string, string];
};

const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

// Keep the expected transcript unambiguous: e.g. 16% and 1.6% must not
// collapse to interchangeable digits under punctuation normalisation.
function words(n: number): string {
  if (n < 20) return small[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + small[n % 10] : '');
  for (const [unit, name] of [[1e9,'billion'],[1e6,'million'],[1000,'thousand'],[100,'hundred']] as const) {
    if (n >= unit) return words(Math.floor(n / unit)) + ' ' + name + (n % unit ? ' ' + words(n % unit) : '');
  }
  throw Error('Invalid number.');
}

function percent(label: string) {
  const [whole, fraction] = label.replace('≈ ', '').replace('%', '').split('.');
  return (label.startsWith('≈') ? 'about ' : '') + words(Number(whole))
    + (fraction ? ' point ' + Array.from(fraction, digit => small[Number(digit)]).join(' ') : '') + ' percent';
}

export function ownership(dilution: Pick<Ownership, 'holding'|'existing'|'added'>): Ownership {
  const {holding,existing,added}=dilution;
  if(![holding,existing,added].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1_000_000_000)||holding>existing)
    throw Error('Invalid share counts.');
  // Round with integer arithmetic. Increase precision when the change would
  // disappear or a positive holding would display as zero.
  const ratio=(denominator:number,precision:number)=>{
    const scale=10n**BigInt(precision), numerator=BigInt(holding)*100n*scale, divisor=BigInt(denominator);
    const rounded=(numerator+divisor/2n)/divisor;
    const whole=rounded/scale, fraction=(rounded%scale).toString().padStart(precision,'0').replace(/0+$/,'');
    const value=whole.toLocaleString('en-US')+(fraction?'.'+fraction:'')+'%';
    return {rounded, label:(rounded*divisor===numerator?'':'≈ ')+value};
  };
  let precision=2, before=ratio(existing,precision), after=ratio(existing+added,precision);
  while((after.rounded===0n||before.rounded===after.rounded)&&precision<18){
    precision++;before=ratio(existing,precision);after=ratio(existing+added,precision);
  }
  const total = existing + added;
  const from = before.label, to = after.label;
  const first = 'Hey! You own ' + words(holding) + ' out of ' + words(existing) + ' equal ' + (existing === 1 ? 'share.' : 'shares.');
  const issue = 'The company issues ' + words(added) + ' more to someone else. You still own ' + words(holding) + '.';
  const result = 'Now there are ' + words(total) + ' shares. Your stake falls from ' + percent(from) + ' to ' + percent(to) + '.';
  return {holding, existing, added, before: from, after: to, lines: [first, issue, result]};
}
