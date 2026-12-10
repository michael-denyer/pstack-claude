# Orca seats

This file applies to a Claude Code session that runs in [Orca](https://github.com/stablyai/orca), in one of its terminals or its chat panel, when the pstack sheet has an `orca seats:` line. The SessionStart hook points here only then. Anywhere else, ignore it.

An `orca seats:` line adds panel members that run in other harnesses as Orca workers, beside the Claude subagents that the `Agent` tool starts:

```text
orca seats: codex, antigravity gemini-4-neon xhigh
```

Each comma-separated seat is an Orca agent ID, then optionally a model ID that Orca lists for that agent, then optionally a reasoning effort, which Orca accepts only after a model. A seat without a model runs on the model its agent is configured with. The sheet check reads only role lines, so it does not check this line. `setup-pstack` rewrites the whole sheet, so add the line again after you rerun it.

## Where seats run

Seats join one step, Phase B of the [arena](../../arena/SKILL.md) skill, which [interrogate](../../interrogate/SKILL.md) also runs for its adversaries. Each seat is one more arena runner, or one more interrogate adversary, beside the members from the `arena runners` or `interrogate reviewers` line. Every other agent that pstack starts stays an `Agent` subagent, including the arena cross-judge, the `thermos` reviewers, `swarm` workers, and `poteto-agent` delegates.

## Starting seats

1. Before the first seat, load Orca's own `orchestration` skill and follow it to resolve the Orca CLI and print its version-matched guide with `skills get orchestration`. Take every Orca command from that guide. This file names no flags, because Orca's CLI changes often.
2. Start the Claude members as the skill says. In the same step, start one Orca worker per seat, all in one Orca Run, with the seat's agent, model, and effort.
3. Give each seat its own new child workspace, made from the current commit. A new workspace leaves out uncommitted changes, so for interrogate, write the scope's uncommitted changes to a patch file outside the repository and tell the seat to apply it first.
4. Give each seat the brief that the Claude members get, with absolute paths, and name its output location inside its own workspace.
5. End the turn. Claude Code wakes you as each subagent finishes, and Orca wakes you as each worker reports. Phase B is complete when every subagent has finished and every seat's worker has settled.
6. Read each seat's full output through Orca, not only its `worker_done` summary. Arena reads every candidate end to end, and interrogate reruns each finding's command.

A seat that fails to start, or settles as failed, drops out. Say so in the output. Arena keeps at least two runners, so start another Claude member when a drop leaves fewer.

## Cost and permissions

Each seat is a full session of its harness, on that harness's own sign-in and plan. A seat that stops at a permission prompt waits in Orca until someone answers it, so carry on with the rest of the panel.

## Clean up

Orca keeps each seat's workspace until it is removed. Once the panel's result is reported, remove the workspaces this panel made, with the commands Orca's guide gives.

Written against the documentation of Orca 1.4.304, 2026-12-10.
