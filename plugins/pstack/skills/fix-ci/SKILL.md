---
name: fix-ci
description: Find failing PR checks, inspect logs or external check links, and apply focused fixes
---

# Fix CI

Run `node "${CLAUDE_SKILL_DIR}/scripts/diagnostics.mjs"` from the target checkout, optionally with a PR number or URL. On other hosts locate the [reader](scripts/diagnostics.mjs) beside this skill. The result identifies the head, failed checks, provider links and the first current Actions job with numbered log evidence.

Use the excerpt to diagnose one failure. If it lacks a cause, expand that job with `--check NAME --full`. Disregard logs for a different revision. Inspect external check links when available; report inaccessible evidence. If only stale or inaccessible failures remain, report the current head and gaps.

Reproduce the actionable failure, apply the smallest fix, run the failing command, push, then refresh the reader until the checks are green. If the reader is unavailable, use `gh pr checks --json name,bucket,state,workflow,link` and inspect its jobs. For a GraphQL refusal in a cloud session, combine the head's REST check runs and commit statuses using [Reading a PR from a Claude Code cloud session](../poteto-mode/references/cloud-session-pr-reads.md).

## Output

- Primary failing job and root error
- Fixes applied in iteration order
- Current CI status and next action
