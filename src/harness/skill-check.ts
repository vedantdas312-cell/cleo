// Deterministic required-skill verification for drafting candidates.
//
// Why this exists: the drafting agent runs in a hosted OpenAI Agents API
// session (src/harness/agents.ts) with `tools: []` and the selected legal
// skills injected as plain input text. There is therefore no tool call,
// trace span or other invocation record proving a skill was used: the
// Agents API only records tool calls for configured tools
// (https://developers.openai.com/api/docs/guides/agents-api/tracing), and
// for a skill-only plugin OpenAI's own guidance is to check the output
// against the instructions because no MCP call is required
// (https://developers.openai.com/api/docs/guides/agents-api/tools/plugins).
// The Agents SDK's guardrails / result.newItems surfaces are local-Runner
// semantics and do not transfer to hosted sessions
// (https://openai.github.io/openai-agents-js/guides/guardrails/,
// https://openai.github.io/openai-agents-js/guides/results/), so the check
// lives here in backend code: a structured self-report from the drafting
// agent cross-checked against the required set and the actual draft text,
// plus a reviewer checklist derived from each required skill (verify.ts).
// This is evidence about the output, never a claim that a skill tool was
// invoked. Keiki's own agent skills / read_skill are a different system
// (https://onkeiki.com/docs/partner-deployments) and play no part here;
// Maru only relays the verified status string the backend produces.

export type SkillApplied = { id: string; where: string };

const normalize = (text: string) =>
  text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en');

/** Reviewer and self-report skill findings share this prefix so compose can
 *  count them against the single bounded skill-repair budget. */
export const isSkillFinding = (issue: string) => /^Skill check \([^)]+\):/u.test(issue);

/**
 * Cross-check the drafting agent's `skills_applied` self-report.
 * `required` ids must each be reported exactly once; `allowed` is the full
 * set supplied for the task (required + selected specialists) and reporting
 * anything else is a mismatch. `where` must name an exact heading or an
 * exact quote present in `corpus` (the candidate title/blocks or answer),
 * so a report cannot point at text that is not in the deliverable.
 * Returns repair findings; empty means the self-report gate passed.
 */
export function skillReportFindings(input: {
  key: string;
  required: string[];
  allowed: string[];
  applied: SkillApplied[];
  corpus: string;
}): string[] {
  const { key, required, applied } = input;
  const allowed = new Set(input.allowed);
  const corpus = normalize(input.corpus);
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const entry of applied) {
    if (seen.has(entry.id)) {
      findings.push(`Skill check (${entry.id}): skill was reported more than once for task ${key}; report each applied skill once.`);
      continue;
    }
    seen.add(entry.id);
    if (!allowed.has(entry.id)) {
      findings.push(`Skill check (${entry.id}): skill was reported as applied to task ${key} but was not supplied for that task; apply only the supplied skills and report them accurately.`);
      continue;
    }
    const where = normalize(entry.where);
    if (!where || !corpus.includes(where)) {
      findings.push(`Skill check (${entry.id}): the reported location for task ${key} does not appear in the draft; apply the skill in the text and set where to the exact heading or an exact quote from the draft where its guidance is reflected.`);
    }
  }
  for (const id of required) {
    if (!seen.has(id)) {
      findings.push(`Skill check (${id}): required skill was not reported as applied to task ${key}; apply its guidance to the draft and report it in skills_applied with where naming the exact heading or an exact quote from the draft where it is reflected.`);
    }
  }
  return findings;
}

/**
 * Derive a bounded reviewer checklist from a skill's reference text: its
 * section headings (the topics the skill requires the drafter to address)
 * plus explicit checklist items. The full references can be tens of
 * thousands of characters; sending them to the reviewer would duplicate
 * the drafting prompt, so the checklist is capped and the reviewer is
 * told to flag only applicable items that are missing from the draft.
 */
// Headings that describe the skill's own workflow rather than topics the
// draft must address. The reviewer is also told to ignore inapplicable
// items, but keeping process noise out leaves room for clause topics.
const processHeading = /^(?:matter context|destination check|purpose|load the playbook|scope check|the triage|executive summary|flagged items|everything else|critical issues|output rules|redline granularity|counterparty context|integration\b|what this skill does not do|closing\b|close with|overview|when you need|why this template|attribution|templates|repository structure|green\b.*route|yellow\b.*lawyer|red\b.*stop|.*\btriage:)/iu;

export function extractSkillChecklist(referenceText: string): string[] {
  const priority: string[] = [];
  const checklistItems: string[] = [];
  const headings: string[] = [];
  const numbered: string[] = [];
  let priorityLevel = 0;
  for (const line of referenceText.split(/\r\n?|\n/u)) {
    const heading = /^(#{1,4})\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].replace(/<[^>]+>/gu, '').replace(/[*_`]/gu, '').trim();
      if (/^(?:license|attribution)\b/iu.test(text)) break;
      if (priorityLevel && level <= priorityLevel) priorityLevel = 0;
      if (level >= 2 && /detailed check|check reference|checklist|key provisions/iu.test(text)) {
        priorityLevel = level;
        continue;
      }
      if (level < 2 || processHeading.test(text)) continue;
      (priorityLevel ? priority : headings).push(text);
      continue;
    }
    const checklist = /^\s*[-*]\s+\[[ xX]\]\s+(.+)$/u.exec(line);
    if (checklist) {
      checklistItems.push(checklist[1].replace(/[*_`]/gu, ''));
      continue;
    }
    // Numbered workflow skills (e.g. the drafting style skill) have no
    // section headings; their steps are the checklist.
    const step = /^\d+\.\s+(.+)$/u.exec(line);
    if (step) numbered.push(step[1].split(/(?<=[.!?])\s/u)[0]);
  }
  const items: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const raw of [...priority, ...checklistItems, ...headings, ...(headings.length ? [] : numbered)]) {
    const item = raw.replace(/\s+/gu, ' ').trim().slice(0, 200);
    const key = item.toLocaleLowerCase('en');
    if (item.length < 3 || seen.has(key) || items.length >= 32 || total + item.length > 6000) continue;
    seen.add(key);
    total += item.length;
    items.push(item);
  }
  return items;
}
