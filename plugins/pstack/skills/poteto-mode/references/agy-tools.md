# Antigravity tool mapping for pstack

The Antigravity CLI (`agy`) loads the native pstack plugin manifest, the skills, and the `SessionStart` hook. Resolve each Claude Code tool, model, and path a pstack skill names here.

## Tool actions

| pstack / Claude action | Antigravity equivalent |
|------------------------|------------------------|
| Read a file | `read_file` |
| Create a file | `write_file` |
| Edit a file | `edit_file` |
| Run a shell command | `run_command` (and `manage_task` to inspect, send input to, or kill background tasks) |
| Search file contents / find files | Run `rg` to search file contents and `rg --files` or `fd` to find files via `run_command` |
| Fetch a URL / search the web | `search_web` or `curl` via `run_command` |
| Invoke a skill (the `Skill` tool, `/command`) | Use `read_file` on the path in the `<skills>` catalog. Read `poteto-mode/SKILL.md` in full: the native loader includes only the first 24,000 bytes of a skill body. |
| Dispatch a subagent (the `Agent`/`Task` tool) | `invoke_subagent` with `TypeName`, `Role`, `Prompt`, `Model`, and `Workspace` |
| Dispatch N parallel subagents in one turn | N `invoke_subagent` calls in one response |
| Wait for a subagent result | End the turn (call no more tools). Antigravity resumes the session automatically when a subagent sends a message or finishes. |
| Continue or steer a subagent (`SendMessage`) | `send_message` with `Recipient` set to the subagent's `conversationId` and `Message` |
| List or stop subagents | `manage_subagents` with `Action: "list"`, `"kill"`, or `"kill_all"` and `ConversationIds` |
| Track tasks (the todolist; `TaskCreate` / `TaskUpdate`, or `TodoWrite` on Claude Code) | `update_steps` with the whole `steps` list, each with a `title` and a `status` (`pending`, `in_progress`, `done`, `skipped`, `failed`); a skipped step keeps its place with status `skipped`. It takes at most 12 steps with titles of 2 to 6 words, so give it that short plan, and keep the uncommitted `todo.md` checklist poteto-mode describes as well (`.audit/<task-slug>.todo.md` when sessions share a checkout), with the playbook steps verbatim and each `skip: <reason>` line. |
| Ask the human a fixed-choice question (`AskUserQuestion`) | `ask_question` with `questions` (`question`, `options`, `is_multi_select`) |
| Schedule a self-paced re-invocation (`ScheduleWakeup`, the `loop` skill) | `schedule` with `DurationSeconds` (one-shot timer) or `CronExpression` (recurring schedule) and `Prompt` |
| Call an MCP tool (`mcp__<server>__<tool>`) | Call the MCP tool directly as declared in the session's tool list |
| Search Claude Code transcripts under `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/` | Read Antigravity transcripts under `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl` (or `antigravity` / `antigravity-ide` under `~/.gemini/`). Do not read Claude Code's projects directory. |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

poteto-mode's Subagents section sets Claude-specific defaults (`subagent_type: "pstack:poteto-agent"`, `run_in_background: true`). On Antigravity:

- pstack's own agents and every read-only role run on the built-in `self` or `research`. The Antigravity install omits the plugin's agent definitions, which name no `tools`, and Antigravity gives such an agent no shell and no file-writing tool. Even if an older install still lists them in `<subagents>`, never pass `poteto-agent`, `comment-sicko`, `thermo-nuclear-review-subagent`, `thermo-nuclear-code-quality-review-subagent`, or their `pstack:` forms as `TypeName` or `--agent`.
- `pstack:poteto-agent` and `general-purpose` map to `TypeName: "self"` when the subagent writes files, runs commands that change anything, or needs the network from the shell, and to `TypeName: "research"` for other read-only work. One marked `readonly: true` always uses `research`. Give each `poteto-mode` delegate the installed path to `poteto-mode/SKILL.md` from `<skills>` with `~` expanded, and tell it in `Prompt` to read the entire file with `read_file` first, including the Models and Reasoning effort sections at the end.
- `pstack:comment-sicko`, which the **no-comments** skill spawns on Claude Code, maps to `TypeName: "self"` because it edits files to delete comments and may run commands or web searches to verify external rules. Resolve `poteto-mode/references/agents/comment-sicko.md` from `poteto-mode`'s path in `<skills>` with `~` expanded, and tell the subagent in `Prompt` to read that file in full with `read_file` first.
- `pstack:thermo-nuclear-review-subagent` and `pstack:thermo-nuclear-code-quality-review-subagent`, which the **thermos** skill spawns on Claude Code, map to two `TypeName: "research"` calls. `research` may have no network access, so when a review needs pull request discussion, read it with `gh` in this session after both reviewers report, and use it when you combine their findings. Give each subagent the installed path to `thermo-nuclear-review/SKILL.md` or `thermo-nuclear-code-quality-review/SKILL.md` from `<skills>` with `~` expanded, and tell it in `Prompt` to read that skill in full with `read_file` first and review only the diff and file excerpts in `Prompt`.
- `invoke_subagent` always runs asynchronously in the background, so `run_in_background: true` needs no extra flag.
- `readonly: true` (reviewers, explorers, critics) maps to `TypeName: "research"`. It has `read_file`, `run_command`, `search_web`, and the session's MCP tools, and no `write_file` or `edit_file`. Antigravity describes it as a read-only sandbox with no network access. Whether its shell is held to that is unchecked, so tell it in `Prompt` to run only read-only commands, and pass it anything that `gh` or `curl` has to fetch.
- `isolation: "worktree"` maps to `Workspace: "share"` (creates a shared git worktree-style workspace) or `Workspace: "branch"` on `invoke_subagent`, or a manual `git worktree add` path named in `Prompt`. `Workspace: "branch"` can clone the repository, and a clone has its own Git directory, so give an Autopilot owner there the absolute path of the program store.
- Keep the rest of the policy unchanged. Pass file pointers not inlined context, and review every subagent's diff yourself.

