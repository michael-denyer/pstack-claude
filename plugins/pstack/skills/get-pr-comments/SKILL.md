---
name: get-pr-comments
description: Fetch and summarize review comments from the active pull request
---

# Get PR comments

## Trigger

Need a concise, actionable summary of feedback on the active pull request.

## Workflow

From the target checkout run `node "${CLAUDE_SKILL_DIR}/scripts/feedback.mjs"` (on other hosts, resolve the [reader](scripts/feedback.mjs) beside this skill). Omit the argument for the active branch, or pass a PR number or HTTPS PR URL. Use the returned reviews, inline threads and discussion. Add `--hunk COMMENT_ID` for original code context. Report coverage gaps and unknown thread states. If the reader is unavailable, use the native PR tools.

1. Resolve the active PR for the current branch.
2. Fetch review comments and discussion comments.
3. Group feedback by severity and actionability.
4. Return a concise action list.
   Link each action to the feedback that supports it. Verify branch requirements separately before claiming a review prevents merging.

## Output

- Grouped feedback summary
- Action list ordered by priority
- Open questions that still need clarification
