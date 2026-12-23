# OpenCode mapping

OpenCode 2 loads the native pstack plugin, which registers each skill as `pstack-<name>`. Invoke `pstack:how` as `pstack-how` with the `skill` tool, and resolve relative references from the skill's base directory. Map `Read` to `read`, `Bash` to `shell`, and the `Skill` tool to `skill`.

## Tool actions

| pstack / Claude action | OpenCode 2 equivalent |
| --- | --- |
| Read a file (`Read`) | `read` with `path`, optional `offset` and `limit` |
| Write (`Write`) / edit (`Edit`) | `write` (`path`, `content`) / `edit` (`path`, `oldString`, `newString`, `replaceAll`) |
| Search (`Grep` / `Glob`) | `grep` (`pattern`, `path`, `include`, `caseSensitive`, `literal`, `limit`) / `glob` (`pattern`, `path`, `hidden`, `limit`) |
| Run a shell command (`Bash`) | `shell` with `command`, optional `workdir`, `timeout`, and `background` |
| Fetch a URL / search the web (`WebFetch` / `WebSearch`) | `webfetch` (`url`, `format` set to `"markdown"`, `"text"`, or `"html"`, `timeout`) / `websearch` (`query`) |
| Invoke a skill (the `Skill` tool) | `skill` with `id` (bundled skills use `pstack-<name>`) |
| Dispatch or continue a subagent (`Agent` / `Task`) | `subagent` with `agent`, `description`, `prompt`, optional `model` and `sessionID` (omit `sessionID` for a fresh child; always runs in the background) |
| Run Code Mode (`execute`) | `execute` with `code` |
| Ask the human (`AskUserQuestion`) | `question` with `questions` (`question`, `header`, `options` with `label` and `description`, `multiple`) |
| Track tasks (`TaskCreate` / `TaskUpdate` / `TodoWrite`) | Use `todowrite` with the complete todo list when exposed, or a local checklist if the tool is unavailable |
| Stop a subagent (`TaskStop`) | Use `cancel` only if the session exposes it (requires experimental full Code Mode); follow the stop rules below either way |
| Wake-up (`ScheduleWakeup`, the `loop` skill) | See the wake-up note below; OpenCode 2.4.6 exposes no wake-up tool by default |
| Claude transcript search (`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`) | Use [OpenCode history](#opencode-history); do not read Claude's projects directory |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent and session rules

- For Claude's `Agent` tool, use `subagent` with `agent`, `description`, and `prompt`. Omit Claude's `run_in_background`: OpenCode always runs subagents in the background. Omit `sessionID` for a fresh child and pass the returned ID only to continue that child. A fresh child does not have the parent's conversation: include the relevant brief and absolute paths to `poteto-mode/SKILL.md` and any needed skill files, so it can read them even without the `skill` tool. Map Claude's `subagent_type` to a registered ID, such as `pstack:poteto-agent` or `pstack:comment-sicko` for bundled roles. For another role, choose an available agent with the needed capabilities; do not assume `general-purpose` exists.
- For `isolation: "worktree"`, create a separate worktree at the required base. `subagent` starts at the parent's location and has no directory argument. Launch the child with a bootstrap brief to acknowledge readiness without writes or subagents, then let it go idle. Move that child by ID with `tools.opencode.session.move` in Code Mode or `opencode_session_move` when exposed directly. Resume the same ID for a read-only check of its actual working directory and Git HEAD. Send the write brief only after both match the assignment. If the move or verification is unavailable, leave that writer lane blocked.
- A `<background-result kind="subagent">` reports that the child went idle; it is not proof that the assignment is complete or that descendants and background jobs stopped. Read the result against the brief before counting it as complete.
- There is no `readonly` argument. For a read-only review use an independent agent that denies by default and allows only the reads it needs. Check effective permissions: inherited rules can override the agent's rules. Shell, Code Mode, edit, and mutating integrations must be denied before counting the review as read-only. If those permissions cannot be established, report the lane as unavailable.
- Map `AskUserQuestion` to the available `question` tool. Map `TaskCreate`, `TaskUpdate`, and `TodoWrite` to `todowrite` with the complete todo list, or use a local checklist if the tool is unavailable.
- To stop a worker, use `cancel` only if the session offers it. In OpenCode 2.4.5 the tool requires experimental full Code Mode and permission to use it. Leave the user's settings unchanged. Pass the recorded `sessionID` of your own direct `subagent` child in `ids`. For a child session ID, the tool does not accept another session's child, a Code Mode `agent()` worker, or an automation run. `Cancelled <id>.` means OpenCode stopped and waited for the tracked work it found in that child's tree. A reply that the child already finished or that no running work was found does not confirm that stop. The session can still be prompted again, so do not resume an abandoned writer.
- To confirm a worktree is clear, identify its writers and their descendants on the server that owns them. Use the recorded session IDs, walk `GET /api/session?parentID=<id>` through all pages, check `GET /api/session/active`, and check running jobs with `GET /api/experimental/job?sessionID=<id>&descendants=true&status=running`. These are server API reads, not model tools. OpenCode 2.4.5 checks at most 1,000 direct children per parent in a tree stop, and it cannot verify separately detached processes. Confirm those writers separately if present.
- If `cancel` is unavailable, as it is by default, ask the owning session or operator to stop any writer you cannot stop. A single-session interrupt or wait applies only to that session. An idle notification, an interrupt receipt, or an unavailable inventory does not establish that descendant sessions and jobs stopped. If you cannot verify that the worktree's writers have stopped, pause at the playbook's stop check and report what is still unconfirmed.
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
| `reflect` | Apply this row in place of the skill's Claude Code transcript and skill destination instructions. Skip the Claude Code transcript finder and indexer. The OpenCode `shell` tool provides the active ID in `OPENCODE_SESSION_ID`. Use that exact ID for `opencode session export <id> > <file>` against the server that owns this session. If connected to a non-default server, use the same `--server` URL and authentication. Never select by title or recency, list other sessions, or export without an ID. Read the export for this session only, including turns before compaction. Use a temporary file instead of a pipe, remove it when done, and add `--sanitize` when redaction is needed. If the active ID is unavailable or the export fails, work from the conversation in context and say the transcript was not found. Put an edited copy in `.opencode/skills/<skill>/` for the project or `${XDG_CONFIG_HOME:-~/.config}/opencode/skills/<skill>/` for personal use. Resolve the destination outside the installed plugin before editing. Copy a bundled skill under its bare ID `<skill>`; OpenCode loads it beside `pstack-<skill>`. Invoke the edited copy by its own ID. |
| `recall` | For the transcript search, follow [OpenCode history](#opencode-history) instead of the skill's Claude Code transcript instructions. |

## Model names

Claude Code model aliases are not OpenCode model IDs. Select a configured chat model only when the user explicitly asks for a model or variant; otherwise let the subagent inherit its model. OpenCode accepts `providerID/modelID` or `providerID/modelID#variant` in the `subagent` tool's `model` field. Look up the ID and variant with `tools.opencode.models` in Code Mode or `opencode_models` when tools are listed directly; do not guess.

- The model sheet is `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`. Add that path to the OpenCode configuration's `instructions` array to load role choices; the plugin reads the `session hook` setting directly.
- For role-model skills (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), treat a saved user choice as an explicit instruction only when it identifies a configured model. The `subagent` input has no separate effort field; use a listed `#variant` when requested. Omit `model` for `inherit-parent` or `auto`.
- For diverse-model panels, use different available providers only when the user requests those models. Otherwise inherit and state that model diversity was not established.

Use `opencode models` in the shell to list configured model IDs before writing the sheet.
