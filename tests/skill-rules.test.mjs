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
    phrase: "In the Claude desktop app, `mcp__ccd_turn__update_plan` asks for items of about seven words.",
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
});
