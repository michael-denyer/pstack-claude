// Port-local rules live in files the port has forked, which tools/sync.mjs
// three-way merges: a clean merge is written, and a conflict is written with
// markers for a human to resolve. A rule dropped in either reads as a clean
// sync, so each one is pinned here by the sentence that carries it, with the
// issue or PR that earned it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const skillsDir = fileURLToPath(new URL("../plugins/pstack/skills", import.meta.url));

const rules = [
  {
    source: "#331 Codex session effort with an explicit model",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "pass the final level as `reasoning_effort`",
  },
  {
    source: "#545 Codex passes model and reasoning_effort only when the schema has each",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "check the exposed schema before resolving either, and pass each only when the schema has it.",
  },
  {
    source: "#545 Codex without reasoning_effort skips effort resolution",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "Without `reasoning_effort`, skip the effort steps below and say that the dispatch set no level",
  },
  {
    source: "#545 Codex without model claims no distinct model",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "so say so instead of claiming a distinct model.",
  },
  {
    source: "#331 unknown Codex session effort",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "Do not substitute an omitted `reasoning_effort` for the missing starting level.",
  },
  {
    source: "#331 resolve active Codex effort before dispatch",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "run `node <poteto-mode-dir>/scripts/codex-session-effort.mjs` before dispatching",
  },
  {
    source: "#548 Arena Phase C needs known different families",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "Run Phase C only when the effective judge and provisional winner are known to be different families.",
  },
  {
    source: "#548 Arena skips cross-family check then continues Phase D",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "If the judge's family is unknown or repeats the winner's family, report the skipped cross-family check and continue with Phase D scoring.",
  },
  {
    source: "#665 a Codex scheduled task under admin-required approvals wakes only a step that needs none",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "so it is a wake-up only when none of the step's commands would wait for an approval.",
  },
  {
    source: "#665 the Codex CLI and IDE extension count no wake-up the docs don't show",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "the docs don't say that one can return to a Codex CLI or IDE extension session, so count that session as unable to wake itself after the turn ends.",
  },
  {
    source: "#658 a Codex prompt for unattended work gets Autonomous run's wake-up check, with or without /loop",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "When a prompt asks for unattended work, as the [overnight recipe](../../poteto-help/references/recipes.md#away-and-back) does, apply step 2 of [Autonomous run](../playbooks/autonomous-run.md) whichever playbook or skill runs it, whether or not the prompt still contains `/loop`.",
  },
  {
    source: "#735 the Codex loop row points at the unattended-work rule at the top of the file",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "A prompt that asks for unattended work, with or without `/loop`, gets the wake-up check at the [top of this file](#codex-tool-mapping-for-pstack).",
  },
  {
    source: "#658 a Codex agent handing out a prompt for unattended work says where it can wake, or that none can",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "When you hand such a prompt to the user, say which of the Codex clients in [Wake-up verdicts](#wake-up-verdicts) can wake it after the turn ends, or that none can.",
  },
  {
    source: "#658 an interactive Codex CLI session keeps unattended work going with an active goal",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "In an interactive Codex CLI session, that wake-up is an active goal. Create one with `create_goal` for the exit condition, and mark it `complete` with `update_goal` once the condition holds.",
  },
  {
    source: "#658 a Codex goal turn waits with commands that need no approval",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "The next turn starts as soon as one ends, so wait on CI or a reviewer inside a turn, with commands that run without an approval.",
  },
  {
    source: "#658 a Codex session with no active goal stays unable to wake itself",
    file: "poteto-mode/references/codex-tools.md",
    phrase: "If `create_goal` fails or no goal is active, count the session as unable to wake itself.",
  },
  {
    source: "#658 a Codex goal arms no tick that must schedule its own wake-up",
    file: "poteto-mode/references/codex-tools.md",
    phrase:
      "A goal schedules no wake-up time, so it does not arm a tick that must schedule its own wake-up, such as the audit tick in [Autopilot full](../playbooks/autopilot-full.md). For such a tick, count the session as unable to wake itself after the turn ends.",
  },
  {
    source: "#71 callable driver policy",
    file: "poteto-mode/SKILL.md",
    phrase: "fall back to `run` when the repo has none",
  },
  {
    source: "#71 generated skill name",
    file: "create-verification-skill/SKILL.md",
    phrase: "YAML frontmatter (`name: verify`",
  },
  {
    source: "#71 preserve the original generator trigger",
    file: "create-verification-skill/SKILL.md",
    phrase: "make a control skill for this repo",
  },
  {
    source: "#71 maintain older generated skills",
    file: "maintain-verification-skill/SKILL.md",
    phrase: "or `.claude/skills/verify-*/` from an older generator",
  },
  {
    source: "#71 formal skill must not take the driver name",
    file: "create-formal-verification-skill/SKILL.md",
    phrase: "never `verify` or a `verify-` prefix, which belong to the driver skill `/create-verification-skill` writes",
  },
  {
    source: "#71 formal maintainer skips the driver skill",
    file: "maintain-formal-verification-skill/SKILL.md",
    phrase: "The project `verify` skill that `/create-verification-skill` writes drives the app and is not one.",
  },
  {
    source: "#72 task fallback keeps skipped steps",
    file: "poteto-mode/SKILL.md",
    phrase: "with the playbook steps verbatim and each `skip: <reason>` line",
  },
  {
    source: "#72 task fallback is a local checklist",
    file: "poteto-mode/SKILL.md",
    phrase: "an uncommitted `todo.md` Markdown checklist",
  },
  {
    source: "#229 parallel sessions keep separate todolists",
    file: "poteto-mode/SKILL.md",
    phrase: "When several sessions share the checkout, name it `.audit/<task-slug>.todo.md`",
  },
  {
    source: "#387 desktop app plan tool is named",
    file: "poteto-mode/SKILL.md",
    phrase: "In the Claude desktop app, the `ccd_turn` server's `update_plan` tool asks for items of about seven words.",
  },
  {
    source: "#387 desktop app keeps the verbatim checklist",
    file: "poteto-mode/SKILL.md",
    phrase: "keep this checklist as well, with the playbook steps verbatim and each `skip: <reason>` line",
  },
  {
    source: "#58 stop before you re-delegate",
    file: "poteto-mode/SKILL.md",
    phrase: "Stop the abandoned agent first, and confirm it stopped.",
  },
  {
    source: "#58 delegate isolation",
    file: "poteto-mode/playbooks/feature.md",
    phrase: "Give every file-writing delegate its own worktree",
  },
  {
    source: "#228 delegate worktree starts from the branch",
    file: "poteto-mode/playbooks/feature.md",
    phrase: "create its worktree with `git worktree add <path> -b <delegate-branch> HEAD`",
  },
  {
    source: "#59 item 1 drain the roster",
    file: "poteto-mode/playbooks/opening-a-pr.md",
    phrase: "stop every one that holds it, including grandchildren you never launched",
  },
  {
    source: "#494 Opening a PR opens it over REST when gh pr create hits a GraphQL refusal",
    file: "poteto-mode/playbooks/opening-a-pr.md",
    phrase:
      "When `gh pr create` fails with a GraphQL refusal, as in a Claude Code cloud session, push the branch and open the PR with the REST command in [Opening a PR](../references/cloud-session-pr-reads.md#opening-a-pr).",
  },
  {
    source: "#736 a REST PR from another repository of the base's organization names head_repo",
    file: "poteto-mode/references/cloud-session-pr-reads.md",
    phrase:
      "For a head branch in another repository owned by the same organization as the base, GitHub's REST docs also require `head_repo`, the head repository's owner and name, so add `-f head_repo='<head owner>/<head repository>'`.",
  },
  {
    source: "#59 item 2 verify the process",
    file: "principle-prove-it-works/SKILL.md",
    phrase: "Verify the process as well as the outcome.",
  },
  {
    source: "#59 item 3 red is a colour",
    file: "principle-prove-it-works/SKILL.md",
    phrase: "Red is a colour, not a measurement.",
  },
  {
    source: "#59 item 3 quote the failure content",
    file: "tdd/SKILL.md",
    phrase: "Quote the failure content",
  },
  {
    source: "#59 item 4 search the places the rules name",
    file: "recall/SKILL.md",
    phrase: "A search that skips a place the project's rules name is not exhausted.",
  },
  {
    source: "#59 item 5 blast-radius before design",
    file: "blast-radius/SKILL.md",
    phrase: "a brief that asserts something about existing code",
  },
  {
    source: "#59 item 6 load the platform skill",
    file: "poteto-mode/SKILL.md",
    phrase: "load that platform's skill",
  },
  {
    source: "#59 item 7 severity picks the artifact",
    file: "poteto-mode/SKILL.md",
    phrase: "severity decides its artifact, not where it turned up",
  },
  {
    source: "#86 confirm the first status read",
    file: "poteto-mode/playbooks/babysit.md",
    phrase: "confirm that the PR or stack it reports matches the request",
  },
  {
    source: "autopilot verify loop: only findings the diff causes go back",
    file: "poteto-mode/playbooks/autopilot-full.md",
    phrase: "A problem the PR's base already has, whether trunk or the PR below it in a stack, doesn't block unless the PR copies it or newly reaches it.",
  },
  {
    source: "autopilot verify loop: bounded rounds",
    file: "poteto-mode/playbooks/autopilot-full.md",
    phrase: "Two fix-forwards per PR is the ceiling.",
  },
  {
    source: "autopilot verify loop: size stated before fan-out",
    file: "poteto-mode/playbooks/autopilot-full.md",
    phrase: "A program of more than three owners waits for the operator's go on that size",
  },
  {
    source: "#188 no self-review in place of an independent one",
    file: "poteto-mode/SKILL.md",
    phrase: "Never count your own review, passing tests, or CI as the independent verdict.",
  },
  {
    source: "#188 a missing reviewer blocks the gate",
    file: "poteto-mode/SKILL.md",
    phrase: "Record `BLOCKED: independent review` in the todolist",
  },
  {
    source: "backnotprop/pstack#14 an outside rule nobody can check is held, not deleted",
    file: "poteto-mode/references/agents/comment-sicko.md",
    phrase: "the comment stays put as a `HOLD`, the one case where doubt is not meat",
  },
  {
    source: "backnotprop/pstack#14 a kill of an outside rule cites its evidence",
    file: "poteto-mode/references/agents/comment-sicko.md",
    phrase: "dies, and the kill cites the page or file",
  },
  {
    source: "backnotprop/pstack#14 the parent keeps each HOLD",
    file: "no-comments/SKILL.md",
    phrase: "and where to check it is not an ambiguous keep. Leave it in place and report it open.",
  },
  {
    source: "backnotprop/pstack#14 a second rejection keeps the accepted findings",
    file: "no-comments/SKILL.md",
    phrase: "fail `/no-comments` for that report's rejected findings, not for the run.",
  },
  {
    source: "backnotprop/pstack#14 an outside-rule kill needs a refuting citation",
    file: "no-comments/SKILL.md",
    phrase: "unless the report cites a documentation page or source file that refutes the rule",
  },
  {
    source: "#567 item 6 a parked external gate becomes a unit",
    file: "figure-it-out/SKILL.md",
    phrase: "One you park becomes a unit with an owner and a local stand-in, not a note.",
  },
  {
    source: "#567 item 2 a gate counts only once its first run proves it",
    file: "figure-it-out/SKILL.md",
    phrase: "A gate counts only once its first run shows what it bound to",
  },
  {
    source: "#567 item 2 a gate's first run turns red on a planted failure",
    file: "figure-it-out/SKILL.md",
    phrase: "each step's own exit code, and a planted failure turning it red.",
  },
  {
    source: "#567 item 5 shared runtime resources are separated before a lock",
    file: "figure-it-out/SKILL.md",
    phrase: "Separate each per worker before adding a lock, and size fan-out and landing batches by the slowest exclusive gate left.",
  },
  {
    source: "#567 item 3 a second stop on a ruled shape asks for the class rule",
    file: "figure-it-out/SKILL.md",
    phrase: "ask once for the class rule and a control that proves membership",
  },
  {
    source: "#568 item 4 log.sh is not called through a command string in a variable",
    file: "show-me-your-work/SKILL.md",
    phrase: "fails in zsh, which does not word-split an unquoted variable.",
  },
  {
    source: "#568 item 2 what a rerun needs leaves session scratch",
    file: "show-me-your-work/SKILL.md",
    phrase: "in a committed or out-of-session location, not session scratch.",
  },
  {
    source: "#568 item 2 a second slip becomes a built guard",
    file: "show-me-your-work/SKILL.md",
    phrase: "makes the next row a built guard, not a promise.",
  },
  {
    source: "#568 item 1 a run that goes on past a landing reviews its trail there",
    file: "show-me-your-work/SKILL.md",
    phrase: "A run that goes on past a landing instead of handing back runs the audit above and this review at that landing.",
  },
  {
    source: "#568 item 1 reviewed by names the trail's reader",
    file: "show-me-your-work/SKILL.md",
    phrase: "The `reviewed by` line names the model that read the trail, not a unit's code reviewer.",
  },
  {
    source: "#536 Shipping requests no merge that outlasts a turn it can't wake from",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Request no merge that can outlast the turn, queued or automatic, and start no unattended work.",
  },
  {
    source: "#535 Shipping's wake-up limit cancels no gated merge pending on entry, and reports one left at turn end",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "The limit alone is no reason to cancel a gated merge already pending on entry. If one is still pending when the turn ends, report that nothing watches it.",
  },
  {
    source: "#82 Shipping cancels a pending merge without step 4's gates on entry",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Inspect pending merge requests on entry, and cancel and read back any that lack the verification gates in step 4 before a lengthy review.",
  },
  {
    source: "#73 Shipping resolves the driver skill through poteto-mode's Non-negotiables, a line tools/generate.mjs stamps as DRIVER_LINE",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Resolve the driver skill through [poteto-mode's Non-negotiables](../SKILL.md#non-negotiables).",
  },
  {
    source: "#82 Shipping lands only with the user's landing authority, one confirmed landing at a time",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Landing needs the user's landing authority, and each landing is confirmed before the next starts.",
  },
  {
    source: "#529 Shipping lands nothing when GitHub refuses GraphQL",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "When GitHub refuses GraphQL, as in a Claude Code cloud session where `ship-pr inspect` reports `unavailable`, nothing lands.",
  },
  {
    source: "#529 the watcher still reports PR status over REST when GraphQL is refused",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "The watcher still reports PR status there, over REST.",
  },
  {
    source: "#515 Shipping without GraphQL stops at merge-ready and reads PR state over REST",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Stop at merge-ready, report the limit, and read PR state with the REST commands in [Reading a PR from a Claude Code cloud session](../references/cloud-session-pr-reads.md).",
  },
  {
    source: "#536 Shipping's wake-up limits apply only when the session can't wake itself",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "When the session cannot wake itself after the turn ends, nothing watches a request that outlasts the turn.",
  },
  {
    source: "#536 Shipping stops a PR that needs a merge outlasting the turn at merge-ready",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "A PR that would need one stops at merge-ready, and you report the limit.",
  },
  {
    source: "#82 Shipping records the affected chain and leaves unrelated PRs alone",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Capture the affected chain bottom-to-top, each head branch and SHA, base branch and SHA, and the intended destination repository and branch, and leave unrelated PRs alone.",
  },
  {
    source: "#82 Shipping reads the merge safety reference before changing a PR",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Read [Merge and restack safety](../references/merge-safety.md) before merging, arming, rebasing, or retargeting.",
  },
  {
    source: "upstream's verdict record, kept by #272 when upstream cut it, with the base branch from #82",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Record each verdict's head SHA, base SHA, base branch, and stable `git patch-id` of the base-to-head diff.",
  },
  {
    source: "#82 a matching patch-id keeps a review only where it still applies",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "A matching patch-id keeps a review only after you check that it applies to the new destination and dependencies",
  },
  {
    source: "#82 Shipping re-verifies changed or uncertain behavior and reruns checks after every rewrite or retarget",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "so re-verify changed behavior or uncertain applicability, and rerun checks and mergeability after every rewrite or retarget.",
  },
  {
    source: "#82 Shipping merges under a service-enforced head condition",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Always merge the run's lowest unmerged PR under a service-enforced head condition, because a last-second read without one leaves a race.",
  },
  {
    source: "#82 a GitHub merge pins the head and confirms the destination first",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "--repo <owner/repo> --squash --match-head-commit <verified-head>`, and confirm the destination right before the request, since the head guard does not guard the base.",
  },
  {
    source: "#82 an Origin merge waits for a proven server-side head condition",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Use `origin pr merge <pr>` only once Origin's CLI proves an equivalent server-side head condition. Otherwise stop at merge-ready and report the limitation.",
  },
  {
    source: "#82 Shipping confirms each landing in the destination's history",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Then fetch the destination and confirm the merge commit is in its history, and stop the chain if anything contradicts the verified landing.",
  },
  {
    source: "#82 Shipping arms auto-merge only behind rules that enforce the verdict and CI",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "and only behind repository rules that enforce the verdict and required CI on the revision that will land.",
  },
  {
    source: "#82 a queue-required branch takes the auto-merge rules",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "A queue-required branch can turn a plain merge into queue admission, so it takes the same rules.",
  },
  {
    source: "#82 Shipping never changes protection settings or uses --admin",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Never change protection settings or use `--admin` to get there.",
  },
  {
    source: "#82 Shipping cancels pending merges before any push, rebase, or base edit",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "Before any push, rebase, or base edit, run `ship-pr inspect` and `ship-pr cancel-pending` from the safety reference for every PR the change can affect, and require a `cancelled` result.",
  },
  {
    source: "#82 a failed cancel stops Shipping until state is reconciled",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "If cancellation fails, state is unavailable, or a PR merges meanwhile, stop and reconcile actual state first.",
  },
  {
    source: "#82 a restack replays only the PR's own commits and pushes with a lease",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "replay only its own commits onto the merge result from the recorded old parent boundary, as in the safety reference, and push with a lease on the remote SHA captured before the rewrite.",
  },
  {
    source: "#55 Shipping runs the installed plugin's stack watcher; #272 kept upstream's \"under /loop in dynamic mode\" when upstream cut it",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "`skills/poteto-mode/scripts/watch-pr/watch-pr --queued-stack` under the installed plugin, under `/loop` in dynamic mode",
  },
  {
    source: "#82 each wakeup checks the landing revision against the approved record",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "At each wakeup, compare the landing revision, including the base OID, with the approved record through `ship-pr inspect`, and cancel a pending request whose evidence no longer applies.",
  },
  {
    source: "#56 the watcher owns blocker classification, GitHub's since #82",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "The watcher owns GitHub blocker classification.",
  },
  {
    source: "#56 and #82 Shipping keeps BLOCKER reasons and routes them through babysit",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Preserve `BLOCKER` reasons and route them through `playbooks/babysit.md`:",
  },
  {
    source: "#223 Shipping routes behind-base to the topology owner",
    file: "poteto-mode/playbooks/shipping.md",
    phrase:
      "conflicts and `behind-base` to the topology owner, threads and CI to the PR owner, human approval gates to a wait.",
  },
  {
    source: "#56 Shipping does not rearm an unchanged blocker",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Do not rearm an unchanged blocker.",
  },
  {
    source: "#56 WAITING is non-terminal, and #82 pending checks are neither failure nor completion",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "`WAITING`, including `merge-queue`, is non-terminal. Pending checks are neither failure nor completion.",
  },
  {
    source: "#56 Shipping diagnoses TIMEOUT and status-query blockers, and #82 unknown state never permits a merge",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "Diagnose `TIMEOUT` and `status-query` blockers, since unknown state never permits a merge.",
  },
  {
    source: "#82 Shipping's reply names what was armed or cancelled and read back",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "what was armed or cancelled and read back",
  },
  {
    source: "#82 Shipping's reply names unresolved state and service limits",
    file: "poteto-mode/playbooks/shipping.md",
    phrase: "any unresolved state or service limit",
  },
  {
    source: "#536 Autopilot-full arms no tick when the session can't wake itself",
    file: "poteto-mode/playbooks/autopilot-full.md",
    phrase: "there is no tick to arm, so start no unattended work and report the limit to the operator before the first owner starts.",
  },
  {
    source: "#658 Autonomous run picks no wake mechanism when the session can't wake itself",
    file: "poteto-mode/playbooks/autonomous-run.md",
    phrase:
      "When the session cannot wake itself after the turn ends, there is no wake mechanism to pick. Say so before the first iteration, and run only while the turn is active.",
  },
];

describe("port-local skill rules", () => {
  test("every pinned phrase is distinctive enough to pin a rule", () => {
    const phrases = rules.map((r) => r.phrase);
    expect(new Set(phrases).size).toBe(phrases.length);
    for (const phrase of phrases) expect(phrase.length).toBeGreaterThanOrEqual(20);
  });

  for (const { source, file, phrase } of rules) {
    test(`${file} keeps the rule from ${source}`, () => {
      expect(readFileSync(join(skillsDir, file), "utf8")).toContain(phrase);
    });
  }

  test("#548 the Codex spawn schema check comes before the session effort lookup", () => {
    const text = readFileSync(join(skillsDir, "poteto-mode/references/codex-tools.md"), "utf8");
    const gate = text.indexOf("check the exposed schema before resolving either");
    const lookup = text.indexOf("- For `session`, run `node <poteto-mode-dir>/scripts/codex-session-effort.mjs`");
    expect(gate).toBeGreaterThan(-1);
    expect(lookup).toBeGreaterThan(gate);
  });

  test("#735 the Codex unattended-work wake-up rule and its hand-off sentence come before the first section, and the loop row points at them", () => {
    const text = readFileSync(join(skillsDir, "poteto-mode/references/codex-tools.md"), "utf8");
    const rule = text.indexOf("When a prompt asks for unattended work");
    const handOff = text.indexOf("When you hand such a prompt to the user");
    const firstSection = text.indexOf("\n## ");
    expect(rule).toBeGreaterThan(-1);
    expect(handOff).toBeGreaterThan(-1);
    expect(firstSection).toBeGreaterThan(rule);
    expect(firstSection).toBeGreaterThan(handOff);
    const loopRow = text.split("\n").find((line) => line.startsWith("| `loop`"));
    expect(loopRow).toContain("gets the wake-up check at the [top of this file](#codex-tool-mapping-for-pstack).");
  });

  test("#658 the Codex goal sentences sit in the loop row, after the step that points at Wake-up verdicts", () => {
    const text = readFileSync(join(skillsDir, "poteto-mode/references/codex-tools.md"), "utf8");
    const loopRow = text.split("\n").find((line) => line.startsWith("| `loop`"));
    const verdicts = loopRow.indexOf("schedule the wake-up in this chat.");
    const goal = loopRow.indexOf("that wake-up is an active goal.");
    const tick = loopRow.indexOf("For such a tick, count the session as unable to wake itself after the turn ends.");
    expect(verdicts).toBeGreaterThan(-1);
    expect(goal).toBeGreaterThan(verdicts);
    expect(tick).toBeGreaterThan(goal);
    expect(loopRow).toContain("so wait on CI or a reviewer inside a turn, with commands that run without an approval.");
    expect(loopRow).toContain("If `create_goal` fails or no goal is active, count the session as unable to wake itself.");
  });
});
