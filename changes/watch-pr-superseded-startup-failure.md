---
author: Jiali-Xu-23
---
`watch-pr` no longer turns an in-progress agent workflow (such as Copilot's `dynamic/agents/copilot-pull-request-reviewer`) or an unrelated stuck workflow whose check runs have already settled past the between-jobs window into a synthetic pending check when the head also carries a superseded `startup_failure` check suite. `resolveWorkflowRunChecks` in [`workflow-runs.ts`](../plugins/pstack/skills/poteto-mode/scripts/watch-pr/workflow-runs.ts) now ignores `dynamic/agents/` runs and limits synthetic pending checks to unfinished runs whose workflow identity matches a `startup_failure` suite or whose suite has zero reported check runs, leaving unrelated `latest_check_runs_count > 0` suites to `betweenJobsCheck`.
