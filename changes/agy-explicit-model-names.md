---
author: ChiefAnthony
---

Antigravity's `invoke_subagent` bare tier aliases select fixed non-Neon models: `pro` routes to `gemini-helium-tiered-xhigh`, `flash` to `gemini-4-hydrogen-tiered-high`, and `flash_lite` to `gemini-3.5-flash-lite`. The Antigravity session hook now rejects those aliases in the model sheet and names their roles in the ignored-role notice instead of injecting them, so a saved `pro` cannot silently route subagents to Helium.

[agy-tools.md](../plugins/pstack/skills/poteto-mode/references/agy-tools.md) and [runtimes.md](../plugins/pstack/skills/setup-pstack/references/runtimes.md) direct agents to exact `invoke_subagent` display names such as `Gemini Neon (High)` and `Gemini Neon (XHigh)`, and to full explicit model IDs such as `gemini-4-neon-high` for `agy --model`, `settings.json`, and `CreateConversation`. The hook and tests cover the rejection and explicit display-name sheet values.
