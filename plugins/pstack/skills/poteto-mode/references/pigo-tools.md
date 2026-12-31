# pigo tool mapping for pstack

pigo loads the shared Agent Skills tree from `~/.agents/skills/` (or `$PIGO_SKILLS_DIR`) and exposes each skill as a slash command and in the `<available_skills>` index. pigo's own `/swarm` command hides pstack's, so load that skill with the `skill` tool. The installer links the skills, installs the pstack pigo plugin at `$PIGO_HOME/plugins/pstack.mjs`, and adds a `UserPromptSubmit` hook to pigo's `config.json`, so pigo injects the poteto-mode mandate with each user prompt. pstack needs pigo 0.5.44 or later: earlier versions neither follow the linked skills nor open the plugin's question dialog. The plugin adds the `skill`, `todo_write`, and `ask_user_question` tools; the hook adds no role lines from the model sheet: the agent reads the sheet's role lines itself. pigo's `read`, `write`, and `edit` follow links and then refuse any file outside the working directory and the skills directory. The installer's links lead outside both, so use `bash` with `cat` for every pstack skill file, playbook, and reference, and for the model sheet. `find` and `grep` search only the working directory, so use `bash` to search the skills directory, with `find -L` or `rg -L` because its entries are links. Check the live tool schemas too, since tools and plugin tools can differ by configuration.

## Tool actions

| pstack / Claude action | pigo equivalent and boundary |
| --- | --- |
| Read a file (`Read`) | `read` with `path`, optional `offset` (line), and `limit` (lines). It refuses pstack's own files and the model sheet, so use `bash` for those. |
| Create a file (`Write`) | `write` with `path` and `content`. |
| Edit a file (`Edit`) | `edit` with `path`, `old_string`, `new_string`, and optional `replace_all`. |
| Find files (`Glob`) | `find` with `glob` and optional `path`. |
| Search contents (`Grep`) | `grep` with `pattern` and optional `path` and `glob`. |
| Run a shell command (`Bash`) | `bash` with `command` and optional `timeout_ms`; `run_in_background: true` starts a background job. |
| Wait for or stop a background command | `bash_output` with `bash_id` reads the job's output; `kill_bash` with `bash_id` stops it. |
| Fetch a URL (`WebFetch`) | `webfetch` with `url` and optional `prompt`. |
| Search the web (`WebSearch`) | `websearch` with `query` and optional `count`, `allowed_domains`, and `blocked_domains`. |
| Invoke a skill (the `Skill` tool) | `skill` from the pstack pigo plugin, with the skill name and optional arguments; it returns the skill's instructions and base directory. Without the plugin, open the matching `SKILL.md` from `<available_skills>` with `bash` and follow it. A user invokes a skill directly as a slash command. |
| Dispatch a subagent (the `Agent` tool) | `task` with a complete `prompt`, optional `description`, and optional `model`, `provider`, `connection`, and `thinking_level`. Emit several `task` calls in one message to run them in parallel. |
| Coordinate many workers | `swarm` with `action` one of `add`, `send`, `status`, `models`, `model`, `wait`, `kill`, `title`, or `board`; `workspace: "worktree"` keeps parallel writers apart. |
| Search pigo memory | `memory_search` with `query` and optional `scope`, `type`, and `limit`. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | `todo_write` from the pstack pigo plugin replaces the complete todo list; each item has a content and a status of pending, in_progress, or completed. Keep it beside the Markdown checklist fallback for a session where the plugin is absent. |
| Ask the human (`AskUserQuestion`) | `ask_user_question` from the pstack pigo plugin, with one to four questions and their options; in an interactive TUI or line-based REPL session on pigo 0.5.44 or later it opens a question dialog and returns the user's answers. In a headless run the host has no UI and returns an error: ask in the chat reply, or return the question as part of the result when it blocks progress. |
| `ScheduleWakeup` / recurring `loop` | pigo's `schedule_create` (with `prompt` and `at` or `every_seconds`, `date`, `time`, `time_zone`), `schedule_list`, and `schedule_delete` (with `id`) keep session-local reminders in memory. A reminder is delivered only when a run is about to settle, so nothing fires after a turn ends. Count the session as unable to wake itself after the turn ends; keep waiting work inside the active turn. |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

