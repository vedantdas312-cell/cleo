/**
 * Adapted from format_clarifying_answers and the CLARIFY SMARTLY prompt in
 * https://github.com/vdfrz/Mike-Aur-Donnaoss/blob/8a1d152815045d51e1cf1249e71869d5b1f9c090/src/routes/chat.rs
 * Tool guidance: https://github.com/vdfrz/Mike-Aur-Donnaoss/blob/8a1d152815045d51e1cf1249e71869d5b1f9c090/src/llm/builtin_tools.rs
 * Mike-Aur-Donnaoss, AGPL-3.0. Adapted for Teya working drafts.
 */
// Teya's working-copy clarification policy.
export function offersSpecificDetails(selection: string): boolean {
  const normalized = selection.trim().toLowerCase().replace(/[’‘]/g, "'");
  const offer = /^(?:(?:i(?:'ll| will| can| want to| would like to)|let me)\s+)?(?:provide|share|enter|type|give|add|supply)\b/u;
  const detail = /^(?:\s+(?:(?:the|my|those|these|specific|more|exact|missing|further|additional|some)\s+)*(?:details|information|facts|names|dates|amounts|them|it)\b|\s*[:(]|$)/u;
  const prefix = offer.exec(normalized);
  return Boolean(prefix && detail.test(normalized.slice(prefix[0].length))) ||
    /^i have\s+(?:(?:the|those|these|specific)\s+)?(?:details|information|facts|names|dates|amounts)\b/u.test(normalized);
}

export function formatClarifyingAnswers(input: { answers: { question: string; selected: string[] }[]; proceed: boolean }): string {
  const safeguard = ' This does not authorize release or removal of any hold.';
  if (input.proceed) return 'The user chose to proceed without answering. Draft now using only the facts already provided. Mark unknown facts as open items in the Teya working draft; do not ask any further questions.' + safeguard;
  const entries = input.answers.map(({question, selected}) => ({
    question, selected: selected.filter(value => value.trim().length > 0)
  }));
  if (!entries.some(entry => entry.selected.length)) {
    return 'No clarification answer was recorded. Ask the specific unanswered question if it is still needed. Do not treat an empty answer as a choice to proceed or permission to release.';
  }
  const lines = entries.map(entry => '- ' + entry.question + ': ' + (entry.selected.join(', ') || '(unanswered)'));
  const next = entries.some(entry => entry.selected.some(offersSpecificDetails))
    ? "IMPORTANT: the user chose to PROVIDE specific details. Do NOT draft yet and do NOT call draft_document. In ONE short, friendly sentence, ask the user to type those exact details now, then STOP and wait for their reply. Treat the user's other selections above as settled."
    : 'Proceed now using only these answers plus any facts the user already provided. Do not ask further questions. Mark remaining unknown facts as open items in the Teya working draft.';
  return ['The user answered your clarifying questions:', ...lines, '', next].join('\n') + safeguard;
}

export const clarificationInstructions = `For every drafting request, decide whether a question is necessary before calling tools.
1. Is a STRUCTURAL or STRATEGIC decision open? Examples include the kind of agreement, the requested relief or the audience for a notice.
2. Can I already infer the answer from the conversation? If one path clearly fits, state the assumption briefly and draft.
3. Is this a missing FACT instead? Leave names, addresses, dates, amounts and unverified citations as open items unless they change the strategy.
HARD GATE: Ask ONLY when (1) is yes AND (2) is no AND (3) is no. Ask before drafting or research only if the strategic decision remains genuinely open. GROUND EVERY QUESTION in the facts of this matter. Give distinct options with a short consequence. Ask one question at a time. Guide the client in plain language. Briefly explain the consequence in the question or option descriptions. Offer 2–5 distinct choices, with a supported recommendation first. Keep other issues in gaps for later. Never deliver an intake checklist or ask the client to decide what law applies. Do not ask again for settled choices.
An explicit request to proceed, skip or draft now means prepare a working copy with open items. An empty answer or withdrawn vote does not mean proceed. If the user chooses to provide details, ask for those details and wait. Drafting, answering or proceeding never authorizes release or removal of a hold. Follow the verified delivery controls.`;
