/**
 * Adapted from format_clarifying_answers and the CLARIFY SMARTLY prompt in
 * https://github.com/vdfrz/Mike-Aur-Donnaoss/blob/8a1d152815045d51e1cf1249e71869d5b1f9c090/src/routes/chat.rs
 * Tool guidance: https://github.com/vdfrz/Mike-Aur-Donnaoss/blob/8a1d152815045d51e1cf1249e71869d5b1f9c090/src/llm/builtin_tools.rs
 * Mike-Aur-Donnaoss, AGPL-3.0. Adapted for Teya working drafts.
 */

export function offersSpecificDetails(selection: string): boolean {
  const text = selection.trim().toLowerCase().replace(/[’‘]/g, "'");
  // Match a choice to supply details, without mistaking a substantive answer
  // such as "We share with vendors" for an offer to enter information.
  return /^(?:(?:i(?:'ll| will| can| want to| would like to)|let me)\s+)?(?:provide|share|enter|type|give|add|supply)(?:\s+(?:the|my|those|these|specific|more|exact|missing|further|additional|some|details|information|facts|names|dates|amounts|them|it|a|an)\b|\s*[:(]|$)/u.test(text)
    || /^(?:i have|i'll provide|i will provide)\s+(?:the |those |these |specific )?(?:details|information|facts|names|dates|amounts)\b/u.test(text);
}

export function formatClarifyingAnswers(input: { answers: { question: string; selected: string[] }[]; proceed: boolean }): string {
  if (input.proceed === true) {
    return 'The user chose to proceed without answering. Draft now using only the facts already provided. Mark unknown facts as open items in the Teya working draft; do not ask any further questions. This does not authorize release or removal of any hold.';
  }
  if (!input.answers.length || !input.answers.some(a => a.selected.some(s => s.trim()))) {
    return 'No clarification answer was recorded. Ask the specific unanswered question if it is still needed. Do not treat an empty answer as a choice to proceed or permission to release.';
  }
  let out = 'The user answered your clarifying questions:\n';
  let wantsToProvide = false;
  for (const answer of input.answers) {
    const selected = answer.selected.filter(s => s.trim()).join(', ');
    if (answer.selected.some(offersSpecificDetails)) wantsToProvide = true;
    out += `- ${answer.question}: ${selected || '(unanswered)'}\n`;
  }
  if (wantsToProvide) {
    out += "\nIMPORTANT: for at least one answer the user chose to PROVIDE specific details (e.g. names, amounts, dates). Do NOT draft yet and do NOT call draft_document. In ONE short, friendly sentence, ask the user to type those exact details now, then STOP and wait for their reply. Treat the user's other selections above as settled.";
  } else {
    out += '\nProceed now using only these answers plus any facts the user already provided. Do not ask further questions. Mark remaining unknown facts as open items in the Teya working draft.';
  }
  return out + ' This does not authorize release or removal of any hold.';
}

export const mikeClarificationInstructions = `CLARIFY SMARTLY — ASK ONLY WHEN THE ANSWER CHANGES THE DOCUMENT'S SHAPE OR STRATEGY; otherwise infer the obvious choice, state it in ONE line, and draft. Run this three-part test on every drafting instruction before you act:
  (1) Is a STRUCTURAL or STRATEGIC choice genuinely open — one that changes the whole document? These include the forum or type of proceeding, the principal relief, the audience and purpose of a policy, or the choice between distinct viable agreement structures.
  (2) Can I already infer the answer from the facts given? If ONE option clearly dominates, DO NOT ask — state the assumption in ONE sentence and draft. Ask only when two or more options are each genuinely viable on these facts.
  (3) Is it merely a missing FACT, not a choice? Party names, addresses, dates, amounts and exact section numbers are NEVER questions by themselves. Mark unknown facts as open items in the Teya working draft and flag legal citations for verification.
Ask ONLY when (1) is yes AND (2) is no AND (3) is no. Then call ask_clarifying_questions ONCE with 1–3 sharp questions (usually just one), each with 2–5 option chips, recommended first, and draft the moment they answer. Never spread questions across turns, never re-ask what the conversation has already settled, and draft immediately with NO questions if the user said "proceed" / "draft now" / "just draft" or has already answered.
HARD GATE: in a new matter, run the three-part test BEFORE your first drafting or research tool call. If the test says ask, drafting without first calling ask_clarifying_questions is an ERROR — the user gets a document built on a strategic choice they never made. GROUND EVERY QUESTION IN THE USER'S OWN FACTS: name the specific detail the choice turns on and make each option a genuinely distinct path with a one-line consequence. For example, an agreement covering both a one-off project and ongoing support may need separate statements of work or one recurring services agreement. A question you could paste into any other case is a wasted question.
Teya exception: a working draft can retain clearly named open items for missing facts. Ask for details only when the user explicitly chooses to provide them or the missing information changes strategy. An empty answer is not an explicit skip. Drafting, answering a question or choosing proceed never authorizes release, sharing, or removal of a hold. Follow the existing verified work and delivery controls.`;
