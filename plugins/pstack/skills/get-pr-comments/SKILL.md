---
name: get-pr-comments
description: Fetch and summarize review comments from the active pull request
---

# Get PR comments

From the target checkout run `node "${CLAUDE_SKILL_DIR}/scripts/feedback.mjs" --linked`. Omit the PR for the active branch or append a PR number or HTTPS URL. On other hosts locate the [reader](scripts/feedback.mjs) beside this skill. For code context run the reader with `[PR] --hunk COMMENT_ID`. If using native PR tools instead, collect each record's GitHub permalink.

## Output

Give one prioritized list of open feedback. Each item contains the author, location, their request or question, and the **verbatim Markdown `source` on that item**. Keep a reviewer's question as a question. Cite the reply itself when it introduces a request, and include every originating source when combining requests.

Report addressed feedback separately. Describe the recorded thread states and coverage gaps. If a source is missing, identify that record under coverage gaps. Include only questions reviewers raised and merge requirements you independently verified.
