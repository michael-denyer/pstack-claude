# DeepSeek Harness tool mapping for pstack

DeepSeek Harness (DSH) uses this mapping regardless of its model provider. This is a skills-only integration, with no native pstack bundle, Pi extension, or routing hook. Check the current session's tool schemas: presets, executor modes, and delegation depth can change the exposed interfaces.

## Tool actions

| pstack / Claude action | DSH equivalent and boundary |
| --- | --- |
| Read a file (`Read`) | `read`, with path and line bounds. |
| Create a file (`Write`) | `write`. |
| Edit a file (`Edit`) | `edit`, with a literal replacement. |
| Find files (`Glob`) | `glob`. |
| Search contents (`Grep`) | `grep`. |
| Run a shell command (`Bash`) | `bash`, or the deployment's platform-specific shell tool. |
| Fetch a URL (`WebFetch`) | `web_fetch`. |
| Search the web (`WebSearch`) | Use an exposed web-search tool; there is no fixed name in this mapping. |
| Invoke a skill (`Skill`) | `skill` by its catalog name. Request `poteto-mode` by name; Claude slash-command syntax is not assumed. |
| Dispatch a subagent (`Agent` / `Task`) | `subagent` for a self-contained brief; `subagent_fork` for conversation context. |
| Continue or steer a subagent (`SendMessage`) | `send_message`, with the child's name returned at dispatch or shown by `list_agents`, or its Session id. It confirms inbox acceptance, not a reply. |
| List subagents | `list_agents`. |
| Stop a subagent | `interrupt_agent`, when exposed, requests a stop; its acceptance does not mean the child has stopped. Some DSH deployments omit the tool; then the session has no direct stop call. |
| Wait for subagent input | `wait_agent` waits for this caller's next-step inbox (messages, completion notices, or user steering), not for a named child. It returns `{ timedOut }`; `false` means input is pending. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | `todo_write` replaces the complete list. If absent, use poteto-mode's checklist fallback. |
| Ask the human (`AskUserQuestion`) | `ask_user_question`. |
| Wait for shell output | `job_output`, with the background job ID and `wait: true` when blocked. |
| Cancel a background job | `job_kill`, for a job rather than an agent or Host. |
| Long-running objective | `create_goal`, only for a direct human long-running objective under DSH's goal contract. |
| `ScheduleWakeup` / recurring `loop` | Use `schedule_create` only for an explicit scheduling request, with its time-zone and recurrence fields and `target: "this_session"`. Count a non-delegated SDK session with the schedule tools and such a request as able to wake itself while a Host runs. DSH's [SDK resume test](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/apps/cli/tests/profiles/sdk/schedule-resume.e2e.ts#L12-L73) restarts the client, and the overdue delivery reaches the model in the saved Session. That test runs with full access, so it does not show whether a woken turn stops at an approval prompt. A [delivery receipt](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/subsystems/schedule.md#L125-L142) confirms an inbox write, not a finished turn. DSH's [user guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/user/guide/schedule.md#L80) says a restarted Host restores the Session and sends an overdue reminder, but no test read for this mapping covers that outside the SDK. So in any other profile, or when you cannot tell which one this is, count the session as unable to wake itself. The minimal and chat presets omit the schedule tools, and DSH refuses a delegated subagent's calls. Without the schedule tools, in a delegated session, or without an explicit scheduling request, count the session as unable to wake itself. A session that counts as unable follows the playbook's unable-to-wake rules: keep checks inside the active turn and start no unattended work. |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

- `subagent` takes a short `description` and a complete `prompt`. DSH starts the child in the caller's workspace directory. `subagent_fork` inherits conversation context and uses its own schema; use `subagent` for independent reviews. Both return the child's name immediately and run asynchronously.
- Neither tool takes Claude Code's `subagent_type`, `readonly`, `isolation`, `run_in_background`, or `cwd`.
- Names such as `general-purpose`, `pstack:poteto-agent`, and `pstack:comment-sicko` are role instructions, not DSH agent types. Put the role, task boundary, skill paths, and expected result in the prompt.
- For a read-only reviewer, include that restriction in the brief; DSH has no `readonly` dispatch field. Report when filesystem enforcement is unavailable.
- For separate writing worktrees, prepare them before dispatch and give each worker its absolute worktree path in the brief. The child must address that worktree explicitly.
- Model overrides belong on `subagent` only when its live schema accepts them. Supply `provider` and `model` together, and select `reasoning_effort` from the catalog for that pair. Do not attach these fields to `subagent_fork` when its schema omits them.
- Delegation depth can remove child tools. A required independent review remains unverified when no child level is available.
- Completion arrives through the runtime. Observe actual completion before reusing a child's worktree. When only waiting remains, end the turn instead of polling.

## Skill locations

Where a pstack skill names `.claude/skills/`, on DSH project skills live under `.agents/skills/` or `.dsh/skills/` at the project root, and personal skills under `${DSH_HOME:-~/.dsh}/skills/` or `~/.agents/skills/`. The project root is the nearest ancestor that contains `.git`, or the working directory when none does.

When several folders hold a skill of the same name, DSH loads the first one [in this order](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/subsystems/skills.md#L64-L77): the project's `.dsh/skills/`, the project's `.agents/skills/`, any folder the deployment lists in `customSkillDirs`, `${DSH_HOME:-~/.dsh}/skills/`, then `~/.agents/skills/`. When `DSH_AGENTS_HOME` is set, DSH reads its `skills/` folder in place of `~/.agents/skills/`. DSH skips a folder that it cannot read until that folder recovers, so the next folder's copy loads instead.

## Per-skill notes

| Skill | On DeepSeek Harness |
| --- | --- |
| `reflect` | Work from the conversation in your context instead of running the Claude Code transcript finder, because this mapping names no DSH transcript store. For a pstack skill, show the destination before approval, and after approval copy the skill folder there: the repository's `.agents/skills/<skill>/` for a project copy, or `${DSH_HOME:-~/.dsh}/skills/<skill>/` for a personal one. DSH loads either copy ahead of the installed skill (see [Skill locations](#skill-locations)). The shared skills installation makes `~/.agents/skills/<skill>` a link into the pstack install, so do not copy to or edit through it. Edit a project or personal skill where it already lives. |
| `babysit` | Follow the scheduler row in Tool actions. If the scheduler row counts the session as unable to wake itself, use blocking checks where available while the turn is active and report the last observed state when it ends. |
| `arena` | Dispatch the candidates and the cross-judge with `subagent`, following Subagent policy and Model names below. |
| `interrogate` | Dispatch the independent panel with `subagent`, following Subagent policy and Model names below. |
| `architect` | For arena fan-out, dispatch with `subagent`, following Subagent policy and Model names below. |
| `how` | Dispatch the read-only investigator with `subagent`, following Subagent policy. |
| `no-comments` | DSH has no `pstack:comment-sicko` agent type. Dispatch the reviewer with `subagent`, and put the role and the skill path in the prompt. |
| `thermos` | DSH has no agent type for either reviewer. Dispatch each one with `subagent`, and put its role and skill path in the prompt. |
| `teach` | Dispatch how and why with `subagent`, following Subagent policy. |
| `create-verification-skill` | Write the project driver and feature map under `.agents/skills/verify/` at the project root (see [Skill locations](#skill-locations)). |
| `maintain-verification-skill` | Look for the project skill in both project folders in [Skill locations](#skill-locations), and follow Subagent policy for source readers. |
| `create-formal-verification-skill` | Write the project skill under `.agents/skills/<area>/` at the project root (see [Skill locations](#skill-locations)). |
| `maintain-formal-verification-skill` | Look for the project skill in both project folders in [Skill locations](#skill-locations). |
| `automate-me` | Use the project and personal folders in [Skill locations](#skill-locations). Work from available conversation context and report any unavailable history. |
| `recall` | Use available conversation context and the shared-record sweep; report unavailable history without searching Claude Code transcripts. |
| `show-me-your-work` | Audit against available conversation context and report any unavailable transcript evidence. Follow Subagent policy for the independent reviewer. |
| `setup-pstack` | This integration has no role sheet and no session hook, so skip the role mapping, the hook choice, and writing and wiring in the sheet. To detect models, use `list_subagent_models` when exposed. Otherwise use the native delegation defaults. The optional verification skill offers still apply. |
| `swarm` | Follow Subagent policy for separate writing worktrees. |

## Model names

DSH selects providers, models, and reasoning efforts through its current deployment. Do not pass Claude Code model aliases to DSH or use the Pi/Copilot mapping merely because the parent model comes from that provider. Use `list_subagent_models` when exposed: first list providers, then models for a provider, then efforts for the exact provider/model pair. Without that tool, use the deployment's model settings or omit unsupported selectors. Pass `provider`, `model`, and `reasoning_effort` only when the live delegation schema accepts them; omit all selectors to use its documented defaults.

Roles used by `arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos` are prompt responsibilities, not DSH model IDs or built-in agent types. Diverse-model panels (`arena`, `interrogate`) require distinct available model families; report when that is unavailable. Do not manufacture diversity by relabeling the same model.

This skills-only integration has no automatic per-role sheet reader. `setup-pstack` uses the native delegation defaults, as its Other runtimes table describes.
