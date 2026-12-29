---
author: jorge2144
---

On Windows, the [worktree audit](../plugins/pstack/skills/poteto-mode/scripts/worktree-audit.mjs) now finds a session that named a worktree the way Git Bash or WSL writes it. A command such as `cd /c/repo/worktree` matched neither `C:/repo/worktree` nor `C:\repo\worktree`, so when nothing else in the transcripts named that worktree, the audit printed `-` for its last chat and could put it in the `safe` bucket. A recent mention now keeps an otherwise eligible worktree in `verify-recent-chat`. The match is still case-sensitive, and the new form takes the drive letter in lower case.
