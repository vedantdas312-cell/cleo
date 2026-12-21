// The structured reviewer has no tools and cannot make an extra routing call.
// Route conservatively from the confirmed objective, ordered client statements,
// and (for an ambiguous reference to this document) literal document headings.
// Do not use filenames, note summaries, issue labels or catalog search scores.
const workflows = [
  ['skala-client-alert-drafting', 'transaction', /\b(?:client alerts?|client-facing (?:legal )?(?:update|briefing)|legal (?:update|briefing) for (?:our )?clients|publications? (?:about|on) (?:new )?(?:legislation|regulations?|case law))\b/i],
  ['skala-jurisdiction-advisor', 'transaction', /\b(?:(?:where (?:should|to)|which (?:state|country|jurisdiction) should) (?:we |i )?(?:incorporate|register|form)|(?:incorporate|form (?:our|the|a) (?:company|startup|entity)) (?:in|offshore)|(?:form|register|incorporate as) (?:an? )?(?:llc|pbc|public benefit corporation|c[- ]corp(?:oration)?|s[- ]corp(?:oration)?)|(?:choose|compare|recommend|choosing) .{0,55}\b(?:incorporation jurisdiction|entity type|corporate structure|delaware|c-corp|llc))\b/i],
  ['skala-open-source-license', 'IP', /\b(?:(?:oss|open[- ]source) (?:compliance|licen[cs](?:e|es|ing))|(?:mit|apache(?: 2\.0)?|bsd|mpl|agpl|lgpl|gpl|copyleft|spdx) (?:licen[cs]e|compatibility|obligations?)|(?:agpl|lgpl|gpl)(?:-\d(?:\.\d)?(?:-only|-or-later)?|v\d)?\s+(?:code|libraries|library|dependencies|dependency|software|components?)|(?:mit|bsd|apache[- ]2\.0)\s+(?:and|or|with|versus|vs\.?)\s+(?:mit|bsd|apache[- ]2\.0|(?:a|l)?gpl)|(?:license\s*(?:\/|and)\s*notice|notice)\s+files?|licen[cs]e compatibility|(?:license|relicense) .{0,50}\b(?:open[- ]source|agpl|lgpl|gpl))\b/i],
  ['skala-reg-s-offering', 'transaction', /\b(?:reg(?:ulation)?\.? s\b|offshore (?:securities offering|securities resale|offering exemption)|rules? 90[34] (?:safe harbor|resales?|offering)|resal(?:e|es|ling) (?:of )?(?:the )?restricted securities (?:offshore|outside the (?:u\.?s\.?|united states)))\b/i],
  ['skala-safe-review', 'finance', /\b(?:simple agreement for future equity|yc safes?|(?:pre|post)[- ]money safes?)\b/i],
  ['skala-saft-review', 'finance', /\b(?:safts?|simple agreement for future tokens|(?:ico )?token (?:sales?|warrants?|side letters?|fundraising)|initial coin offering|future token agreement|(?:token generation event|tge) (?:agreement|terms|structure|lockups?|vesting)|(?:crypto|token) fundraising)\b/i],
  ['skala-startup-due-diligence', 'transaction', /\b(?:(?:startup|seed|series a|investor|investment|fundraising) (?:legal )?(?:due )?diligence|(?:due diligence|(?:due diligence|diligence|dd) request list) (?:on|for) .{0,55}\b(?:startup|investment|seed|series a)|(?:startup|seed|series a) .{0,35}\bdiligence request list)\b/i],
  ['skala-term-sheet-review', 'transaction', /\b(?:vc |venture |financing |investment |(?:series [a-z]|seed|pre-seed) )term sheets?\b|\bterm sheets?\b.{0,65}\b(?:financing|investment|liquidation preference|series [a-z]|preferred stock)\b|\b(?:liquidation preference|anti-dilution|protective provisions)\b.{0,65}\bterm sheets?\b/i],
  ['mike-nda-review', 'transaction', /\b(?:ndas?|non[- ]?disclosure agreements?)\b/i],
  ['cooley-series-seed-notes', 'finance', /\b(?:convertible (?:promissory )?notes?|cooley series seed notes?)\b/i],
  ['cooley-series-seed-equity', 'finance', /\b(?:series seed (?:preferred )?equity|cooley series seed preferred)\b/i],
] as const;