## Model names

Skills name Claude Code model aliases in their Models sections. Those aliases do not resolve on Antigravity (`agy`). Antigravity's `invoke_subagent` `Model` parameter accepts `inherit` (the default, which uses the parent session's active model) and any specific model display names declared in the session's `invoke_subagent` `Model` enum (such as `Gemini Neon (High)`, `Gemini Neon (XHigh)`, `Gemini Carbon (Medium)`, `Orchestrator (Neon)`, or third-party models when enabled on the account). Never pass the bare tier aliases `pro`, `flash`, or `flash_lite`: `pro` selects `gemini-helium-tiered-xhigh`, `flash` selects `gemini-4-hydrogen-tiered-high`, and `flash_lite` selects `gemini-3.5-flash-lite`, so they silently route work to a different model family than the explicit display name you intended. Pass an explicit display name from the enum (prefer `Gemini Neon (High)` or `Gemini Neon (XHigh)` for Neon work) when a specific model is requested, or omit `Model` (`inherit`) to use the parent session's active model.

- The model sheet is `~/.gemini/config/pstack-models.md`. It sits behind Antigravity's system protection boundary, so outside `/setup-pstack`, do not read or write it directly from agent tools. The plugin's `SessionStart` hook reads it and appends any valid role lines (explicit `Gemini`, `Claude`, `GPT-*`, or `Orchestrator (...)` display names, `inherit`, and pstack aliases; bare tier aliases are rejected) to the session context as the user's saved pstack model choices, dropping any trailing `@<level>` effort suffix because `invoke_subagent` takes no separate effort parameter (thinking level is part of the display name when offered). Take role overrides from those lines (or from `AGENTS.md` / `GEMINI.md` when pasted there, including any `Model` enum display name from another family that the hook does not forward). After them the hook names each role whose saved line it ignored. Omit `Model` for those roles.
- When no saved role override is present for a role-model skill (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), omit `Model` (equivalent to `inherit`) so subagents run on the parent session's active model. Do not run `setup-pstack` just because no sheet is injected, and never pass the bare tier aliases `pro`, `flash`, or `flash_lite`.
- Pass each saved role value as `Model` on `invoke_subagent` when it is in `invoke_subagent`'s `Model` enum for this session. For `inherit`, `inherit-parent`, or `auto`, omit `Model`. If a saved value is not in `invoke_subagent`'s `Model` enum in this session, omit `Model` and tell the user that their saved choice is not available in this session.
- Roles that default to the worker model (`feature, refactoring`) or strongest model (`strongest judgment`): omit `Model` (`inherit`) unless the user configured an explicit override.
- Diverse-model panels (`arena`, `interrogate`): the adversarial signal comes from model diversity. When the user has configured a panel list in the sheet, pass each entry that is in `invoke_subagent`'s `Model` enum (omitting `Model` for `inherit`, `inherit-parent`, or `auto`). Do not fan out across the bare tier aliases `pro`, `flash`, and `flash_lite` to simulate diversity, and do not invent model choices; when no panel list is configured in the sheet, keep the panel on the parent model (omit `Model`) and report that model diversity was not established. When a panel runs only models from one family (for example, all Gemini models), report that cross-family diversity was not established.

`/setup-pstack` prints or updates the sheet when the user asks to configure explicit model overrides or turn off the `SessionStart` hook. Antigravity accepts `inherit` and exact display names from `invoke_subagent`'s `Model` enum and rejects bare tier aliases; the Copilot sheet checker rejects underscores, spaces, uppercase letters, and parentheses in model IDs and does not apply to Antigravity.

## Session routing hook

Antigravity runs the plugin's `SessionStart` hook when a new session starts. The hook outputs an `injectSteps` `systemMessage` JSON payload containing the Antigravity routing mandate, any valid saved role lines from `~/.gemini/config/pstack-models.md` (rebuilt from checked values so the agent never needs to read that protected file), and the names of any roles whose line it ignored. When that sheet contains `session hook: off`, the payload leaves out the mandate and keeps the role lines and ignored-role names, since the agent cannot read the sheet itself. With none of those left, the hook prints `{}`.

## Driver and bundled skills pstack references