- `task` takes a short `description` and a complete `prompt`. The child starts with a fresh context and the parent's workspace, and its final text returns to the parent as the tool result.
- A `task` child gets only the file, search, shell, and web tools. It has no `<available_skills>` list, no `skill`, `todo_write`, or `ask_user_question`, and no `task` or `swarm` of its own. Name the absolute path of each `SKILL.md` it needs, tell it to open them with `bash` and `cat`, and start every worker from the parent. The first line of a `task` or `swarm` kickoff becomes ``Use `bash` with `cat` to read <path>/worker.md before anything else.`` A `swarm` worker has the same limits on skill files.
- `task` has no Claude Code `subagent_type`, `readonly`, `isolation`, or `run_in_background` parameter. Names such as `general-purpose`, `pstack:poteto-agent`, and `pstack:comment-sicko` are role instructions, not pigo agent types. Put the role, task boundary, skill paths, and expected result in the prompt.
- For a read-only reviewer, state the restriction in the prompt and ask it not to use `write`, `edit`, or side-effecting `bash` calls. pigo has no read-only dispatch parameter, so the restriction is not enforced by the runtime.
- For separate writing worktrees, use `swarm` with `workspace: "worktree"`, which starts each worker in its own worktree. `task` has no `isolation` parameter, and a `task` child's file tools refuse paths outside the parent's working directory.
- Model overrides go on `task` as `model`, `provider`, `connection`, and `thinking_level`; see [Model names](#model-names).
- A required independent review stays unverified when no child can run. Completion arrives as the `task` result; wait for it rather than polling.

## Instructions and skills

pigo injects the `AGENTS.md` in the directory it starts in. It does not look in parent directories and does not read `CLAUDE.md`. Put standing instructions in `AGENTS.md`, and start pigo in the directory that holds it.

pigo loads skills only from its skills directory: `~/.agents/skills/` by default, or `$PIGO_SKILLS_DIR` when set. It has no project skill folder, so `.claude/skills/` and `.agents/skills/` in a repository are not loaded. The installer links each pstack skill into that skills directory, and pigo follows those symlinks.

pigo reads lifecycle hooks from `hooks` in `${PIGO_HOME:-~/.pigo}/config.json` and `[hooks]` in `config.toml`. The installer adds one `UserPromptSubmit` group to `config.json` that runs `hooks/session-start.sh pigo`; rerunning the installer replaces that group and leaves the user's own hooks and settings alone. pigo gives a hook's context to one model request and does not keep it, so the hook runs on every user prompt; a `task` child does not get it. The hook injects the poteto-mode mandate as JSON `additionalContext` unless the model sheet's `session hook: off` line or `PSTACK_SESSION_HOOK=off` turns it off. To uninstall the hook by hand, remove the `UserPromptSubmit` group whose command runs pstack's `session-start.sh`. Invoking `/poteto-mode` explicitly still works when the hook is off.

The pstack pigo plugin is a JSON-RPC plugin executable at `$PIGO_HOME/plugins/pstack.mjs`. pigo discovers it with the other plugins, and it declares the `skill`, `todo_write`, and `ask_user_question` tools. Remove that file to uninstall the plugin. The installer writes the plugin's skills directory to `pstack.json` beside the plugin, because pigo strips `PIGO_*` variables from plugin environments. The todo list lives in the plugin process, so it is session-local.

pigo ships no Claude Code `plugin-dev:skill-development` skill. Author skills as `<name>/SKILL.md` directories with `name` and `description` frontmatter.

MCP tools named `mcp__<server>__<tool>` are not built in. pigo can load a pi extension or MCP adapter installed with `pigo install npm:<package>`; without one, the session exposes no MCP tools.

## Session history

pigo stores its own sessions under `$PIGO_HOME/sessions/` (or `~/.pigo/sessions/`), not under Claude Code's `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`. List them with `pigo session list --project`, or all projects with `pigo session list --all`, then read a transcript with `pigo session export <id>`. Do not read Claude Code's projects directory, which holds Claude Code history rather than pigo's. For the active session, use the conversation in context, because pigo exposes no session ID variable to its tools.

## Per-skill notes

| Skill | On pigo |
| --- | --- |
| `automate-me` | Scope mining uses pigo sessions through [Session history](#session-history). Look for existing mode skills in `<available_skills>`. Place a new mode one directory below the skills root, `~/.agents/skills/` or `$PIGO_SKILLS_DIR`. In place of `plugin-dev:skill-development`, use Agent Skills `name` and `description` frontmatter and the validation checks in [Authoring a skill](../playbooks/authoring-a-skill.md). Keep Automate Me's feedback and delivery steps in order. pigo leaves a skill with `disable-model-invocation: true` out of `<available_skills>` and keeps its slash command, and the plugin's `skill` tool refuses it, so only the user can start it. |
| `create-formal-verification-skill` | pigo has no project skill folder. Write the skill under the project, for example `.pigo/skills/<area>/SKILL.md`, and link its directory into the skills directory in use. Do not point `PIGO_SKILLS_DIR` at the project: pigo loads one skills directory, so that would hide pstack's skills. Keep the skill name tied to the area it verifies. |
| `create-verification-skill` | pigo has no project skill folder. Write the driver and feature map under the project, for example `.pigo/skills/verify/`, and link that directory into the skills directory in use. Do not point `PIGO_SKILLS_DIR` at the project, which would hide pstack's skills. |
| `maintain-formal-verification-skill` | Find the formal verification skill in the skills directory in use, or in the project directory its link leads to. |
| `maintain-verification-skill` | Find the driver and feature map in the skills directory in use, or in the project directory its link leads to. Read each feature's source sequentially before driving the app. |
| `recall` | Use [Session history](#session-history) for the requested working directories and time window. Read one or two selected sessions with `pigo session export`. For a larger search, ask the user to narrow it. Keep the required shared-record sweep and search its available sources sequentially. |
| `reflect` | pigo loads skills only from the user skills directory configured by pigo, with no project skill folder. Work from the conversation in context instead of Claude Code's transcript finder. After approval, place the edited copy in a real directory under the skills root, not through the pstack link, and tell the user it applies wherever pigo uses that directory; the pstack links point into the pstack install. |
| `setup-pstack` | Follow the pigo section of [Other runtimes](../../setup-pstack/references/runtimes.md#pigo). The routing hook reads the sheet's `session hook` line; role lines are read by the agent, not injected by the hook. |
| `show-me-your-work` | Audit the trail against the conversation in context and the `task` results. A required independent reviewer stays a separate gate. |

## Model names

Skills name Claude model aliases in their Models sections. pigo does not resolve Claude aliases. Pass a model pigo can resolve as the `task` tool's `model`: a model ID, a connection name, `<connection>:<model>`, or an alias from `[swarm.models]` in `config.toml`. `thinking_level` takes `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`; a `<spec> @<effort>` suffix on `model` does the same. List pigo's aliases and connections with the `swarm` tool's `action: "models"` or `pigo provider list`, a connection's models with `pigo provider models <connection>`, and the session's presets with `/models`.

- The model sheet is `${XDG_CONFIG_HOME:-~/.config}/pigo/pstack-models.md`. The routing hook reads only its `session hook` line, so before a skill that needs a role model (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), read it with `bash` and `cat`. With no sheet, omit `model` to inherit the parent's model.
- Roles that default to the worker model (`feature, refactoring`): the worker model the user chose.
- Roles that default to the strongest model (`strongest judgment`): the strongest model the user chose.
- Diverse-model panels (`arena`, `interrogate`) need distinct configured models. When only one model family is reachable, vary `thinking_level` and note in the verdict that model diversity was reduced.

`/setup-pstack` writes the sheet. Write only aliases, connections, or model IDs the session lists.
