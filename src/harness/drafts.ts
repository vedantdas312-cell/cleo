import { createDraftDocx, validateDraft, type DraftInput } from '../draft-docx.ts';
import { DocumentError, inspectDocx, sha256 } from '../docx.ts';
import { draftGaps } from '../draft-readiness.ts';

export type HarnessOpenItem = { section: string; question: string };

export const teyaDisclaimer = 'Please note — This document was prepared with the assistance of Teya for your review. It does not constitute legal advice. Receiving or using this document does not, by itself, create an attorney-client relationship with any lawyer or law firm. Please have a qualified attorney review and approve it before relying on, signing or distributing it.';

// This is the exact publisher footer used by the bundled General Legal forms.
// Whitespace is flexible because the source templates contain inconsistent spacing.
const generalLegalFooter = /This template was prepared and made publicly available by General Legal, PC \("General Legal"\)\.\s*It is provided for general reference purposes only and does not constitute, and should not be construed as, legal advice, or an endorsement or review of any particular transaction in which it is used\.\s*Use of this template does not create an attorney-client relationship with General Legal\.\s*General Legal has not reviewed, and takes no position on, any modifications made to this document or the deal terms it is used to document\.?/giu;
const normalize = (text: string) => text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en');

function safeText(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\ufffe\uffff]/u.test(value) || !value.isWellFormed()) {
    throw new DocumentError(`Provide a valid ${label} of up to ${max} characters.`);
  }
  return value.trim();
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(0);
  parsed.setUTCHours(0, 0, 0, 0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function removeGeneralLegalBoilerplate(text: string) {
  return text.replace(generalLegalFooter, '').trim();
}

/** Compile a dated, versioned review draft with explicit, section-bound open items. */
export function compileHarnessDraft(input: {
  draft: DraftInput;
  version: number;
  date: string;
  openItems: HarnessOpenItem[];
  workingRequested: boolean;
  generalLegal: boolean;
  previous?: DraftInput;
}): DraftInput {
  if (!input || typeof input !== 'object' || !Number.isSafeInteger(input.version) || input.version < 1
    || !validDate(input.date)
    || !Array.isArray(input.openItems) || typeof input.workingRequested !== 'boolean' || typeof input.generalLegal !== 'boolean') {
    throw new DocumentError('Provide a positive version, a real YYYY-MM-DD date, and valid draft options.');
  }
  const source = validateDraft(input.draft);
  // Only the server can set workflow status. Reject stale or duplicated
  // markers rather than silently deleting a possible client restriction.
  if(source.blocks.some(({text})=>
    /^(?:working draft\s*[-–—]\s*do not sign or publish|draft for review|version \d+ · \d{4}-\d{2}-\d{2} · counsel review required|open items)$/iu.test(text)||
    /(?:^open item:|\[open item:)/iu.test(text))){
    throw new DocumentError('Draft contains workflow labels. Return only the document body.');
  }
  const previous = input.previous ? validateDraft(input.previous) : undefined;
  if (previous && JSON.stringify(previous) === JSON.stringify(source)) {
    throw new DocumentError('The proposed draft is unchanged from the previous version.');
  }
  if (input.openItems.length && !input.workingRequested) {
    throw new DocumentError('Open items require an explicitly requested working draft.');
  }

  const items = input.openItems.map((item, index) => {
    if (!item || typeof item !== 'object') throw new DocumentError('Each open item needs a section and question.');
    const section = safeText(item.section, 'open-item section', 200);
    const question = safeText(item.question, 'open-item question', 500);
    if (/[\[\]<>]/u.test(question)) throw new DocumentError('Open-item questions cannot contain placeholder or markup syntax.');
    const headingIndex = source.blocks.findIndex(block => block.kind === 'heading' && normalize(block.text) === normalize(section));
    if (headingIndex < 0) throw new DocumentError(`Open item ${index + 1} must refer to an existing section heading.`);
    return { section, question, headingIndex };
  });
  if (draftGaps(source).length) throw new DocumentError('Draft contains unfinished placeholders.');
  const blocks = source.blocks.flatMap((block, index): DraftInput['blocks'] => {
    let text = input.generalLegal ? removeGeneralLegalBoilerplate(block.text) : block.text.trim();
    if (!text) return [];
    const markers = items.filter(item => item.headingIndex === index);
    if (markers.length) {
      const marked = text + ' ' + markers.map(item => `[Open item: ${item.question}]`).join(' ');
      if (marked.length > 200) return [{ kind: block.kind, text },
        ...markers.map(item => ({kind: 'paragraph' as const, text: 'Open item: ' + item.question}))];
      text = marked;
    }
    return [{ kind: block.kind, text }];
  });

  // Remove only the known vendor footer. Other source credits remain untouched.
  if (input.generalLegal) {
    const clean = blocks.filter(block => block.text !== teyaDisclaimer && !/^prepared by teya for review\./iu.test(block.text));
    blocks.splice(0, blocks.length, ...clean);
  }
  if (items.length) {
    blocks.push({ kind: 'heading', text: 'Open items' });
    for (const item of items) blocks.push({ kind: 'paragraph', text: `${item.section}: ${item.question}` });
  }
  if (input.generalLegal) blocks.push({ kind: 'paragraph', text: teyaDisclaimer });

  const compiled: DraftInput = {
    title: source.title,
    blocks: [
      { kind: 'paragraph', text: `Version ${input.version} · ${input.date} · Counsel review required` },
      ...(items.length ? [{ kind: 'heading' as const, text: 'WORKING DRAFT — DO NOT SIGN OR PUBLISH' }] : []),
      ...blocks,
    ],
  };
  const validated = validateDraft(compiled);
  const gaps = draftGaps(validated).filter(index => {
    const block = validated.blocks[index - 1];
    return !(items.length && block?.kind === 'heading' && /(?:^|\s)\[Open item: [^\[\]]+\](?:\s+\[Open item: [^\[\]]+\])*$/u.test(block.text));
  });
  if (gaps.length) throw new DocumentError(`Draft contains unfinished placeholders in block${gaps.length === 1 ? '' : 's'} ${gaps.join(', ')}.`);
  if (input.generalLegal) {
    const ending = validated.blocks.at(-1)?.text;
    if (ending !== teyaDisclaimer || validated.blocks.some(block => /\bGeneral Legal\b/iu.test(block.text))) {
      throw new DocumentError('General Legal adaptation must end with the Teya review disclaimer and omit the General Legal footer.');
    }
  }
  return validated;
}

/** Verify the actual DOCX package against the compiled draft and requested edits. */
export async function verifyHarnessDraftDocx(
  bytes: Buffer,
  expected: DraftInput,
  previous?: DraftInput,
  requiredChanges: string[] = [],
): Promise<{ sha256: string; paragraphs: string[] }> {
  const draft = validateDraft(expected);
  const prior = previous ? validateDraft(previous) : undefined;
  const changes = requiredChanges.map((change, index) => safeText(change, `required change ${index + 1}`, 8000));
  const inspected = await inspectDocx(bytes);
  const paragraphs = inspected.paragraphs.map(paragraph => paragraph.text);
  const exact = [draft.title, 'DRAFT FOR REVIEW', ...draft.blocks.map(block => block.text)];
  if (JSON.stringify(paragraphs) !== JSON.stringify(exact)) throw new DocumentError('Word file text does not match the compiled draft.');
  if (changes.some(change => !paragraphs.some(paragraph => paragraph.includes(change)))) {
    throw new DocumentError('The Word file does not contain every required change.');
  }
  if (prior && changes.length && changes.every(change => prior.blocks.some(block => block.text.includes(change)))) {
    throw new DocumentError('The requested changes were already present in the previous draft.');
  }
  if (prior && JSON.stringify(prior) === JSON.stringify(draft)) throw new DocumentError('The Word file is based on a stale, unchanged draft.');
  return { sha256: sha256(bytes), paragraphs };
}

export async function createVerifiedHarnessDraft(value: {
  draft: DraftInput;
  version: number;
  date: string;
  openItems: HarnessOpenItem[];
  workingRequested: boolean;
  generalLegal: boolean;
  previous?: DraftInput;
  requiredChanges?: string[];
}) {
  const input = compileHarnessDraft(value);
  const generated = await createDraftDocx(input);
  const verification = await verifyHarnessDraftDocx(generated.bytes, input, value.previous, value.requiredChanges ?? []);
  return { ...generated, verification };
}
