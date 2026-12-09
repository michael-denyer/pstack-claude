---
author: ToviasReidarsen
---

`show-me-your-work`'s log helper now keeps a decision log inside a git worktree out of `git status`. The skill already said to leave the log out of git, but nothing did it, so a run that kept `decisions.tsv` or `.audit/<task-slug>.tsv` in the work dir left an untracked file behind. [`log.sh`](../plugins/pstack/skills/show-me-your-work/scripts/log.sh) adds the log to the repository's local `info/exclude` file on first write, unless the log is already tracked or ignored, and never edits `.gitignore`. If it cannot write that file, it warns and still appends the row.
