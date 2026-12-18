# URP-MC12: Depth Calibration

This is selected authentic skill text from Tucuxi, Inc.'s PublicReasoningMapper, retained under Apache-2.0. Copyright (C) 2026 Tucuxi, Inc. Pinned source: `examples/universal-reasoning-primer/skills/urp-mc12-depth-calibration/SKILL.md` at `af13186164e7211bb199c708b26778d22bab8c45`. See `skills/legal/vendor/tucuxi/public-reasoning-mapper/NOTICE.txt` and the upstream [LICENSE](https://github.com/Tucuxi-Inc/PublicReasoningMapper/blob/af13186164e7211bb199c708b26778d22bab8c45/LICENSE).

## Selected authentic text

> Have I analyzed enough for this decision? Would I be comfortable defending this level of analysis? Is the remaining uncertainty acceptable given the stakes?
>
> IF more analysis would change decision, THEN continue. IF decision stable regardless of more analysis, THEN stop.
>
> IF remaining uncertainty acceptable for stakes, THEN stop. IF uncertainty too high for stakes, THEN continue analysis.

The upstream pattern calibrates depth to stakes, reversibility, marginal value of more analysis, time pressure and uncertainty tolerance. It explicitly treats diminishing returns and decision-stability as termination conditions.

## Cleo integration
Use this as the depth governor, not as a substitute for legal review requirements. High-stakes or irreversible legal questions require appropriate verification and counsel caveats even when further general reasoning has diminishing returns. Client cancellation always overrides continuation. Stop once additional work is unlikely to change the answer, then return the best qualified result; do not extend analysis just to appear exhaustive.
