---
author: nicolas-webdev
---

`poteto-mode` now names the Claude desktop app's plan tool as the `ccd_turn` server's `update_plan` tool, so the skill no longer contains a literal `mcp__` tool name. The desktop-app guidance is unchanged. The mapping-coverage test drops the `mcp__` exceptions, so it now fails if a skill names an `mcp__` tool and a runtime's mapping has no row for it.
