# OpenCode mapping

OpenCode 2 loads the native pstack plugin, which registers each skill as `pstack-<name>`. Invoke `pstack:how` as `pstack-how` with the `skill` tool, and resolve relative references from the skill's base directory. Map `Read` to `read`, `Bash` to `shell`, and the `Skill` tool to `skill`.

## Claude action mapping

- For the `Agent` tool, use `subagent` with its available `agent`, `description`, and `prompt` fields. A Claude `subagent_type` names a role, not an OpenCode agent ID. The plugin registers each bundled agent as a subagent under its Claude Code name, so pass `pstack:poteto-agent` or `pstack:comment-sicko` as `agent` as written. OpenCode denies its subagents the `skill` tool, so the brief still gives the absolute path to `poteto-mode/SKILL.md`. For any other `subagent_type`, choose an available agent and put the absolute path to `poteto-mode/SKILL.md` in its brief. Do not assume `general-purpose` exists.
- Map `run_in_background: true` to the `subagent` tool's `background: true`. Use its returned `sessionID` to continue the same child. A Claude `readonly: true` flag has no direct equivalent; use an available read-only agent or permissions, and do not claim read-only isolation otherwise. `isolation: "worktree"` likewise requires a separately created worktree.
- Map `AskUserQuestion` to the available `question` tool. Map `TaskCreate`, `TaskUpdate`, and `TodoWrite` to `todowrite` with the complete todo list, or use a local checklist if the tool is unavailable.
- The `loop` skill's wake-up mechanism is runtime-specific. Schedule only when the user authorizes a schedule, and do not silently substitute a recurring schedule for a single wake-up. Where OpenCode offers `schedule_create`, use it under that rule, but nothing shows that its run returns to the session, so with that tool alone count the session as unable to wake itself. OpenCode 2.4.4 has no `schedule_create`. Its experimental `automation_create` takes a one-off `at` trigger, such as "in 20 minutes", or a recurring one, and sends its prompt to the session that created it unless told otherwise. Its tool group's description says to use these tools "when the user asks you to schedule, remind, repeat or check back on something, instead of waiting, sleeping or polling". OpenCode offers the automation tools only in a local session. Count a local session as able to wake itself while the OpenCode server runs and automations are on.
- `plugin-dev:skill-development` is a Claude plugin skill, not an OpenCode built-in. Use it only if available. Likewise, `.claude/skills/` and `CLAUDE.md` are Claude-specific paths, not proof that OpenCode loaded an instruction or skill.
- `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/` holds Claude transcripts, not this OpenCode session's history. Use an available OpenCode history source or say the history is unavailable.

## OpenCode history

Use this section for Recall and for the local transcript fallback in the Session pickup playbook. Skip `claude-project-dir.mjs` and Claude's transcript directory. Session pickup still reads the project checkpoint first. Search transcripts only if the checkpoint pointer is missing. Diagnose an unavailable or incomplete checkpoint as the playbook directs.

1. From the requested workspace or worktree, run `opencode session list --format json`. Use the OpenCode server and profile that own the requested history. For an explicitly connected server, pass the same `--server` URL and authentication.
2. Filter the returned `directory` before selecting IDs. OpenCode lists top-level sessions for a project, which can include multiple linked worktrees. For Git, resolve each directory's worktree root and compare its canonical path to the requested worktree's root. A shared Git common directory or a path prefix does not prove a worktree match. Outside Git, keep only the requested workspace directory and its descendants. Skip entries whose scope cannot be verified.
3. For Recall, apply the requested time window to `updated`. Use titles as clues for the topic, then search the scoped messages. Exclude the current session by `OPENCODE_SESSION_ID` when available. Do not guess which session is current from its title. If the listing limit can hide candidates in scope, increase `--max-count` or report the search as partial. For pickup, match a supplied ID exactly within the scoped list. If more than one candidate matches the supplied details, ask for the ID or a distinguishing detail. Do not pick the newest or assume titles are unique.
4. Export each selected ID with `opencode session export <id> > <file>`. Use a private temporary file and remove it after reading. Before reading messages, check that the JSON's `info.id` matches the selected ID and `info.location.directory` still belongs to the requested workspace or worktree. A failed listing or export, or missing or unverified metadata, means that history is unavailable. Do not retry without an ID or widen the workspace. Tell the user about missing history and continue with the other evidence the skill or playbook allows.

## Per-skill notes

| Skill | On OpenCode 2 |
| --- | --- |
| `setup-pstack` | Use the configured models listed by OpenCode and the model names guidance below. |
| `why` | Use connected sources where available and report missing evidence instead of assuming it. |
| `reflect` | The transcript finder reads Claude Code's folder, so it finds nothing here. From the session's directory, run `opencode session list --format json`, which lists that project's sessions newest first, and pick this conversation by its `title`; another open session can be newer. Run `opencode session export <id> > <file>` and read the file. The export holds every message, compacted turns included. Redirect it to a file, because a pipe can cut it short. Add `--sanitize` to redact sensitive transcript and file data. If the export fails, work from the conversation in your context and say the transcript was not found. |

## Model names

Claude Code model aliases are not OpenCode model IDs. Select a configured chat model only when the user explicitly asks for a model or variant; otherwise let the subagent inherit its model. OpenCode accepts `providerID/modelID` or `providerID/modelID#variant` in the `subagent` tool's `model` field. Look up the ID and variant with the `models` tool; do not guess.

- The model sheet is `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`. Add that path to the OpenCode configuration's `instructions` array to load role choices; the plugin reads the `session hook` setting directly.
- For role-model skills (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), treat a saved user choice as an explicit instruction only when it identifies a configured model. The `subagent` input has no separate effort field; use a listed `#variant` when requested. Omit `model` for `inherit-parent` or `auto`.
- For diverse-model panels, use different available providers only when the user requests those models. Otherwise inherit and state that model diversity was not established.

Use the `models` command to inspect configured models before writing the sheet.
