---
author: Jiali-Xu-23
---
Excludes Claude Code's `hooks/hooks.json` when `open-pstack` stages the Antigravity plugin bundle, so `agy plugin validate --strict` passes with zero warnings while keeping the root `hooks.json` and `hooks/session-start.sh` intact. `stagePlugin` now matches POSIX relative paths in `exclude` in addition to top-level directory names, and `validateAgyManifest` enforces both exclusions and prefix checks against required paths.
