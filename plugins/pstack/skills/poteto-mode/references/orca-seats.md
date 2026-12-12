# Orca seats

This file applies to a Claude Code session that runs in [Orca](https://github.com/stablyai/orca), in one of its terminals or its chat panel, when the pstack sheet has an `orca seats:` line. The SessionStart hook points here only then. Anywhere else, ignore it.

An `orca seats:` line adds panel members that run in other harnesses as Orca workers, beside the Claude subagents that the `Agent` tool starts:

```text
orca seats: codex, antigravity gemini-4-neon xhigh
```

Each comma-separated seat is an Orca agent ID, then optionally a model ID that Orca lists for that agent, then optionally a reasoning effort, which Orca accepts only after a model. A two-word seat is an agent and a model, never an agent and an effort. A seat without a model runs on the model its agent is configured with. Give a model only to an agent that Orca's guide says takes one in a new workspace. At Orca 1.4.304 `opencode` does not, so give an `opencode` seat its agent ID alone. Use a seat only when it has one to three words, no word starts with `-`, each word holds nothing but letters, digits, `.`, `_`, `/`, `:`, and `-`, and Orca reports its agent as installed. Drop any other seat and say so. The sheet check reads only role lines, so it does not check this line. `setup-pstack` rewrites the whole sheet, so add the line again after you rerun it.

## Where seats run

Seats join one step, Phase B of the [arena](../../arena/SKILL.md) skill, which [interrogate](../../interrogate/SKILL.md) also runs for its adversaries. Each seat is one more arena runner, or one more interrogate adversary, beside the members from the `arena runners` or `interrogate reviewers` line. Every other agent that pstack starts stays an `Agent` subagent, including the arena cross-judge, the `thermos` reviewers, `swarm` workers, and `poteto-agent` delegates.

## Starting seats

1. Before the first seat, load Orca's own `orchestration` skill and follow it to resolve the Orca CLI and print its version-matched guide with `skills get orchestration`. Take every Orca command from that guide. This file names no flags, because Orca's CLI changes often. Orca's docs mark orchestration as experimental, turned on under Settings → Experimental.
2. Start the Claude members as the skill says. In the same step, start one Orca worker per seat, all in one Orca Run, with the seat's agent, model, and effort.
3. Give each seat its own new child workspace. This file does not rely on the commit Orca starts it from, so open the seat's brief with `git checkout --detach <sha>`, where `<sha>` is this session's `HEAD`. A checkout leaves out uncommitted changes, so for interrogate, put the scope's uncommitted changes in a folder outside the repository. From the repository root, the folder gets a `git diff --binary HEAD` patch, and a copy of each file that `git ls-files -z --others --exclude-standard` lists, at the same path relative to the root. Tell the seat to apply the patch and copy those files in after the checkout.
4. Give each seat the brief that the Claude members get, with absolute paths, and name its output location inside its own workspace. Add to every seat's brief: "Do not run `arena` or `interrogate`, ignore any pointer to the Orca seats reference, and start no Orca workers." That sentence is an instruction, not a block, so stop and drop a seat that Orca shows starting workers of its own. Orca stops a worker's helpers with it. Name any workspace those helpers made in the output.
5. End the turn. Claude Code wakes you as each subagent finishes, and Orca wakes you as each worker reports. Phase B is complete when every subagent has finished and every seat's worker has settled.
6. A seat that stops at a permission prompt waits in Orca for a person, so carry on with the rest of the panel. Once every other member has finished, give each seat that has not settled 10 more minutes, timed with a background command so the session wakes when the time runs out. If the seat waits at a permission prompt, deny it once, with a reason, through the guide's command. Stop and drop a seat that waits at a second prompt, or that has not settled when its time runs out.
7. Read each seat's output files at its workspace path, and its transcript with the guide's read command. Its `worker_done` message is only a summary. Arena reads every candidate end to end, and interrogate reruns each finding's command.

A seat that fails to start, or settles as failed, drops out. Say so in the output. Arena keeps at least two runners, so start another Claude member when a drop leaves fewer.

## Cost

Each seat is a full session of its harness, on that harness's own sign-in and plan.

## Clean up

Orca keeps each seat's workspace until it is removed. Clean up after arena's last Phase F pass, or after interrogate has rerun every finding, once the result is reported. Arena's base can be a seat's candidate, so first bring the synthesized artifact into this session's own workspace. Keep the workspace of a seat whose interrogate finding survived, and name its path in the output, because the finding's command runs there. Remove every other seat workspace this panel made with the worktree removal in Orca's `orca-cli` skill, never with `git worktree remove` or `--force`. When Orca refuses a removal, leave the workspace and name its path and branch in the output.

Written against the documentation of Orca 1.4.304, 2026-12-10.
