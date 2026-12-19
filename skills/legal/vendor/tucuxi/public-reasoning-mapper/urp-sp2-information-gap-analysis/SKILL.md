# URP-SP2: Information Gap Analysis

This is selected authentic skill text from Tucuxi, Inc.'s PublicReasoningMapper, retained under Apache-2.0. Copyright (C) 2026 Tucuxi, Inc. Pinned source: `examples/universal-reasoning-primer/skills/urp-sp2-information-gap-analysis/SKILL.md` at `af13186164e7211bb199c708b26778d22bab8c45`. See `skills/legal/vendor/tucuxi/public-reasoning-mapper/NOTICE.txt` and the upstream [LICENSE](https://github.com/Tucuxi-Inc/PublicReasoningMapper/blob/af13186164e7211bb199c708b26778d22bab8c45/LICENSE).

## Selected authentic text

> What do I need to know to make this decision? What information is missing or uncertain? What assumptions am I making due to lack of data?
>
> How much would filling this gap change my decision? What's the cost of being wrong about this unknown?
>
> IF gap resolution would change decision, THEN high priority to resolve. IF decision is same regardless of resolution, THEN low priority.
>
> You'll never have complete information—but you need to know what you don't know.

The upstream pattern identifies, categorizes and prioritizes gaps by their decision impact, resolvability and resolution cost, then plans investigation, hedging or acceptance of unknowns.

## Cleo integration
Separate missing source facts from interpretive uncertainty and forecasts. Continue work that does not depend on a gap. Ask only a specific question that could materially change the answer. If the user cancels, stop immediately. If no new evidence or decision is available and further inquiry would not change the qualified answer, stop and give that answer with the remaining gap stated.
