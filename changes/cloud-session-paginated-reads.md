---
author: abc123931
---

[`cloud-session-pr-reads.md`](../plugins/pstack/skills/poteto-mode/references/cloud-session-pr-reads.md) now records that, in a Claude Code cloud session on 2026-12-09, `gh api --paginate --slurp` followed the next-page links of the paginated check-runs, check suites, Actions runs, jobs, reviews, and review comments reads. Each was run in a cloud session with `per_page=1` and returned as many rows as with `per_page=100`, and as its `total_count` where it reports one. Before, the reference said the check-runs, Actions runs, jobs, reviews, and review comments reads had been paginated only outside a cloud session. The commit statuses read has not yet spanned two pages there, and the reference still says to check a read's rows against its `total_count`.