The [driver policy](../SKILL.md#non-negotiables) selects the app driver. For skills and drivers named by these workflows, use these Antigravity equivalents:

| Skill or driver named in pstack | On Antigravity |
|---------------------------------|----------------|
| `run` (drive a CLI/TUI to see a change work) | Run the app yourself via `run_command` and observe the real output. |
| Project UI driver | Use the project's verification skill under `.agents/skills/` or `.claude/skills/`, or drive the UI with browser/CLI tools. |
| `plugin-dev:skill-development` (Claude's SKILL.md authoring guidance) | Read Antigravity's built-in `agy-customizations` skill (`docs/skills.md`). Keep `name` plus `description` frontmatter and progressive disclosure under 24 KB per `SKILL.md`. |
| `loop` (recurring/self-paced re-invocation, used by `babysit`) | Use the `schedule` tool with `DurationSeconds` or `CronExpression`. Nothing here shows that a scheduled `Prompt` returns to this session after the turn ends, so count the session as unable to wake itself. |

Project skills, the ones `create-verification-skill` writes under `.claude/skills/`, load from `.agents/skills/` (or `.claude/skills/` when registered) in the workspace.

## Per-skill notes

Most skills need only the tables above. These need one more mapping:

| Skill | On Antigravity |
|-------|----------------|
| `interrogate` | Each adversary is an `invoke_subagent` call; omit `Model` (`inherit`) unless the `SessionStart` hook injected a saved `interrogate reviewers` override, and report that model diversity was not established when adversaries share the parent model or one model family. |
| `setup-pstack` | The [Other runtimes](../../setup-pstack/references/runtimes.md) table and its Antigravity section give the sheet path, protection-boundary fallback, and `invoke_subagent` `Model` values listed in [Model names](#model-names). |
| `architect` | A large or contested design goes through the **arena** skill: one `invoke_subagent` call per runner, using the `SessionStart` hook's saved `arena runners` line when present and omitting `Model` otherwise. |
| `how` | The one read-only subagent maps to `invoke_subagent`. |
| `arena` | The parallel candidates map to `invoke_subagent` calls; omit `Model` (`inherit`) unless the `SessionStart` hook injected a saved `arena runners` override. Skip the Phase C cross-family judge when all candidates and the parent share one model family, and report that Phase C was skipped. |
| `no-comments` | Dispatch via `invoke_subagent` with `TypeName: "self"` and tell it in `Prompt` to read `poteto-mode/references/agents/comment-sicko.md` in full with `read_file` first, as Subagent policy describes. |
| `thermos` | Dispatch two `invoke_subagent` calls with `TypeName: "research"`, telling each in `Prompt` to read `thermo-nuclear-review/SKILL.md` or `thermo-nuclear-code-quality-review/SKILL.md` in full with `read_file` first and review only the diff and file excerpts in `Prompt`. |
| `swarm` | Each worker is an `invoke_subagent` call; use `Workspace: "share"` or `git worktree add` for writing workers. |
| `teach` | Running `how` and `why` in parallel maps to two `invoke_subagent` calls in one response; image generation uses `image-generator` via `invoke_subagent`. |
| `why` | List MCP servers from the tools Antigravity exposes to the session, not from Claude Code's MCP files. |
| `figure-it-out` | Each principle skill it names resolves like any other skill (Tool actions above). |
| `no-prose` | Load `principle-encode-lessons-in-structure` using the skill lookup in Tool actions. |
| `typescript-best-practices` | Each principle skill it names resolves like any other skill (Tool actions above). |
| `recall` | Read the Antigravity transcripts that Tool actions locates. |
| `reflect` | Pass the current session's transcript, which Tool actions locates, to the transcript reading the skill does. |
| `show-me-your-work` | Check the log against this session's transcript or context, not a Claude Code transcript. |
| `automate-me` | Follow the `agy-customizations` skill alongside `unslop`, and write the mode skill under `.agents/skills/` or `~/.gemini/config/skills/`. |
| `create-verification-skill` | Write the generated skill where Antigravity discovers project skills, `.agents/skills/verify/`, instead of `.claude/skills/verify/`. |
| `maintain-verification-skill` | The parallel per-feature source readers map to `invoke_subagent` fan-out; the project-local skill lives under `.agents/skills/`. |
| `create-formal-verification-skill` | Write the generated skill to `.agents/skills/<area>/`, named for the area it verifies. |
| `maintain-formal-verification-skill` | Project skills, the formal verification skill among them, live under `.agents/skills/`. |
| `babysit` | `loop` and `AskUserQuestion` resolve through the tables above (`schedule` and `ask_question`). |

## Vendored scripts

Use `run_command` to run the scripts under `skills/poteto-mode/scripts/`. The `watch-pr/watch-pr` watcher needs Bun and the GitHub CLI (`gh`). Run `worktree-audit.mjs` with Node.js. It uses `gh` to look up each branch's PR. It does not read Antigravity transcripts.

## Instructions file

Where a pstack skill says "your instructions file", on Antigravity that is `AGENTS.md` or `GEMINI.md` in the workspace, or `~/.gemini/config/AGENTS.md` globally. On Claude Code it is `CLAUDE.md`.
