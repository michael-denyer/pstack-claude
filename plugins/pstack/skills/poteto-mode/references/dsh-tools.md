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
| `ScheduleWakeup` / recurring `loop` | Use `schedule_create` only for an explicit scheduling request, with its time-zone and recurrence fields. When a non-delegated session exposes the schedule tools and the user has explicitly requested scheduling, `target: "this_session"` queues a follow-up to this conversation; DSH restores the Session when the Host runs and the delivery is due, so count this session as able to wake itself while the Host runs. Minimal and chat presets omit the tools, and a delegated subagent's calls are refused. Without exposed schedule tools, in a delegated session, or without an explicit scheduling request, count the session as unable to wake itself. Follow the playbook's unable-to-wake rules, keeping checks inside the active turn and starting no unattended work. |
| `reflect` | DSH discovers project skills from `.dsh/skills/<skill>/` and `.agents/skills/<skill>/`, and user skills from `~/.dsh/skills/<skill>/` and `~/.agents/skills/<skill>/`. For an edited skill copy, use the repository's `.agents/skills/<skill>/` for a project copy or `~/.agents/skills/<skill>/` for a personal copy. The project root is the nearest ancestor containing `.git`, or the working directory when none exists. This mapping names no DSH session transcript store; work from the conversation in context. |

## Subagent policy

- `subagent` takes a short `description` and a complete `prompt`. DSH starts the child in the caller's workspace directory and takes no directory argument. `subagent_fork` inherits conversation context and uses its own schema; use `subagent` for independent reviews. Both return the child's name immediately and run asynchronously.
- Neither tool takes Claude Code's `subagent_type`, `readonly`, `isolation`, `run_in_background`, or `cwd`.
- Names such as `general-purpose`, `pstack:poteto-agent`, and `pstack:comment-sicko` are role instructions, not DSH agent types. Put the role, task boundary, skill paths, and expected result in the prompt.
- For a read-only reviewer, include that restriction in the brief; DSH has no `readonly` dispatch field. Report when filesystem enforcement is unavailable.
- For separate writing worktrees, prepare them before dispatch and give each worker its absolute worktree path in the brief. The child must address that worktree explicitly.
- Model overrides belong on `subagent` only when its live schema accepts them. Supply `provider` and `model` together, and select `reasoning_effort` from the catalog for that pair. Do not attach these fields to `subagent_fork` when its schema omits them.
- Delegation depth can remove child tools. A required independent review remains unverified when no child level is available.
- Completion arrives through the runtime. Follow the messaging, interruption, and waiting rows in Tool actions. Observe actual completion before reusing a child's worktree. When only waiting remains, end the turn instead of polling.

## Per-skill notes

| Skill | On DeepSeek Harness |
| --- | --- |
| `reflect` | Work from the conversation in context instead of running the Claude Code transcript finder. Use the reflect row in Tool actions for project or personal skill destinations. |
| `babysit` | Follow the scheduler row in Tool actions. If the scheduler row counts the session as unable to wake itself, use blocking checks where available while the turn is active and report the last observed state when it ends. |
| `arena` | Dispatch candidates and cross-judge using Subagent policy and Model names below. |
| `interrogate` | Dispatch the independent panel using Subagent policy and Model names below. |
| `architect` | For arena fan-out, follow Subagent policy and Model names below. |
| `how` | Brief the read-only investigator using Subagent policy. |
| `no-comments` | Give the reviewer role in the subagent prompt. |
| `thermos` | Brief each reviewer independently using Subagent policy. |
| `teach` | Dispatch how and why using Subagent policy. |
| `create-verification-skill` | Write the project driver and feature map under the repository's `.agents/skills/verify/` directory. |
| `maintain-verification-skill` | Use the DSH project skill roots in the reflect row and follow Subagent policy for source readers. |
| `create-formal-verification-skill` | Write the project skill under the repository's `.agents/skills/<area>/`. |
| `maintain-formal-verification-skill` | Locate the project skill in the DSH project roots in the reflect row. |
| `automate-me` | Use the project and user skill roots in the reflect row. Work from available conversation context and report any unavailable history. |
| `recall` | Use available conversation context and the shared-record sweep; report unavailable history without searching Claude Code transcripts. |
| `show-me-your-work` | Audit against available conversation context and report any unavailable transcript evidence. Follow Subagent policy for the independent reviewer. |
| `setup-pstack` | Skip the Claude-specific sheet and hook steps (steps 1–8); use `list_subagent_models` when exposed and native delegation defaults. The optional verification skill offers still apply. |
| `swarm` | Follow Subagent policy for separate writing worktrees. |

## Model names

DSH selects providers, models, and reasoning efforts through its current deployment. Do not pass Claude Code model aliases to DSH or use the Pi/Copilot mapping merely because the parent model comes from that provider. Use `list_subagent_models` when exposed: first list providers, then models for a provider, then efforts for the exact provider/model pair. Without that tool, use the deployment's model settings or omit unsupported selectors. Pass `provider`, `model`, and `reasoning_effort` only when the live delegation schema accepts them; omit all selectors to use its documented defaults.

Roles used by `arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos` are prompt responsibilities, not DSH model IDs or built-in agent types. Diverse-model panels (`arena`, `interrogate`) require distinct available model families; report when that is unavailable. Do not manufacture diversity by relabeling the same model.

This skills-only integration has no automatic per-role sheet reader. `setup-pstack` uses the native delegation defaults, as its Other runtimes table describes.
