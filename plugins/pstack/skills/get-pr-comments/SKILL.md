---
name: get-pr-comments
description: Fetch and summarize review comments from the active pull request
---

# Get PR comments

From the target checkout run `node "${CLAUDE_SKILL_DIR}/scripts/feedback.mjs" --linked`. Omit the PR for the active branch or append a PR number or HTTPS URL. On other hosts locate the [reader](scripts/feedback.mjs) beside this skill. For code context run the reader with `[PR] --hunk COMMENT_ID`. If using native PR tools instead, collect each record's GitHub permalink.

## Output

- **Actions.** List open requests by priority, once each. End **each action item** with the verbatim Markdown `source` from the record that made the request. A request in a reply uses that reply's link. When combining requests, include each source on the same item.
- **Open questions.** Cite each question the same way. Keep addressed feedback separate. Preserve author, location, thread status and coverage gaps. If a permalink cannot be recovered, identify that record under coverage gaps.
- Verify branch requirements before claiming that feedback prevents merging.
