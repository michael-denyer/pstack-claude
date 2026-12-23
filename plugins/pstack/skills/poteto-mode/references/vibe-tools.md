# Vibe mapping

Vibe loads pstack as a native plugin. Its manifest registers each skill as `pstack:<name>`, so `poteto-mode` is invoked as `pstack:poteto-mode` with the `skill` tool, and it declares a `session_start` hook that adds the poteto-mode mandate to the session's next user message. On native Windows the hook runs in the session's shell, as Vibe 3.2 picks it: Git Bash runs `session-start.sh`, and PowerShell, which Vibe uses when it finds no Git Bash, runs `session-start.ps1`. A sandboxed agent-server session runs the hook through cmd.exe, which starts `session-start.ps1` in Windows PowerShell. The four bundled agents load as subagent configurations under their `pstack:` names. Vibe's native format needs the manifest at the plugin root, so the installer copies the build's manifest and its `ai.mistral.vibe` directory there after the shared tree.

## Tool actions

| pstack / Claude action | Vibe equivalent and boundary |
| --- | --- |
| Read a file (`Read`) | `read_file`, with a line offset and limit. |
| Create a file (`Write`) | `write_file`. |
| Edit a file (`Edit`) | `edit`, with a literal `old_string` and `new_string`. |
| Find files (`Glob`) | No glob tool. Run `rg --files` or `find` through `bash`. |
| Search contents (`Grep`) | No grep tool. Run `rg` through `bash`. |
| Run a shell command (`Bash`) | `bash`. For a server or a long build, `process.start` and read it with `process.output`. |
| Fetch a URL (`WebFetch`) | `connector_web_search.open_url`. |
| Search the web (`WebSearch`) | `connector_web_search.web_search`. |
| Invoke a skill (`Skill`) | `skill`, with the `pstack:` prefix, such as `pstack:poteto-mode`. The bare name does not resolve. |
| Dispatch a subagent (`Agent` / `Task`) | `agents.spawn`, then `wait` for its result. |
| Continue or steer a subagent (`SendMessage`) | `agents.send_message`, with the child's `agent_path`. |
| List subagents | `agents.list`. |
| Stop a subagent | `agents.interrupt`. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | `todo`, which replaces the complete list. |
| Ask the human (`AskUserQuestion`) | `ask_user_question`. |
| Wait for shell output | `process.output`, with the process id and cursor. |
| Cancel a background command | `process.stop`. |
| `ScheduleWakeup` / recurring `loop` | No equivalent. Do not substitute a schedule for a single wake-up. Count the session as unable to wake itself. |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

- `agents.spawn` takes `name`, `message`, and either `config_name` or `instructions`. It has no `model`, `subagent_type`, `readonly`, `isolation`, or `run_in_background` field. A child without `config_name` does not inherit your instructions, so write its brief for the task. A skill's `general-purpose` child is one of these, spawned with `instructions`.
- Spawn returns at once. Call `wait` for the result, and `agents.list` to see whether a child is still running.
- `pstack:poteto-agent`, `pstack:comment-sicko`, and the two thermo-nuclear reviewers are Vibe subagent configurations, so pass one as `config_name`. A configuration carries its own instructions, so `message` is the task and the brief.
- A child runs on the session's model. To pin another model, name a configuration from `${VIBE_HOME:-~/.vibe}/agents/` in `config_name`; that file's `active_model` decides it. There is no per-call model field.
- For a read-only reviewer, state the restriction in the brief. Vibe has no `readonly` dispatch field, so report when filesystem enforcement is unavailable.
- For separate worktrees, create them before dispatch and give each child its absolute path. Vibe's `--worktree` flag applies to a session, not to one child.
- A child's completion arrives as a message. `agents.send_message` confirms delivery, not findings, and `agents.interrupt` requests a stop, not completion.

## Per-skill notes

| Skill | On Vibe |
| --- | --- |
| `setup-pstack` | The routing hook reads `${VIBE_HOME:-~/.vibe}/pstack-models.md` for its `session hook` line, and the agent reads its role lines. Vibe has no per-call model field, so a role model is an agent configuration's `active_model`. |
| `reflect` | The transcript finder reads Claude Code's `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`, so it finds nothing here. Vibe writes each session under `${VIBE_HOME:-~/.vibe}/logs/session/unified/<session-id>/`, where `meta.json` records its `title` and `working_directory` and `journal/` holds the turns as JSONL. Pick the session whose `working_directory` is this project and whose `title` matches this conversation, then read its `journal/`. If you cannot identify it, work from the conversation in your context and say the transcript was not found. |
| `swarm` | Create each worker's worktree before dispatch and pass its absolute path in the brief. |

## Model names

Claude Code model aliases are not Vibe model aliases. Vibe names a model in a `[[models]]` entry of `config.toml`, and `agents.spawn` has no model field: a child runs on the session's model, or on the `active_model` of the agent configuration its `config_name` names.

- The model sheet is `${VIBE_HOME:-~/.vibe}/pstack-models.md`. Vibe loads no sheet by itself, so reference it from `AGENTS.md` in that directory to have it in every session. Before a skill that needs a role model (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), read it.
- Express a role's model as an agent configuration under `${VIBE_HOME:-~/.vibe}/agents/` whose `active_model` names an alias from `config.toml`, and pass that configuration's name as `config_name`. There is no per-call model or effort field.
- Roles that default to the worker model (`feature, refactoring`): the worker model the user chose.
- Roles that default to the strongest model (`strongest judgment`): the strongest model the user chose.
- Diverse-model panels (`arena`, `interrogate`): the adversarial signal comes from model diversity, so spawn each panel member from a configuration on a different model. If only one model is configured, report that diversity was reduced.

`/setup-pstack` writes the sheet. On Vibe, list the aliases in `config.toml` and write only those.
