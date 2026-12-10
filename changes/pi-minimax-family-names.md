---
author: octo-patch
---

On Pi, family names such as `opus` now resolve to MiniMax models when the session runs on the `minimax` or `minimax-cn` provider. Before, both providers fell through to the `anthropic` table, so an `agent` call by family name in a MiniMax session asked for an Anthropic credential. `opus` and `fable` map to `MiniMax-M3`, and `sonnet` and `haiku` to `MiniMax-M3.1-Flash`. The strongest family name, `fable`, uses `MiniMax-M4` instead when the session's model registry lists it; pi-ai 1.9.0 is the first release whose built-in catalog does. A MiniMax session that also has Anthropic credentials and relied on getting Claude models keeps them with a `pi models:` line in the override sheet. The [Pi mapping](../plugins/pstack/skills/poteto-mode/references/pi-tools.md) lists the new columns.
