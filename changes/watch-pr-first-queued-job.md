---
author: adembilge
---
`watch-pr` could read a head as clean when a workflow's first job was created between the `gh pr checks` read and the check-suites read. The suite then held only queued runs, and a suite with no finished run was left to the reported checks, which did not list that job yet. [`betweenJobsCheck`](../plugins/pstack/skills/poteto-mode/scripts/watch-pr/check-suites.ts) now keeps such a suite pending while its newest start is inside the two-minute window. A suite whose only run is already in progress, which is how Copilot's code review shows up, still stays off the head. [#649](https://github.com/michael-denyer/pstack-claude/issues/649)