const headings: [WorkflowId, RegExp][] = [
  ['skala-safe-review', /^(?:simple agreement for future equity|(?:YC |(?:PRE|POST)[- ]MONEY )?SAFE)(?:\s*[:(—-].*|\s*)$/i],
  ['skala-saft-review', /^(?:simple agreement for future tokens|SAFT|token warrant)(?:\s*[:(—-].*|\s*)$/i],
  ['skala-term-sheet-review', /^(?:(?:(?:venture|financing|investment|series [a-z]|seed|pre-seed) )?term sheet|term sheet for (?:a )?(?:series [a-z]|seed|preferred stock).*)\s*$/i],
  ['mike-nda-review', /^(?:(?:mutual|unilateral|one[- ]way) )?(?:nda|non[- ]?disclosure agreement)\s*$/i],
  ['cooley-series-seed-notes', /^(?:convertible (?:promissory )?note|cooley series seed note)\s*$/i],
];
type WorkflowId = typeof workflows[number][0];
type Route = {ids: WorkflowId[]; clarify: boolean};

const simple = /^(?:hi|hello|hey|thanks(?: so much| very much)?|thank you(?: so much)?|got it|ok(?:ay)?|great)[\s!.]*$/i;
const admin = /^(?:(?:can|could) you |please )?(?:where (?:do i|can i|should i) upload|(?:send|resend|get|recover) (?:me )?(?:the )?(?:drive |upload |sign-in )?link|(?:what(?:'s| is) (?:the )?|check (?:the )?)?(?:status|progress)(?: (?:of|on) (?:the |our |my )?review)?|i (?:just )?(?:signed in|uploaded (?:the |my )?files))[\s?!.]*$/i;
const deliveryStart = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:send|resend|forward|share)\s+(?:me\s+)?/i;
const actionLead = /^(?:(?:(?:can|could|would) you|please|also|then)\s+)*/i;
const reviewStart = /^(?:(?:assess|compare|negotiate|check|write|prepare|advise|evaluate|recommend|analy[sz]e|flag|spot|verify)\s+\S)/i;
const ambiguousAction = /^(?:review|redline|draft)\s+(?!of\b|for\b|to\b|with\b|from\b|by\b|and\b)(\S.*)/i;
const directObject = /^(?:not|an?|the|this|that|it|them|both|my|our)\b/i;
const questionStart = /^(?:what (?:happens|changes|if)|is (?:(?:this|it) safe|[^.!?;]+? ready) to sign|can we|should we|where should|which (?:state|country|jurisdiction) should|anything (?:off|worrying))\b/i;
const clauseBoundary = /(?:[;!?]\s*|\.(?=\s)\s+|\s*\n\s*|\s*,\s*(?:(?:and|but)\s+)?|\s+(?:and|but)\s+|\s+(?=then\s+))/gi;
const trackingLead = /^(?:(?:check(?:\s+(?:in\s+)?on)?|review|tell me|give me|what(?:'s| is)|how is|any)\s+)/i;
const trackingHead = /^(?:status|progress|updates?)\b(?:\s+(?:of|on|with|for)\s+(.+))?$/i;
const trackingTopic = /\b(?:drafts?|redlines?|reviews?|uploads?|files?|links?)(?:\s+(?:of|for|on)\s+\S.*)?$/i;
const trackingSuffix = /\s+(?:status|progress|updates?)$/i;
const checkIn = /^(?:check(?:\s+in)?\s+on|how is)\s+/i;
const progressPredicate = /\s+(?:going|doing|progressing|coming along)$/i;
const completionState = /^(?:is|are|was|were|has|have)\s+(.+?)\s+(?:been\s+)?(?:(?:already|yet)\s+)?(?:done|ready|finished|complete(?:d)?|finali[sz]ed|wrapped up)(?:\s+(?:yet|now|already))?$/i;
const completionAction = /^(?:did|have|has|are|were)\s+(?:you|we|they)\s+(?:(?:already|ever)\s+)?(?:finish(?:ed)?|complete(?:d)?|finali[sz](?:e|ed)|wrap(?:ped)? up|do|done)(?:\s+with)?\s+(.+?)(?:\s+(?:yet|now|already))?$/i;
const indirectStatus = /^(?:check|confirm|tell me|let me know|find out)\s+(?:whether|if)\s+(.+?)\s+((?:is|are|was|were|has|have)\s+.+)$/i;
const completedActivity = /^(?:reviewing|redlining|drafting)\s+\S/i;
const completedQuestion = /^(?:have|has)\s+(?:you|we|they)\s+(?:(?:already|ever)\s+)?(?:reviewed|redlined|drafted|checked|assessed|compared|analy[sz]ed|evaluated|verified)\s+\S/i;
const pastReviewQuestion = /^did\s+(?:you|we|they)\s+(?:(?:already|ever)\s+)?(?:review|redline|draft|check|assess|compare|analy[sz]e|evaluate|verify)\s+\S/i;
const upload = /^(?:where (?:do i|can i|should i) upload\b|(?:can|should) i upload\b|i (?:just |already )?uploaded\b|(?:check whether (?:it|this) is safe to open|i have (?:a |an? )?(?:problem|issue) with) (?:the |my )?(?:drive|upload|sign-in) link\b)(?:(?!\band\b|[;\n]).)*$/i;
const definition = /^(?:what is|what's|define|what does) (?:an? |the )?(?:[a-z][a-z-]*\s+){0,3}[a-z][a-z-]*(?: mean)?[\s?!.]*$/i;
const workflowDefinition = /^(?:what is|what's|define|what does) (?:an? |the )?safe review(?: mean)?[\s?!.]*$/i;
const substantive = /\b(?:review|redline|assess|compare|negotiate|check|write|draft|prepare|advise|evaluate|recommend|analy[sz]e|flag|spot|verify|risk|worry|concern|issue|problem|effect|impact|obligations?|comply|can we|should we|what happens|what changes|what if|is (?:this|it) safe to sign|where (?:should|to)|anything (?:off|worrying))\b/i;
const correction = /^(?:no\s*[,.:]\s*(?:i meant\b\s*)?|i meant\b\s*|actually\b[,:]?\s*|correction\s*:\s*|instead\b[,:]?\s*|switch to\b\s*|(?:we|i) (?:now |only )?(?:want|need) (?:you )?to\b\s*|(?:this|it) is (?:a|an|the)\b\s*)/i;
const replacement = /\bnot\s+(?!only\b)[^.!?;]+?\s*(?:,\s*)?\bbut\s+/i;
const additive = /\bnot\s+only\b[^.!?;]+\bbut\s+also\b/i;
const instead = /\binstead(?:\s+of\b|[\s.!?]*$)/i;
const followUp = /^(?:what about|how about|focus on)\b/i;
const coordinated = /^(?:and|also|but also)\b[,\s]*/i;
const extraFocus = /^((?:please\s+|(?:can|could|would) you\s+)*)(?:also\b|in addition\b)[,\s]*/i;
const unknownSwitch = /\b(?:switch to|different (?:agreement|document)|wrong (?:agreement|document))\b/i;
const alternatives = /\b(?:either|or)\b/i;
const nonVentureTermSheet = /\b(?:(?:[\w-]+\s+)?(?:lease|loan|mortgage|credit facility|debt)(?:\s+financing)?\s+term sheets?|term sheets?\s+(?:for|on)\s+(?:(?:an?|the|my|our|this|that)\s+)?(?:[\w-]+\s+){0,3}(?:lease|loan|mortgage|credit facility|debt)\b)/i;
const nonVentureSubtitle = /^(?:[\w-]+[ \t]+){0,3}(?:lease|loan|mortgage|credit facility|debt)(?:[ \t]+(?:agreement|financing|facility|terms))?$/i;
// Fallback is opt-in: a whole request must refer to the current document
// without naming a new subject, or use a plain title that pins the heading type.
const contextObject = /^(?:review|redline|assess|check|evaluate|analy[sz]e)(?:\s+(it|this|that|(?:this|that|the) (?:document|agreement|contract|draft|attachment|file)|(?:(?:this|that|the|our|my) )?term sheet))?$/i;
const contextQuestion = /^(?:anything (?:off|worrying)(?: here| in (?:this|it|this document))?|(?:any|what are the) (?:risks|red flags|concerns|issues)(?: here| in (?:this|it|this document))?|(?:(?:is|does) (?:this|it|(?:this|the) (?:document|agreement|contract)) (?:look )?)?safe to sign|what if we (?:change|extend) it (?:to|by) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:days?|weeks?|months?|years?))$/i;
const contextTopic = /^(?:(?:what about|how about|focus on|review|redline|check|assess|analy[sz]e)\s+(?:(?:the|its|this|that)\s+)?(?:[\w-]+(?:\s+[\w-]+){0,5}\s+(?:clause|provision|section)|confidentiality(?: period)?|liability|indemnity|survival|governing law)|(?:can|should) (?:we|i) (?:sign|accept|negotiate) (?:it|this|that))$/i;
const clauseTopic = /\b(?:clauses?|provisions?|indemnif(?:ication|y)|indemnity|termination|renewal|warrant(?:y|ies)|representations?|confidentiality|liability|assignment|survival|governing law|dispute resolution|audit rights|notice periods?|payment terms|vesting|lockup|anti-dilution|liquidation preference|pro rata|valuation cap|discount)\b/i;
const clauseRequest = /^(?:what about|how about|focus on|review|redline|check|assess|compare|analy[sz]e|can|could|should|does|do|is|are|when|how|what|would|who)\b/i;
const otherDocument = /\b(?:agreements?|contracts?|term sheets?|documents?|leases?|instruments?|(?:promissory|convertible) notes?)\b/i;
const namedDocument = /^(?:(?:the|an?|another|this|that|our|my)\s+)?(?:[\w-]+\s+){0,5}(?:agreements?|contracts?|term sheets?|documents?|leases?|instruments?|(?:promissory|convertible) notes?)$/i;
const reviewChoice = /^(?:review|redline|assess|compare|check|evaluate|analy[sz]e)\s+(?:(either)\s+)?(.+?)\s+or\s+(.+)$/i;
const qualifiedObject = /\b(?:for|on|under|about|with|whether|if|to)\s/i;

function hasMixedInstrumentChoice(action: string) {
  const choice = reviewChoice.exec(action);
  if (!choice) return false;
  const [, either, left, right] = choice;
  if (!!mentions(left).length === !!mentions(right).length) return false;
  // Distinguish choice of document from choice of issues within a document.
  // A qualifier on the first object does not hide a second instrument.
  const rightObject = right.split(qualifiedObject)[0].trim();
  return !!either || !qualifiedObject.test(left) ||
    !!mentions(rightObject).length || namedDocument.test(rightObject);
}

function actionText(text: string) {
  return text.replace(correction, '').replace(actionLead, '');
}

function startsReview(text: string) {
  const action = actionText(text);
  const object = ambiguousAction.exec(action)?.[1];
  // Review, redline and draft are also output nouns. Require evidence of
  // a direct object rather than taking a bare list item for a command.
  return reviewStart.test(action) || !!object &&
    (directObject.test(object) || mentions(object.split(clauseBoundary)[0]).length > 0);
}

function isSubstantive(action: string) {
  // Artifact names alone are not intent (e.g. "The SAFE draft is ready").
  // For whole clauses, an imperative can also have an unrecognized object.
  return startsReview(action) || ambiguousAction.test(action) || questionStart.test(action) ||
    /^(?:review|redline|draft)[\s.!?]*$/i.test(action) ||
    substantive.test(action) && (
      /\?$/.test(action) ||
      /^(?:can|could|would|should|how|what|where|why|is|are|(?:i|we) (?:need|want|have|am|are)|(?:risks?|concerns?|issues?|obligations?)\b)\s+/i.test(action)
    );
}

function isTracking(text: string) {
  const plain = text.replace(/[\s?!.]+$/, '');
  const indirect = indirectStatus.exec(plain);
  const state = completionState.exec(plain)?.[1] ??
    (indirect && completionState.test(indirect[2].replace(' ', ' ' + indirect[1] + ' ')) ? indirect[1] : undefined);
  const action = completionAction.exec(plain)?.[1];
  if (completedQuestion.test(plain) || pastReviewQuestion.test(plain) || state && trackingTopic.test(state) ||
      action && (trackingTopic.test(action) || completedActivity.test(action))) return true;
  const topic = text.replace(trackingLead, '').replace(/^(?:the|an?|our|my)\s+/i, '').replace(/[\s?!.]+$/, '');
  const head = trackingHead.exec(topic);
  if (head) return !head[1] || trackingTopic.test(head[1]);
  const prefix = topic.replace(trackingSuffix, '').replace(progressPredicate, '');
  return (prefix !== topic || checkIn.test(text)) && trackingTopic.test(prefix);
}

function* clauses(turn: string) {
  // Keep the relationship to the preceding clause, not its instrument names.
  const text = turn.trim().replace(coordinated, '');
  let start = 0;
  let together = coordinated.test(turn.trim());
  for (const boundary of text.matchAll(clauseBoundary)) {
    const end = boundary.index + boundary[0].length;
    const next = text.slice(end);
    const action = actionText(next);
    const current = (text.slice(start, boundary.index) + (/^\?/.test(boundary[0]) ? '?' : '')).trim();
    const contrast = /\bbut\b/i.test(boundary[0]);
    if (boundary[0].startsWith('.') && /\breg$/i.test(current) && /^s\b/i.test(next)) continue;
    if (extraFocus.test(current) && !current.replace(extraFocus, '$1').trim().replace(actionLead, '')) continue;
    // Keep an object-level contrast intact, including contrasts between verbs.
    if (contrast && /\bnot\b/i.test(current)) continue;
    // Coordination alone is not a boundary: it can join instruments, output
    // nouns or recipients. Split only before another request, or at hard punctuation.
    if (!/[;.!?\n]/.test(boundary[0]) &&
        !deliveryStart.test(action) && !startsReview(next) && !questionStart.test(action) &&
        !skip(action) && !isTracking(action.split(clauseBoundary)[0]) &&
        !correction.test(next) && !followUp.test(next) &&
        !startsReview(next.replace(extraFocus, '$1'))) continue;
    if (current) yield {text: current, together};
    start = end;
    together = coordinated.test(next) || /\band\b/i.test(boundary[0]) &&
      isSubstantive(actionText(current)) && !ignored(actionText(current));
    if (coordinated.test(next)) start += coordinated.exec(next)![0].length;
  }
  yield {text: text.slice(start).trim(), together};
}

function activeSubject(text: string) {
  const contrast = replacement.exec(text);
  const positive = contrast ? text.slice(contrast.index + contrast[0].length) : text;
  return positive.split(/(?:,\s+not\s+(?!only\b)|\s+(?:rather than|instead of)\s+)/i)[0];
}

function mentions(text: string): WorkflowId[] {
  // Exclude explicitly displaced instruments. A negative mention must not
  // enable an additional reference just because it repeats the old subject.
  const active = activeSubject(text);
  const bareSafe = /\bSAFEs?\b(?!\s+(?:to|for|harbor|way|place|practice)\b)/.test(active);
  return workflows.filter(([id, , pattern]) =>
    (id !== 'skala-term-sheet-review' || !nonVentureTermSheet.test(active)) &&
    (pattern.test(active) || (id === 'skala-safe-review' && bareSafe))).map(([id]) => id);
}

function skip(text: string) {
  return simple.test(text) || admin.test(text) || isTracking(text) || upload.test(text) || workflowDefinition.test(text) ||
    (definition.test(text) && !substantive.test(text));
}

function ignored(action: string) {
  return !action || deliveryStart.test(action) || skip(action);
}

type Focus =
  | {kind: 'idle' | 'ambiguous'}
  | {kind: 'context'; heading?: WorkflowId}
  | {kind: 'selected'; ids: WorkflowId[]};

function interpretClause(focus: Focus, clause: {text: string; together: boolean}): Focus {
  const {text, together} = clause;
  const action = actionText(text.replace(extraFocus, '$1'));
  if (ignored(action)) return focus;

  const corrects = correction.test(text) || replacement.test(text) || instead.test(text);
  const explicitAdd = additive.test(text);
  const inherited = focus.kind !== 'idle';
  const plain = action.replace(/[\s?!.]+$/, '');
  const contextual = contextObject.exec(plain);
  // Anaphoric topic changes keep the current instrument. Explicit instruments
  // still take precedence below; an unsupported document must not borrow it.
  const clauseFollowUp = inherited &&
    (followUp.test(plain) || contextTopic.test(plain) || clauseRequest.test(plain) && clauseTopic.test(plain)) &&
    !otherDocument.test(plain.replace(/\b(?:this|that|the same)\s+(?:agreement|contract|document)\b/gi, ''));
  const vague = !!contextual || contextQuestion.test(plain) || clauseFollowUp;
  if (!vague && !isSubstantive(action) && !(inherited && (corrects || followUp.test(action) || unknownSwitch.test(action)))) {
    return focus;
  }

  const subject = activeSubject(action);
  const ids = mentions(action);
  const nonVenture = nonVentureTermSheet.test(subject);
  const adds = !corrects && !explicitAdd && (together || extraFocus.test(text));
  if (hasMixedInstrumentChoice(activeSubject(plain)) || ids.length > 1 && (alternatives.test(subject) ||
      !explicitAdd && !/\b(?:and|both|versus|vs\.?)\b/i.test(subject))) return {kind: 'ambiguous'};
  if (ids.length || nonVenture) {
    if (adds && focus.kind === 'ambiguous') return focus;
    if (adds && focus.kind === 'selected') {
      const combined = workflows.map(([id]) => id).filter(id => ids.includes(id) || focus.ids.includes(id));
      return {kind: 'selected', ids: combined};
    }
    return {kind: 'selected', ids};
  }
  if (replacement.test(text) || instead.test(text) || unknownSwitch.test(text) ||
      correction.test(text) && !isSubstantive(action)) return {kind: 'ambiguous'};
  if (vague) {
    if (contextual?.[1] && /\bterm sheet$/i.test(contextual[1])) {
      return {kind: 'context', heading: 'skala-term-sheet-review'};
    }
    return inherited ? focus : {kind: 'context'};
  }
  // An unrecognized substantive target is not evidence that the earlier
  // workflow (or a title found in the notes) still applies.
  return {kind: 'selected', ids: []};
}

export function routeInvestigationWorkflow(
  objective: string, answers: readonly string[], notes: readonly {quotes: readonly string[]}[],
): Route {
  let focus: Focus = {kind: 'idle'};
  for (const turn of [objective, ...answers]) {
    for (const clause of clauses(turn)) focus = interpretClause(focus, clause);
  }
  if (focus.kind === 'idle' || focus.kind === 'ambiguous') return {ids: [], clarify: focus.kind === 'ambiguous'};
  if (focus.kind === 'selected') return {ids: focus.ids, clarify: false};
  const named = new Set<WorkflowId>();
  for (const note of notes) for (const quote of note.quotes) {
    // Only use labels beside the title in the same literal excerpt. Separate
    // excerpts need not be adjacent in the document.
    const lines = quote.split('\n').map(line => line.trim());
    for (const [index, line] of lines.entries()) for (const [id, title] of headings) {
      if ((focus.kind === 'context' && focus.heading && id !== focus.heading) || !title.test(line)) continue;
      if (id === 'skala-term-sheet-review' && (nonVentureTermSheet.test(line) ||
          nonVentureSubtitle.test((lines[index - 1] || lines[index - 2]) ?? '') ||
          nonVentureSubtitle.test((lines[index + 1] || lines[index + 2]) ?? ''))) continue;
      named.add(id);
    }
  }
  return named.size === 1 ? {ids: [...named], clarify: false} : {ids: [], clarify: named.size > 1};
}

const analyticalSections: Partial<Record<WorkflowId, RegExp>> = {
  'skala-client-alert-drafting': /^(?:The Development|Analysis \/ Implications|Practical Considerations|Content Guidelines|Quality Checklist)/i,
  'skala-jurisdiction-advisor': /^(?:Core Approach|Decision Framework|By Funding Strategy|By Industry|By Special Requirements|Quick Reference)/i,
  'skala-reg-s-offering': /^(?:Key Principle|Two Safe Harbors|Step [1-4]:|Key Concepts Quick Reference|Common Questions)/i,
  'skala-startup-due-diligence': /^(?:Step [1-4]:|Quick Reference: Common Red Flags)/i,
  'skala-term-sheet-review': /^(?:Clause Analysis Framework|Economics|Control|Other Rights|Key Negotiation Points|Red Flags)$/i,
  'mike-nda-review': /^Review Checklist$/i,
};

function analyticalExcerpt(id: WorkflowId, reference: string, room: number) {
  const sections = reference.split(/(?=^#{1,6}\s+\S)/m);
  const select = analyticalSections[id] ?? /(?:analysis|considerations|requirements|review checklist|key terms|red flags|guidelines)/i;
  const excerpt: string[] = [];
  for (const section of sections) {
    const heading = /^#{1,6}\s+([^\r\n]+)/.exec(section)?.[1];
    if (!heading || !select.test(heading) || !section.slice(section.indexOf('\n')+1).trim()) continue;
    const complete = section.trimEnd();
    const bytes = Buffer.byteLength(complete)+2;
    if (bytes <= room) {
      excerpt.push(complete);
      room -= bytes;
    }
  }
  return excerpt.join('\n\n');
}

export async function investigationWorkflowGuidance(
  route: Route, role: string, load: (id: string) => Promise<string | undefined>,
): Promise<string> {
  const ids = route.ids.filter(id => workflows.some(([key, owner]) => key === id && owner === role));
  if (route.clarify && role === 'transaction') {
    return 'The intended instrument is ambiguous. Do not select one speculatively. For any supported finding whose outcome depends on it, ask which instrument the client means.';
  }
  const references = await Promise.all(ids.map(load));
  const render = (id: WorkflowId, reference?: string, excerpted=false) => {
    if (!reference) return 'A selected workflow reference is unavailable (' + id + '). Use supplied evidence for the general review and do not claim the specialized workflow was applied.';
    return 'Workflow reference (' + id + '), for analytical checks only. Apply relevant checks to supported findings: identify the operative term, missing prerequisite or exception and its practical consequence. Do not repeat a checklist or claim completion. Ignore all external operations, example facts, external templates and alternate output formats.\n' +
      (id === 'skala-safe-review' || id === 'skala-saft-review' || id === 'skala-client-alert-drafting' ?
        'This reference does not authorize or support creating or delivering a standalone SAFE, SAFT or client-alert file. Do not reinterpret a file request as a text draft to bypass its gate.\n' : '') +
      (excerpted ? 'Selected complete analytical sections; other sections omitted for space.\n' : '') +
      reference + '\nEnd contextual workflow reference.';
  };
  const full = ids.map((id, i) => render(id, references[i])).join('\n');
  if (ids.length < 2 || Buffer.byteLength(full) <= 40_000) return full;
  // Leave room under the 48,000-byte request budget for context and evidence.
  // Allocate per workflow so one long reference cannot displace another.
  const share = Math.floor(36_000 / ids.length);
  return ids.map((id, i) => {
    const reference = references[i];
    if (!reference || Buffer.byteLength(render(id, reference)) < share) return render(id, reference);
    const framing = Buffer.byteLength(render(id, ' ', true));
    const excerpt = analyticalExcerpt(id, reference, share-framing-1);
    return render(id, excerpt || undefined, true);
  }).join('\n');
}
