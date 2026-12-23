# Freehand tool mapping for pstack

Freehand discovers the shared Agent Skills tree. Start a fresh session and enter `/poteto-mode` or ask for a skill by name. This installation adds skills only. Freehand gives the model a shell and catalogs available skills in the first message. The project must be trusted for project instructions and skills to load. See [Freehand's usage guide](https://github.com/microsoft/FreeHand/blob/main/docs/usage.md).

## Tool actions

| pstack / Claude action | Freehand equivalent |
| --- | --- |
| Read, write, edit, list, or search files | Use `bash` with standard local commands. |
| Run a shell command | Use `bash` with `command`, a short `description`, and optional `timeout_s`. |
| Fetch a URL or search the web | Fetch through `bash` or use a configured MCP server that provides search. |
| Invoke a skill (the `Skill` tool) | Read its SKILL.md from the session's skill catalog with `bash`. |
| Read Claude Code transcripts (`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects`) | Use Freehand's [session history](#session-history). |
| Dispatch a subagent (the `Agent` tool) | Freehand exposes no native delegation tool. Use an in-session fallback only where the skill allows it. Report work that needs an independent agent as unverified. |
| Track tasks (`TaskCreate`, `TaskUpdate`, `TodoWrite`) | Use poteto-mode's Markdown checklist fallback. |
| Ask the human (`AskUserQuestion`) | Ask in the chat. In a headless run, return the question as part of the result if it blocks progress. |
| `ScheduleWakeup` / recurring `loop` | Count the session as unable to wake itself after the turn ends. Keep the work inside the active turn. |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

There are no dispatch fields for `subagent_type`, `run_in_background`, `readonly`, or `isolation`. The names `general-purpose`, `pstack:poteto-agent`, and `pstack:comment-sicko` describe work assigned to a subagent on other harnesses. Skills that require independent reviews or multi-model panels need a harness with delegation.

## Instructions and skills

Freehand reads `AGENTS.md` from its user home and from trusted projects, with `CLAUDE.md` as the project fallback. Its user skills live under `${FREEHAND_HOME:-~/.freehand}/skills/`. Freehand loads `.freehand/skills/` in a trusted project, and also reads that project's `.agents/skills/`. Project entries take precedence over user entries of the same name.

If a copied skill's relative link to a sibling skill is missing, find the named skill in the catalog and resolve the rest of the link from its directory.

## Session history

For the active session, read `$FREEHAND_SESSION/log/journal.jsonl`. It contains the conversation, commands and paths to shell output. For an older session, run `freehand sessions` from each in-scope working directory. Before changing directories, set `FREEHAND_HOME` to the absolute path two directories above `$FREEHAND_SESSION`. Increase `--limit` if the list does not reach the requested time window. Read only sessions from those lists. Use `freehand sessions export <id>` for a Markdown transcript. If an export omits part of a shell result, find that result in the session's journal and read its output file inside the same session directory. If the CLI or journal is unavailable, report the missing evidence.

## Per-skill notes

| Skill | On Freehand |
| --- | --- |
| `automate-me` | Scope mining through [session history](#session-history) and read the relevant chats sequentially. Look for existing mode skills in the catalog. Place a new mode one directory below the user or trusted project skills root. In place of `plugin-dev:skill-development`, use Agent Skills `name` and `description` frontmatter and the validation checks in [Authoring a skill](../playbooks/authoring-a-skill.md). Keep Automate Me's feedback and delivery steps in order. Freehand discovers skills with `disable-model-invocation`. If the user wants explicit activation, say so in the description. |
| `create-formal-verification-skill` | Write `.freehand/skills/<area>/SKILL.md` at the trusted project root. Keep the skill name tied to the area it verifies. |
| `create-verification-skill` | Write `.freehand/skills/verify/SKILL.md` and its feature map under `.freehand/skills/verify/features/` at the trusted project root. In a monorepo, write both under the touched package and start Freehand there to discover that package's skill. |
| `maintain-formal-verification-skill` | Find the formal verification skill in the trusted project's Freehand skill directories. |
| `maintain-verification-skill` | Find the driver and feature map under the trusted project's skill directories. Read each feature's source sequentially before driving the app. |
| `recall` | Use [session history](#session-history) for the requested working directories and time window. Read one or two selected chats directly. For a larger search, ask the user to narrow it or use a runtime with delegation. Keep the required shared-record sweep and search its available sources sequentially. |
| `reflect` | Follow [session history](#session-history) for the active session only. Freehand loads `.freehand/skills/` in a trusted project. Copy an approved project override to `.freehand/skills/<skill>/` and start a fresh session. Resolve symlinks before editing and keep the staged pstack files intact. |
| `setup-pstack` | Follow the Freehand section of [Other runtimes](../../setup-pstack/references/runtimes.md#freehand). Model and effort are session settings. |
| `show-me-your-work` | Audit the trail against the active session's journal. A required independent reviewer remains a separate gate. |

## Model names

Use `freehand models` to list models for the provider and `/model` to change the active session. At launch, choose a model with `--model` and a supported reasoning level with `--effort`. Freehand applies these settings to the session. This integration has no per-role overrides or routing hook.
