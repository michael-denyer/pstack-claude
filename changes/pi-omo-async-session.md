---
author: AliRamberg
---
The Pi extension now loads on omo, a Pi fork whose `SessionManager` reads return Promises and whose `before_agent_start` event has no `systemPromptOptions.sections` map. `session_start` awaits `getEntries()`, which Pi still answers with the entries themselves, and where the sections map is missing the extension appends its sections to the turn's system prompt. [#626](https://github.com/michael-denyer/pstack-claude/issues/626)
