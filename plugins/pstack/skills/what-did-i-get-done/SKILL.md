---
name: what-did-i-get-done
description: Summarize authored commits over a user-specified time period into a concise update
---

# What did I get done

## Trigger

Need a short, high-signal summary of work completed in a specific time range (for example: yesterday, last 3 days, or last week).

## Workflow

1. Resolve the requested time window into concrete dates.
   From the target checkout run `node "${CLAUDE_SKILL_DIR}/scripts/activity.mjs" FIRST_DAY LAST_DAY TIMEZONE` with inclusive calendar dates and the user's IANA timezone (on other hosts, locate the [reader](scripts/activity.mjs) beside the skill). It selects authored non-merge commits from HEAD and shows revert targets and short body excerpts. Expand an unclear entry with `git show` before describing it. If the reader is unavailable, use the Git steps below.
2. Read commits authored by the current git user email within that range.
3. Exclude merge commits and uncommitted changes.
4. Synthesize the most important shipped changes into a concise status update.
5. Include the actual date range used in the final summary.

## Guardrails

- Be extremely concise and information-dense.
- Prioritize substantial behavior or architecture changes.
- Omit cosmetic-only changes (formatting, imports, minor renames).
- Do not infer intent or motivation. Describe changes functionally.

## Output

- One short summary suitable for a status update
- Real date range
- Optional 2-5 bullets for major changes only
