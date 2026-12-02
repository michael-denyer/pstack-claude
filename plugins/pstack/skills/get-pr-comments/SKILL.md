---
name: get-pr-comments
description: Fetch and summarize review comments from the active pull request
---

# Get PR comments

From the target checkout run `node "${CLAUDE_SKILL_DIR}/scripts/feedback.mjs" --linked`. Omit the PR for the active branch or append a PR number or HTTPS URL. On other hosts locate the [reader](scripts/feedback.mjs) beside this skill. For code context run the reader with `[PR] --hunk COMMENT_ID`. If using native PR tools instead, collect each record's GitHub permalink.

## Output

Use **Actions** for open requests in priority order, **Open questions** for questions reviewers actually asked, and **Addressed** for resolved feedback. Put each item in one section, using this exact bullet shape:

    - Author, location — request or question and relevant thread state. SOURCE

Replace SOURCE with that record's complete Markdown `source` link on the same line. A reply introducing an action supplies its own link. A combined action carries all originating links. If you repeat an action, repeat its link. Put records without recoverable links under **Coverage gaps**, along with any unknown states or incomplete reads.

Report review decisions as recorded. Claim a review blocks merging only after checking the applicable branch rules.
