---
author: Jiali-Xu-23
---
`worktree-audit.mjs` now discovers Antigravity transcript roots under `~/.gemini/antigravity/brain`, `~/.gemini/antigravity-cli/brain`, and `~/.gemini/antigravity-ide/brain`, prefers the untruncated `transcript_full.jsonl` over `transcript.jsonl` when both exist so paths past the 2 KB truncation cutoff are not lost, and matches Antigravity's double-JSON-escaped Windows paths inside `tool_calls[].args` without false-matching sibling prefixes. Updated the [Antigravity tool mapping](../plugins/pstack/skills/poteto-mode/references/agy-tools.md) to reflect the scanned transcript roots.
