---
author: adembilge
---
The `NOTICE.md` and `NOTICE-skills.md` shipped in the `open-pstack` tarball name repository paths in backticks, among them `plugins/pstack/.codex-plugin/plugin.json` and `.agents/plugins/marketplace.json`. Those folders are not in the package, and rewriting `plugins/pstack/` to `plugin/` would still leave the paths that sit outside the plugin. [`installer/scripts/stage.mjs`](../installer/scripts/stage.mjs) now starts each staged notice with one line that says the backticked paths are files in the repository at that release's tag. The repository's own notices stay as written. [#644](https://github.com/michael-denyer/pstack-claude/issues/644)
