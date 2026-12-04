---
author: oliver-mee
---
The Codex `loop` mapping now covers two uses of `/loop` beside the wake-up. A check whose stop condition the agent's own work can reach within the turn, such as Visual Parity's per-component diff, repeats in that turn until it holds, while any other step, such as one that waits on CI, a reviewer, or a merge queue, is re-run on a cadence. A recipe or prompt that contains a literal `/loop`, such as poteto-help's overnight recipe, drops only the command and keeps the rest of the prompt, since Codex has no such command. [#535](https://github.com/michael-denyer/pstack-claude/issues/535)
