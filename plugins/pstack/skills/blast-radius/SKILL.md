---
name: blast-radius
description: "Find what a change could break somewhere else before it ships, beyond the diff, and prove the one fact it's safe because of by running real code instead of writing it up. Use for 'blast radius of X', 'what could this break', reviewing a small diff you don't trust, or a brief that asserts something about existing code ('make X public', 'X already handles Y') before you design against that assertion."
---

# Blast radius

Find what changes beyond the diff. Before design, treat a claim about existing behavior as a hypothesis and find its consumers.

For a committed change run `python3 "${CLAUDE_SKILL_DIR}/scripts/impact.py" BASE HEAD` in the target checkout. On other hosts locate the [reader](scripts/impact.py) beside this skill. The reading list shows revision IDs, changed definitions and line ranges, cited source excerpts, head references, related docs and omitted-path counts. For an uncommitted change or unavailable reader, inspect the diff and search directly.

1. Read the changed behavior and its consumers from the cited lines. Cite deleted definitions at the base revision with their original path and line. Retrieve missing context with `git show REV:PATH` on either side. Check documentation for promises the change invalidates. The reading list is partial. Trace dynamic configuration, library versions and patches, timing, storage, wire formats, other languages and downstream callers where relevant.
2. Identify the one or two facts the change's safety depends on. Run the smallest test or consumer that could disprove each fact against the real code. For changed or removed behavior, run it at both revisions. Record the command, observed output and status. For a big or wide change use `arena` to compare independent investigations.
3. Report the change, the safety assumption and the evidence you reached (claim, source line, traced failure path, executable test, or running app). Cite confirmed risks with likelihood, cost and a check. Treat intent as unknown unless the change documents it. List what you actually cleared, mark unproven risks, and give the cheapest regression test before merge. Use `unslop` and strip private material before sharing.
