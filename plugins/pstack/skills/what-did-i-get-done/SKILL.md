---
name: what-did-i-get-done
description: Summarize authored commits over a user-specified time period into a concise update
---

# What did I get done

Resolve the requested interval to inclusive calendar dates. From the target checkout run `node "${CLAUDE_SKILL_DIR}/scripts/activity.mjs" FIRST_DAY LAST_DAY TIMEZONE` with YYYY-MM-DD dates and the user's IANA timezone. On other hosts use the [reader](scripts/activity.mjs) beside this skill.

The reader returns dated, authored non-merge commits from HEAD, with subjects, body excerpts and revert targets. Use those records directly. Inspect a commit with `git show` only when its behavior is still unclear. If the reader is unavailable, apply the same author-email and local author-date filters with Git.

Give the actual date range and a concise update on substantial shipped behavior. Account for reverts, omit cosmetic changes and uncommitted work, and avoid inferring motivation.
