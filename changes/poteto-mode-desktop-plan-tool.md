---
author: nicolas-webdev
---

`poteto-mode` now names the Claude desktop app's plan tool as the `ccd_turn` server's `update_plan` tool instead of its `mcp__` tool name. The desktop-app guidance is unchanged, and the shared skill no longer names an MCP tool that agents other than the Claude desktop app do not have, so a missing-server check no longer flags the skill on those agents. The mapping-coverage test drops its desktop-only `mcp__` exception.
