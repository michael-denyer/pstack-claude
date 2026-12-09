---
author: oliver-mee
---

Fixed direct Reflect on OpenCode when the routing hook is off. Reflect exports the active session by ID even when titles collide, and puts edited copies where OpenCode discovers them. The OpenCode mapping now uses native background delegation and worktree moves, distinguishes an idle child from a finished assignment, and names the model lookup tools.
