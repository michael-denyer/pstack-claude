# Freehand tool mapping for pstack

Freehand discovers the shared Agent Skills tree. Start a fresh session and enter `/poteto-mode` or ask for a skill by name. This installation adds skills only. Freehand gives the model a shell and catalogs available skills in the first message. The project must be trusted for project instructions and skills to load. See [Freehand's usage guide](https://github.com/microsoft/FreeHand/blob/main/docs/usage.md).

## Tool actions

| pstack / Claude action | Freehand equivalent |
| --- | --- |
| Read, write, edit, list, or search files | Use `bash` with standard local commands. |
| Run a shell command | Use `bash` with `command`, a short `description`, and optional `timeout_s`. |
| Fetch a URL or search the web | Fetch through `bash` or use a configured MCP server that provides search. |
| Invoke a skill (the `Skill` tool) | Read its SKILL.md from the session's skill catalog with `bash`. |
| Dispatch a subagent (the `Agent` tool) | Freehand exposes no native delegation tool. Use an in-session fallback only where the skill allows it. Report work that needs an independent agent as unverified. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | Use poteto-mode's Markdown checklist fallback. |
| Ask the human (`AskUserQuestion`) | Ask in the chat. In a headless run, return the question as part of the result if it blocks progress. |
| `ScheduleWakeup` / recurring `loop` | Count the session as unable to wake itself after the turn ends. Keep the work inside the active turn. |

There are no dispatch fields for `subagent_type`, `run_in_background`, `readonly`, or `isolation`. The names `general-purpose`, `pstack:poteto-agent`, and `pstack:comment-sicko` describe work assigned to a subagent on other harnesses. Skills that require independent reviews or multi-model panels need a harness with delegation.

## Instructions and skills

Freehand reads `AGENTS.md` from its user home and from trusted projects, with `CLAUDE.md` as the project fallback. Its user skills live under `${FREEHAND_HOME:-~/.freehand}/skills/`. Freehand loads `.freehand/skills/` in a trusted project, and also reads that project's `.agents/skills/`. Project entries take precedence over user entries of the same name.

## Per-skill notes

| Skill | On Freehand |
| --- | --- |
| `reflect` | Use the active session only. The shell's `FREEHAND_SESSION` identifies its session directory. Use its basename as the ID for `freehand sessions export <id>` in the current project. Freehand loads `.freehand/skills/` in a trusted project. Copy an approved project override to `.freehand/skills/<skill>/` and start a fresh session. Resolve symlinks before editing and keep the staged pstack files intact. |
| `setup-pstack` | Follow the Freehand section of [Other runtimes](../../setup-pstack/references/runtimes.md#freehand). Model and effort are session settings. |

## Model names

Use `freehand models` to list models for the provider and `/model` to change the active session. At launch, choose a model with `--model` and a supported reasoning level with `--effort`. Freehand applies these settings to the session. This integration has no per-role overrides or routing hook.
