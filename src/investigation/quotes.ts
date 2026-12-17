const compact = (value: string) => value.trim().replace(/\s+/g, ' ');

function cutsToken(text: string, at: number, end: number) {
  // Check either side of the separator, including a cut just after it.
  const splitsNumber = (boundary: number) =>
    /\d[.,]\d/.test(text.slice(Math.max(0, boundary - 2), boundary + 2));
  const word = /[\p{L}\p{N}]/u;
  return (at > 0 && word.test(text[at-1]) && word.test(text[at])) ||
    (end < text.length && word.test(text[end-1]) && word.test(text[end])) ||
    splitsNumber(at) || splitsNumber(end);
}

// Whitespace may change in transit. Resolve to a contiguous slice on the cited
// page, never persist the model's reformatted copy or guess between variants.
export function originalQuote(source: string | string[] | undefined, quote: string): string | undefined {
  if (!source || !quote.trim()) return;
  if (typeof source === 'string') {
    for (let at = source.indexOf(quote); at >= 0; at = source.indexOf(quote, at + 1)) {
      if (!cutsToken(source, at, at + quote.length)) return quote;
    }
  } else if (source.includes(quote)) return quote;
  const target = compact(quote);
  if (Array.isArray(source)) {
    // Specialist citations must still include a whole reader excerpt.
    const matches = new Set(source.filter(text => compact(text) === target));
    return matches.size === 1 ? [...matches][0] : undefined;
  }
  const offsets: number[] = [];
  const text = source.replace(/\s+|\S/g, (token, offset) => {
    offsets.push(offset);
    return /\s/.test(token) ? ' ' : token;
  });
  offsets.push(source.length);
  let result: string | undefined;
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + 1)) {
    // Trimming or collapsing whitespace cannot justify a partial word or amount.
    const end = at + target.length;
    if (cutsToken(text, at, end)) continue;
    const slice = source.slice(offsets[at], offsets[at + target.length]);
    if (result !== undefined && result !== slice) return;
    result = slice;
  }
  return result;
}

// A retry selects page-specific references instead of retyping evidence. Group
// sentences for context, keeping their original order, separators and wording.
export function passages(text: string, pageIndex: number) {
  const parts: {id: string; text: string}[] = [];
  let start = 0;
  const last = text.trimEnd().length;
  for (const boundary of text.matchAll(/(?<=[.!?])\s+|\n{2,}/g)) {
    const end = boundary.index + boundary[0].length;
    if (end - start < 100 || end >= last) continue;
    if (!text.slice(start, end).trim()) continue;
    parts.push({ id: 'p' + pageIndex + '-' + parts.length, text: text.slice(start, end) });
    start = end;
  }
  parts.push({ id: 'p' + pageIndex + '-' + parts.length, text: text.slice(start) });
  return parts;
}
