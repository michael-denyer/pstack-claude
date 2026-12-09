---
author: oliver-mee
---

When run without transcript paths, the worktree audit now counts recent OpenCode 2 sessions whose current location is a worktree or a directory inside one, including child sessions moved there after launch. If the session metadata is unavailable or incomplete, the audit keeps affected worktrees out of the `safe` bucket.
