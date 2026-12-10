# Orca seats

This file applies to a Claude Code session that runs in [Orca](https://github.com/stablyai/orca), in one of its terminals or its chat panel, when the pstack sheet has an `orca seats:` line. The SessionStart hook points here only then. Anywhere else, ignore it.

An `orca seats:` line adds panel members that run in other harnesses as Orca workers, beside the Claude subagents that the `Agent` tool starts:

```text
orca seats: codex, antigravity gemini-4-neon xhigh
```

Each comma-separated seat is an Orca agent ID, then optionally a model ID that Orca lists for that agent, then optionally a reasoning effort, which Orca accepts only after a model. A seat without a model runs on the model its agent is configured with. Orca 1.4.304 gives an `opencode` seat a model only in an existing workspace, so give it the agent ID alone. Use a seat only when each of its words holds nothing but letters, digits, `.`, `_`, `/`, `:`, and `-`, and Orca reports its agent as installed. Drop any other seat and say so. The sheet check reads only role lines, so it does not check this line. `setup-pstack` rewrites the whole sheet, so add the line again after you rerun it.

## Where seats run

Seats join one step, Phase B of the [arena](../../arena/SKILL.md) skill, which [interrogate](../../interrogate/SKILL.md) also runs for its adversaries. Each seat is one more arena runner, or one more interrogate adversary, beside the members from the `arena runners` or `interrogate reviewers` line. Every other agent that pstack starts stays an `Agent` subagent, including the arena cross-judge, the `thermos` reviewers, `swarm` workers, and `poteto-agent` delegates.

## Starting seats

1. Before the first seat, load Orca's own `orchestration` skill and follow it to resolve the Orca CLI and print its version-matched guide with `skills get orchestration`. Take every Orca command from that guide. This file names no flags, because Orca's CLI changes often. Orca's docs mark orchestration as experimental, turned on under Settings → Experimental.
2. Start the Claude members as the skill says. In the same step, start one Orca worker per seat, all in one Orca Run, with the seat's agent, model, and effort.
3. Give each seat its own new child workspace, starting at the current commit. A new workspace leaves out uncommitted changes, so for interrogate, put the scope's uncommitted changes outside the repository, as a `git diff --binary HEAD` patch plus copies of the files `git ls-files --others --exclude-standard` lists, and tell the seat to apply them first.
4. Give each seat the brief that the Claude members get, with absolute paths, and name its output location inside its own workspace. Add to every seat's brief: "Do not run `arena` or `interrogate`, and start no Orca workers."
5. End the turn. Claude Code wakes you as each subagent finishes, and Orca wakes you as each worker reports. Phase B is complete when every subagent has finished and every seat's worker has settled.
6. A seat that stops at a permission prompt waits in Orca for a person, so carry on with the rest of the panel. Once every other member has finished, deny each prompt it still waits on, with a reason, through the guide's command. If it still does not settle, stop it and count it as dropped.
7. Read each seat's output files at its workspace path, and its transcript with the guide's read command. Its `worker_done` message is only a summary. Arena reads every candidate end to end, and interrogate reruns each finding's command.

A seat that fails to start, or settles as failed, drops out. Say so in the output. Arena keeps at least two runners, so start another Claude member when a drop leaves fewer.

## Cost

Each seat is a full session of its harness, on that harness's own sign-in and plan.

## Clean up

Orca keeps each seat's workspace until it is removed. Arena's base can be a seat's candidate, so first bring the synthesized artifact into this session's own workspace. Then remove each seat workspace this panel made with the worktree removal in Orca's `orca-cli` skill, never with `git worktree remove` or `--force`. Leave a workspace that holds uncommitted work the user has not released, and name it in the output.

Written against the documentation of Orca 1.4.304, 2026-12-10.
