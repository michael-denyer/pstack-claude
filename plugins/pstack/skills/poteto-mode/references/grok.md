# Grok Build tool mapping for pstack

Grok Build loads the pstack plugin's skills. It does not translate Claude Code tool names in those skills. Use the tools the session exposes; availability and permissions can differ.

## Tool actions

| pstack / Claude action | Grok Build equivalent |
| --- | --- |
| Read (`Read`) | `read_file` with `target_file` set to the path in the session's skills list |
| Write (`Write`) / edit (`Edit`) | `write` / `search_replace` |
| Shell (`Bash`) | `run_terminal_command` |
| Search (`Grep` / `Glob`) | `grep` / `list_dir` |
| Web (`WebSearch` / `WebFetch`) | `web_search` / `run_terminal_command` with `curl` |
| Skill (`Skill`) | Read the path from the session's skills list with `read_file`; `/poteto-mode` also expands the skill |
| Subagent (`Agent` / `Task`) | `spawn_subagent` with `prompt` and `description`; `background`, a skill's `run_in_background`, defaults to `true`; use `isolation: "worktree"` where needed |
| Wait for a subagent (`TaskOutput`) | `get_command_or_subagent_output` with its task ID |
| Send to a subagent (`SendMessage`) | `send_subagent_message`, off by default; `GROK_ACTIVE_AGENT_MESSAGES` or `[features] active_agent_messages` enables it. Without the tool, do not claim to have sent an update |
| Stop a subagent (`TaskStop`) | `kill_command_or_subagent` |
| Tasks (`TaskCreate` / `TaskUpdate` / `TodoWrite`) | `todo_write` |
| Questions (`AskUserQuestion`) | `ask_user_question` |
| MCP (`mcp__<server>__<tool>`) | `search_tool`, then `use_tool` |
| Wake-up (`ScheduleWakeup`, the `loop` skill) | For a single wake-up, start `sleep <secs> && <command>` with `run_terminal_command` and `block_until_ms: 0`. The tool says you get a notification when it finishes, in a new turn if your turn has ended. For user-authorized recurring work, `scheduler_create` schedules a prompt on an interval while the session is open; `scheduler_list` and `scheduler_delete` inspect or remove it. It is recurring-only: Grok Build 1.0.70 refuses `recurring: false` with "one-shot tasks are not supported", although its bundled docs list that form, so do not substitute a recurring schedule for a single wake-up. Each fire runs in a detached background subagent that cannot see the conversation, so the prompt must stand on its own. Grok's tool descriptions and bundled docs say that a scheduled fire, a finished background subagent, or a finished background command can wake the agent for a new turn, and a headless run woke for a finished background command, so count an interactive session as able to wake itself while it stays open. A headless `grok -p` run waits for its background work for up to 10 minutes after the latest turn ends, and its docs don't say that the wait covers a scheduled task, so count a headless run as unable. Recurring tasks expire after 7 days. |
| Claude transcript search (`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`) | Grok stores sessions under `${GROK_HOME:-~/.grok}/sessions`; inspect the relevant session there rather than Claude's projects directory |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

Grok does not inject the Claude SessionStart hook output. The Grok-only routing skill asks the model to read poteto-mode through its description; this is a model-followed hint, not guaranteed injection. The pstack `session hook: off` setting does not suppress it. Disable the plugin to remove the hint and its other skills.

## Subagent policy

poteto-mode's Subagents section dispatches `subagent_type: "pstack:poteto-agent"`, and other skills name `general-purpose`. The Grok build ships skills and no agent definitions.

- For `pstack:poteto-agent` or `general-purpose`, omit `subagent_type`. Grok cannot select a built-in type by name and runs an omitted type as `general-purpose`.
- Put the absolute path of `poteto-mode`'s `SKILL.md` in every brief that stands in for `pstack:poteto-agent`, as poteto-mode asks.
- For `pstack:comment-sicko`, which the **no-comments** skill spawns, omit `subagent_type` and tell the subagent in `prompt` to read `poteto-mode/references/agents/comment-sicko.md` in full first.
- `spawn_subagent` has no `readonly` field. For a skill's `readonly: true`, say in `prompt` that the subagent must not change files, and review its diff anyway.

## Model names

Skills name Claude Code model aliases in their Models sections. Grok Build's available models depend on the user's configuration; do not pass a Claude alias as a Grok model.

- The model sheet is `${GROK_HOME:-~/.grok}/pstack-models.md`. Before a skill that needs a role model (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), read it. With no sheet, use the runtime default; run `setup-pstack` only when the user asks to configure roles.
- The `spawn_subagent` tool says to omit `model` unless the user explicitly requests one. It has no effort parameter; when it cannot apply a sheet choice, report that limitation instead of claiming model diversity.
- Roles that default to the worker model (`feature, refactoring`): the worker model the user chose.
- Roles that default to the strongest model (`strongest judgment`): the strongest model the user chose.
- Diverse-model panels (`arena`, `interrogate`) require distinct models. Report when the available dispatch cannot provide that diversity.

`/setup-pstack` writes the sheet. Choose only models the session exposes.

## Per-skill notes

| Skill | On Grok Build |
| --- | --- |
| `why` | List MCP servers with `search_tool`, not from Claude Code's MCP files. |
| `automate-me` | Mine this workspace's sessions under `${GROK_HOME:-~/.grok}/sessions/<encoded-cwd>/`, not Claude Code's projects directory. Read `updates.jsonl` in the session folder. If that file is missing, use the conversation in context and say the transcript was not found. Write a new mode skill to `.grok/skills/<handle>-mode/SKILL.md` in the project, or to `~/.grok/skills/<handle>-mode/SKILL.md` when the user asks for a personal skill. |
| `recall` | Search this workspace's sessions under `${GROK_HOME:-~/.grok}/sessions/<encoded-cwd>/`. Read `updates.jsonl` in each session folder. Do not read Claude Code's projects directory. If the session folder is missing, say the history is unavailable and continue with the other evidence. |
| `reflect` | Read this session's `updates.jsonl` under `${GROK_HOME:-~/.grok}/sessions/<encoded-cwd>/<session-id>/`. Skip the Claude Code transcript finder and indexer. If that file is missing, work from the conversation in context and say the transcript was not found. Put an edited copy in `.grok/skills/<skill>/` for the project, or in `~/.grok/skills/<skill>/` for personal use. If the sandbox refuses the user folder, use the project folder. Never edit the installed plugin. |
| `show-me-your-work` | Audit the log against this run's `updates.jsonl` under `${GROK_HOME:-~/.grok}/sessions/<encoded-cwd>/<session-id>/`. Do not read Claude Code's projects directory. If that file is missing, say the audit could not read the transcript. |
