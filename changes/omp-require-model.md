---
author: heredia-stack
---

OMP refuses a `poteto-agent` task call without a model when the model sheet specifies concrete role selectors and omp would accept a per-call model for that agent (`task.perCallModel` on, no `task.agentModelOverrides` entry), so the agent can retry with the correct selector instead of silently inheriting the parent model.
