# pstack reference

Start with the [README](../README.md) for installation and your first task.

## Slash commands

The package includes 68 skill directories: 44 public skills and 24 `principle-*` references. Claude Code uses `/pstack:<name>`, Pi uses `/skill:<name>`, and Muse lists each user-invocable skill as `/<name>`. In Codex, mention a skill with `$<name>`, such as `$poteto-mode`, or pick one from `/skills`.

Find each skill's instructions in the [skills tree](../plugins/pstack/skills/).

| command | use it when |
| --- | --- |
| `/poteto-mode` | default entry point for any non-trivial task |
| `/how` | walk through how a subsystem works |
| `/why` | investigate why something was built this way (parallel multi-MCP evidence) |
| `/architect` | settle types and module shape before writing code that crosses a function boundary |
| `/arena` | run N parallel attempts at the same task and pick the best parts |
| `/interrogate` | have three different models try to break a diff |
| `/automate-me` | draft your own personal -mode skill from recent transcripts |
| `/reflect` | capture a long task's lessons as a skill edit |
| `/correct` | find the mistakes agents keep repeating in a repo and make each one impossible, enforced at the highest level that works |
| `/tdd` | fix a bug by writing the failing test first, then the fix |
| `/benchmark-checklist` | vet a measured speedup or regression (limiter, tuning, errors, repeat runs, end-to-end relevance) before you report or act on it |
| `/typescript-best-practices` | ground type-system discipline in TypeScript syntax |
| `/teach` | explain a subsystem plainly by composing how + why |
| `/swarm` | fan out N parallel workers across slices or races, then return one aggregated report |
| `/technical-writing` | write docs, RFCs, readmes, PR descriptions, and commit messages to one layered standard |
| `/bro` | restate the last message in plain human language, no jargon |
| `/in-your-own-words` | play back your goal and the problem before the agent starts |
| `/sharpen` | make a task deeper, not bigger, by naming what a top expert would do and what would show the result is right, then rewrite the prompt to ask for that |
| `/reframe` | learn the expert words for what you're building, including terms borrowed from neighboring fields with checked sources, then get your description rewritten with them |
| `/figure-it-out` | design a rigorous, auditable playbook for a task no bundled playbook fits |
| `/show-me-your-work` | log decisions to a reviewable tsv decision trail |
| `/blast-radius` | find what a change could break beyond the diff and prove safety by running code |
| `/recall` | catch up on recent working context from chat history, live state, and the shared record |
| `/ketchup` | catch up on everything in this chat since your last message, with an executive summary for each action item |
| `/ketchup-video` | get the `/ketchup` catch-up as a short silent video of slides, with the calls waiting on you as text under it |
| `/setup-pstack` | configure pstack per-role model choices |
| `/poteto-help` | answer a question about pstack with the prompt to send and the file the answer came from |
| `/unslop` | clean up writing by removing AI tells |
| `/no-comments` | strip comments before review, fix the accepted findings, encode claimed constraints |
| `/create-verification-skill` | generate a project-local verification skill and feature map |
| `/maintain-verification-skill` | re-sync a drifted verification skill and its feature map |
| `/create-formal-verification-skill` | generate a project-local skill that formally verifies one high-risk property |
| `/maintain-formal-verification-skill` | re-sync a formal verification after the code it covers changed |
| `/statechart` | check a TLA+ model and draw it as a Mermaid statechart, with the shortest path to each state that breaks a rule |
| `/deslop` | deslop a diff before commit |
| `/babysit` | monitor an open PR, fix CI/comments, keep it merge-ready |
| `/thermo-nuclear-review` | audit a branch's changes for bugs, breakage, security issues, devex regressions, and feature-gate leaks |
| `/thermo-nuclear-code-quality-review` | extremely strict maintainability audit |
| `/thermos` | run both thermo-nuclear reviews as parallel subagents and synthesize their findings |
| `/make-pr-easy-to-review` | clean noisy history and improve PR description before review |
| `/fix-ci` | find failing PR checks, inspect logs, apply focused fixes |
| `/fix-merge-conflicts` | non-interactively resolve merge conflicts, validate, finalize |
| `/get-pr-comments` | fetch and summarize review comments from the active PR |
| `/what-did-i-get-done` | summarize authored commits over a user-chosen period |

## Runtime support

All runtimes share [one skills tree](../plugins/pstack/skills/). A skills-only installation includes the skills, scripts, agent references, and license notices. Claude Code, Codex, GitHub Copilot, Muse, MiniMax Code, and Antigravity use plugin hooks for routing. Kimi adds routing while its plugin is enabled, OMP adds it before main-agent turns, OpenCode adds it at each model step in root sessions, and Pi adds it through an extension that also supplies subagent tools. Grok exposes a routing hint through a skill description, which the model may not follow. Vibe loads the native plugin and adds routing through its `session_start` hook.

| Runtime | Setup and recorded verification |
| --- | --- |
| Claude Code | Install the marketplace plugin (Claude Code 2.1.292 or later). Skills use Claude tool names and model defaults; the plugin installs automatic routing. |
| Codex | Install the native plugin through the repository's marketplace and trust its hook through `/hooks`. The [Codex mapping](../plugins/pstack/skills/poteto-mode/references/codex-tools.md) translates Claude tools and model names. Shared skill symlinks were also detected in a live session. |
| Pi | Install the repository as a Pi package with `pi install` (Pi 1.5.1 or later). The [Pi extension](../plugins/pstack/pi/index.ts) registers the subagent, question, and wake-up tools and `/loop`, and the [Pi mapping](../plugins/pstack/skills/poteto-mode/references/pi-tools.md) translates Claude tools and model names. The [equivalence table](pi-equivalence.md) records each Claude Code mechanism and how it was verified on Pi 1.5.1. |
| GitHub Copilot | Install the plugin through the repository's marketplace; the CLI and the GitHub Copilot app share it. The [Copilot mapping](../plugins/pstack/skills/poteto-mode/references/copilot-tools.md) translates Claude tools, paths, and model roles, and maps app-only tools to CLI fallbacks. Install, routing, agent dispatch, and first-run setup are smoke-tested on the CLI; see [GitHub Copilot](#github-copilot). |
| Muse | Install the native plugin bundle with `muse plugins install`, then approve its hooks and agent definitions with `muse plugins approve pstack`. The [Muse mapping](../plugins/pstack/skills/poteto-mode/references/muse-tools.md) translates Claude tools, subagents, transcripts, and model roles. See [Muse](#muse). |
| OMP | Install through the marketplace as described in the [README](../README.md#install). The [OMP mapping](../plugins/pstack/skills/poteto-mode/references/omp-tools.md) covers tools and model roles. On OMP 18.16.0, installation from a local marketplace, skill access, and the routing toggle were verified with a synthetic provider; model compliance has not been tested. |
| Kimi Code CLI | Install the native plugin from a release containing its manifest, or test a clean local copy as described in the [README](../README.md#install). The [Kimi mapping](../plugins/pstack/skills/poteto-mode/references/kimi-tools.md) covers tool and model differences. On Kimi Code CLI 2.4.1 for macOS, installation and delivery of routing and skill content to a synthetic provider were verified; model compliance has not been tested. |
| Grok Build | Install the native plugin from a local checkout as described in the [README](../README.md#install). The [Grok mapping](../plugins/pstack/skills/poteto-mode/references/grok.md) covers tool and model differences. On Grok Build 1.0.70 for macOS, `tests/grok-smoke.py` checked that a synthetic provider received the routing skill description and explicit skill content. |
| MiniMax Code | Copy `plugins/pstack` into `${MINIMAX_DATA_DIR:-~/.minimax}/plugins/`, where MiniMax Code loads it as the local plugin `pstack@local` through its Claude Code reader, skills, agents, and routing hook included. The [MiniMax Code mapping](../plugins/pstack/skills/poteto-mode/references/minimax-tools.md) translates Claude tools, subagents, and model roles. On 0.7.4, synthetic-provider guest sessions delivered routing and the explicit `pstack:poteto-mode` skill when enabled, and disabled controls omitted them. Agent dispatch and real-model compliance remain unverified. Plugin loading is also checked by `tests/minimax-smoke.sh`. |
| Antigravity (`agy`) | Install a staged copy of `plugins/pstack` without `agents/` as described in the [README](../README.md#install), or run `npx open-pstack --only agy`. Antigravity reads [`.antigravity-plugin/plugin.json`](../plugins/pstack/.antigravity-plugin/plugin.json) and the root [`hooks.json`](../plugins/pstack/hooks.json). Antigravity bills plugin agents at 4x the standard Gemini quota rate ([antigravity-cli#1890](https://github.com/google-antigravity/antigravity-cli/issues/1890)), so the install omits `agents/` and the [Antigravity mapping](../plugins/pstack/skills/poteto-mode/references/agy-tools.md) routes subagents through built-in `self` and `research` alongside its tool, transcript, and model translations. On macOS, a signed-in `agy` 1.5.0 session received the routing instruction and read the full `poteto-mode` skill, and an earlier 1.5.0 session before `agents/` was omitted verified subagent dispatch. On Windows, the hook runs through the shell bundled with Git for Windows. CI checks the hook's launch through `cmd.exe` with only `Git\cmd` and System32 on PATH, which is what a default Git installation adds. A full Windows `agy` session is untested. |
| DeepSeek Harness | Use the [shared skills installation](#shared-skills-installation) and [DSH mapping](../plugins/pstack/skills/poteto-mode/references/dsh-tools.md). No native pstack bundle, routing hook, or role sheet is installed. On 0.2.2-rc.1, isolated registry/provider loading and a native subagent reply were checked; full playbook compliance and permission enforcement remain unverified. |
| Prime Agent | Its documentation describes shared-directory discovery; it has not been tested in a live session. Choose tools and models through Prime's configuration. |
| OpenCode 2 | Add the checkout's `plugins/pstack/opencode` directory to OpenCode's `plugins` array, or install the repository as a Git package with `opencode plugin add`. The native plugin registers bundled skills under `pstack-` IDs, registers the bundled agents as subagents under their Claude Code names, such as `pstack:poteto-agent`, and injects routing in root sessions. On 2.3.2, `opencode debug agents` lists the four agents; a subagent dispatch to one has not been run against a model. Explicit activation and routing were tested on 2.2.5 with a synthetic loopback provider; CLI delegation was previously verified on 2.0.30. Real model behavior for this plugin remains untested. See the [OpenCode mapping](../plugins/pstack/skills/poteto-mode/references/opencode-tools.md). |
| Vibe | Copy `plugins/pstack` into `~/.vibe/plugins/`, then copy `plugins/pstack/vibe/plugin.json` and `plugins/pstack/vibe/ai.mistral.vibe/` over it, because Vibe's native plugin format needs its manifest at the plugin root. The plugin registers each skill as `pstack:<name>`, adds the poteto-mode mandate through a `session_start` hook, and loads the four bundled agents as subagent configurations. The [Vibe mapping](../plugins/pstack/skills/poteto-mode/references/vibe-tools.md) translates Claude tools, subagents, transcripts, and model roles. On Vibe 3.2.0, a headless session received the mandate and listed `pstack:poteto-agent` and `pstack:comment-sicko` as subagent configurations. |
| Gemini CLI | Its documentation describes shared-directory discovery; it has not been tested in a live session. Use `/skills list` to check discovery and `/skills reload` after changes. |

These checks cover skill discovery. Delegation remains unverified on Prime Agent and Gemini CLI, as do their multi-model workflows. On those runtimes, agents must adapt Claude-specific tools, models, and configuration. Each mapping applies only to its runtime.

### Automatic routing

The Claude Code, Codex, and GitHub Copilot plugins load the same short [routing instruction](../plugins/pstack/hooks/session-start-context.md) on startup, resume, clear, and compact, and Codex also loads it when a chat is forked. The Kimi plugin contributes that instruction to the system prompt while enabled, with the limitations in its [mapping](../plugins/pstack/skills/poteto-mode/references/kimi-tools.md). The Muse plugin loads its [Muse wording](../plugins/pstack/hooks/session-start-muse.md) of the same instruction. MiniMax Code runs the Claude Code hook, which finds `MINIMAX_PLUGIN_ROOT` and loads the [MiniMax Code wording](../plugins/pstack/hooks/session-start-minimax.md) instead. The [POSIX hook](../plugins/pstack/hooks/session-start.sh) runs on Claude Code, POSIX Codex, and POSIX GitHub Copilot, where it prints the instruction as JSON `additionalContext` with a Copilot addendum, and on Muse, where it prints plain text. On Windows, Codex runs a [PowerShell adapter](../plugins/pstack/hooks/session-start.ps1) through its `commandWindows` override, GitHub Copilot runs it through its `powershell` override, and Muse runs the same adapter as a second SessionStart hook, so none of them requires Bash. The adapter runs with `-ExecutionPolicy Bypass`, which a machine or user execution policy set by Group Policy overrides; on such machines the hook fails and no instruction loads. Codex requires the user to trust plugin hooks through `/hooks`. On OMP, the marketplace plugin adds its routing instruction before each main-agent turn; the global `session hook: off` setting disables it. On Pi, the [extension](../plugins/pstack/pi/prompt.ts) adds the same instruction to the system prompt at every agent start, so it survives compaction. The [OpenCode plugin](../plugins/pstack/opencode/index.js) adds its [routing instruction](../plugins/pstack/hooks/session-start-opencode.md) at each model step in root sessions, including after compaction. The instruction invokes `poteto-mode` when a task meets any of these conditions:

- It touches more than one file or changes a signature other files call.
- It involves a design or architecture choice.
- It concerns a bug with an unknown cause or a performance issue.

Smaller tasks proceed directly. The full skill loads when invoked, and explicit user instructions take precedence.

To disable routing on runtimes that support the session hook setting, run `setup-pstack` and turn it off, or write `session hook: off` in the runtime's sheet at the path in [setup-pstack's runtime table](../plugins/pstack/skills/setup-pstack/references/runtimes.md). In Claude Code, use `/pstack:setup-pstack`. On Claude Code and Pi, a project's committed `.claude/pstack-models.md` replaces the user's sheet in that project, so `session hook: off` there turns routing off for that project alone. A Claude Code cloud session starts with an empty home, so the user's sheet does not reach it. Set the environment variable `PSTACK_SESSION_HOOK=off` in the cloud environment instead. The session hook checks that variable before the sheet on Claude Code, and on Codex, GitHub Copilot, Muse, and Antigravity when the runtime passes the variable to its hooks. MiniMax Code passes its hooks a fixed set of variables, so use the sheet there. The OMP, OpenCode, and Pi plugins read only the sheet. Without the setting, routing stays on. On OMP this setting applies across profiles. On Kimi, disable the plugin to stop its routing instruction. Grok's routing hint is not controlled by the session hook setting.

Skills-only installs and other runtimes do not include these integrations. Request `poteto-mode` explicitly, or add a standing instruction to the runtime's instruction file.

### Shared skills installation

Use this path for Prime Agent, Gemini CLI, DeepSeek Harness, or a skills-only Codex installation. Run `npx open-pstack --only skills`, which links each skill into `~/.agents/skills/` from the copy [open-pstack](#install-with-open-pstack) stages. Or run the script under [Other harnesses](../README.md#other-harnesses) in the README, which clones the repository and links its skills from the clone.

Keep all skill directories, including the principle references. Leave the clone or the staged copy in place while the links are installed.

### Manage linked skills

If a destination already exists, inspect it before replacing it. The installation skips existing files, directories, and links.

To update links made by `open-pstack`, upgrade it and run `open-pstack --only skills` again. To update links into a clone, run `git pull` in the clone, then run the install loop again. A pull updates skills that are already linked but does not link new skill directories. To uninstall a linked skill, remove its link at `~/.agents/skills/<name>`. This removes it from every runtime using that directory.

### Install with open-pstack

`open-pstack` is published to npm and to the `michael-denyer/tap` Homebrew tap. It runs the README recipe of each harness you pick; see [Install](../README.md#install) for its options. It has no dependencies.

Harnesses that install from a local path get the plugin copy that ships with `open-pstack`, staged at `~/.local/share/open-pstack/pstack`, or at `open-pstack/pstack` under `XDG_DATA_HOME` when that is set. Antigravity stages a copy without `agents/` at `pstack-agy` beside `pstack`. The npm cache and Homebrew's versioned directories change on every upgrade, so a fixed path keeps the shared skills links and harness registrations valid. Each run copies the plugin beside the staged copy and then swaps it in, so a rerun ends in the same state and a failed copy leaves the previous one in place. A run skips skills that already have a link, and a MiniMax Code or Vibe plugin directory that already exists.

The staged copy matches the installer's version, so upgrade the installer before rerunning it. Rerunning `claude plugin install` reports pstack as already installed and leaves its version unchanged. Update plugins that a harness installed through that harness's own update command.

To uninstall, remove pstack from each harness with its own command. Remove the links in `~/.agents/skills` that point into the staged copy, then delete `~/.local/share/open-pstack`. Finally run `npm uninstall -g open-pstack` or `brew uninstall open-pstack`.

### Install with the skills CLI

To install without keeping a local clone:

```shell
npx skills add https://github.com/michael-denyer/pstack-claude/tree/main/plugins/pstack/skills --skill "*" --agent "*" --yes
```

The [CI installation check](../.github/workflows/ci.yml) uses the skills CLI to copy the checkout's skill tree and compare the installed files with their sources.

### Codex

The [native plugin manifest](../plugins/pstack/.codex-plugin/plugin.json) points to the shared skills directory and the Codex [SessionStart hook](../plugins/pstack/hooks/codex-hooks.json). The [marketplace catalog](../.agents/plugins/marketplace.json) lists `pstack` in the `pstack-claude` marketplace. Review and trust the hook, listed as `Loading pstack routing`, through `/hooks`; Codex asks again when its definition changes.

The [README installation](../README.md#codex) registers that catalog with `codex plugin marketplace add`, then installs the plugin with `codex plugin add`. These commands match the help output from `codex-cli 0.154.0-alpha.6.2`. A fresh native installation was not tested for this documentation change.

OpenAI documents [marketplace registration and the plugin format](https://developers.openai.com/plugins/build/plugins#add-a-marketplace-from-the-cli). If your CLI lacks `plugin add`, use the plugin browser after registering the marketplace, or use the [skills-only installation](#shared-skills-installation).

Invoke a skill the two ways [Codex's skills documentation](https://developers.openai.com/codex/skills) gives. Type `$` and the skill's name, such as `$poteto-mode` or `$babysit`, and choose its entry, or pick it from `/skills`. In a plugin install the entry reads `poteto-mode (pstack)` and inserts `$pstack:poteto-mode`. A skills-only install has no `pstack:` prefix.

Skills such as `arena`, `interrogate`, and `architect` use parallel agents. The [mapping](../plugins/pstack/skills/poteto-mode/references/codex-tools.md) names the Codex setting that controls subagents, describes a sequential fallback, and translates Claude tool names, model defaults, and verification instructions.

### Pi

The repository root is a [Pi package](https://pi.dev/packages): its [`package.json`](../package.json) lists the shared skills directory and the [pstack Pi extension](../plugins/pstack/pi/index.ts). Install it with `pi install git:github.com/michael-denyer/pstack-claude`, or `pi install <clone path>` for a local checkout.

The extension supplies what Pi lacks natively, under the Claude Code names the skills use:

- `agent` dispatches a child `pi --mode rpc` process with the skill's `subagent_type`, model, and effort, in the foreground or background, optionally in its own git worktree. A background agent's completion joins the running turn after its current tool calls, or starts a turn when the session is idle.
- `send_message`, `list_agents`, and `stop_agent` message, list, and stop those agents. A message to a running agent is an RPC `steer` on the child's stdin, which the agent reads after its current tool calls before it carries on in the same run. A finished agent resumes with the message. An agent's status follows its process. `list_agents`, a foreground agent's result, and each completion notice name the child's transcript, `<timestamp>_<session id>.jsonl` under `<agent dir>/pstack/<parent session id>/agents/`, so a user can follow a running agent with `tail -f` or render a finished one with `pi --export`. A running agent's `list_agents` entry also carries `activity`, its current or last tool call and its latest message, read from the child's RPC events and kept in memory, so the model sees it only in a `list_agents` result. The top-level session shows the count and the most recently active agent in a `pstack-agents` footer line, and the user can run `/pstack-agents` for a per-agent view that is not sent to the model.
- `ask_user_question` and `schedule_wakeup` match `AskUserQuestion` and `ScheduleWakeup`, and `/loop` matches the `loop` skill. In a child agent, asking a question and scheduling a wakeup both return an error. Pi refuses to start when two extensions register the same tool name, so if you use another extension that provides `ask_user_question`, add a `pi ask tool: off` line to the override sheet and the pstack extension leaves that tool to it.
- If you delegate through another subagent extension, such as `pi-subagents`, add a `pi agent tools: off` line to the override sheet. The pstack extension then registers none of `agent`, `send_message`, `list_agents`, `stop_agent`, and `/pstack-agents`, so the model sees one set of delegation tools. Everything else stays, including `ask_user_question`, `schedule_wakeup`, `/loop`, and the exit hook.
- A `pi agent host:` line in the override sheet runs agents where you can watch them. See [Agent hosts](#agent-hosts).
- At every agent start it adds the routing instruction, the override sheet `~/.pi/agent/pstack-models.md`, and a pointer to the Pi mapping to the system prompt.

Family names such as `opus` resolve through the `pi` block of [`models.json`](../plugins/pstack/models.json) to model IDs for the provider the Pi session runs on. A ChatGPT sign-in (`openai`, or the legacy `openai-codex`) gets OpenAI models, and Anthropic or any other provider gets Claude models. Pi warns that Anthropic bills Claude used through Pi per token, as extra usage, even on a Claude subscription, and every subagent pstack starts adds to that bill. Run pstack in Claude Code to stay within a Claude plan's limits. A `pi models:` line in the sheet remaps any family name. The [Pi mapping](../plugins/pstack/skills/poteto-mode/references/pi-tools.md) lists every translation, and the [equivalence table](pi-equivalence.md) records what was verified and how.

#### Agent hosts

The extension picks an agent's host when the agent starts and records it, and every later run of the agent uses that host. The exceptions are an hc agent messaged outside herdr-core and an orca agent messaged outside Orca, which run that turn as an RPC child. A `pi agent host: t3` line wins for an agent inside T3 Code, then a `pi agent host: hc` line inside herdr-core, then a `pi agent host: orca` line in an Orca terminal, and otherwise the agent is an RPC child. The sheet can carry all three lines. Each line affects only agents started after it is added.

**RPC.** The default: a hidden `pi --mode rpc` process, as described above. A record written before hosts were recorded reads as RPC.

**hc.** If you run Pi inside [herdr-core](https://github.com/herdrdev/herdr-core), a `pi agent host: hc` line runs each new agent as an interactive `pi` in its own `hc` terminal, named by its agent id, instead of a hidden `pi --mode rpc` process. You can watch an agent and type into it while it works. Its model, effort, read-only flag, worktree, and depth limit are unchanged. `send_message` types into its terminal with `hc send`, its reply is read from its transcript, and its terminal is removed when the run ends. It gets the parent's environment from a private file that the terminal reads and deletes before pi starts, so no value is on a command line, and herdr-core's own terminal variables (`HC_*`, `TERM`, `COLORTERM`, `TERM_PROGRAM`) stay as herdr-core sets them. It starts with `--approve` or `--no-approve` after the parent session's project trust, so it never waits at the trust dialog. `stop_agent` sends SIGTERM to the terminal's pi, which stops its own agents, and SIGKILL after the same grace period as an RPC child. A resumed session ends an agent whose launching pi is gone, found by the pid recorded for its terminal, as it does an RPC child. When that pi died before `hc get` reported the pid, the resumed session asks `hc get` for the terminal named by the agent id, and waits at most 2 seconds for the answer. A run that stops at a dialog fails with the terminal's screen as its error. On Linux, a prompt or message over 128 KiB fails the run, because `hc send` takes the text as one argument. The `agent` tool refuses a prompt that is empty once trimmed, and `send_message` refuses such a message to a finished agent, because pi's editor can drop it and the run would then never end. Such an agent shows no `activity` in `list_agents`. Outside herdr-core, where `HC_TERMINAL_ID` is unset, the line has no effect, and a message to an hc agent runs that turn as an RPC child on the same Pi session, because the agent's session is an ordinary Pi session file.

**t3.** If you run Pi inside [T3 Code](https://github.com/pingdotgg/t3code), a `pi agent host: t3` line runs each new agent as a T3 Code child thread of the session's thread, started with T3 Code's `delegate_task`. The thread is titled with the agent's description and runs on the agent's model in the session thread's folder. An agent with `isolation: "worktree"` passes the same isolation to `delegate_task`, so its thread runs in a new checkout that T3 Code makes from the session thread's commit, with uncommitted changes left out, as in a worktree the extension makes. The extension makes no worktree of its own for it, and when T3 Code cannot make the checkout or start the thread, the agent fails with T3 Code's error. After each run it reads the thread with `t3_thread_read` and names the checkout's path and branch in the result and in `list_agents`, because T3 Code can rename the branch after the first turn. When that read fails, or the thread has no checkout, as with a T3 Code that drops `isolation`, the result says that isolation was asked for but T3 Code did not report a checkout, so the agent may have run in the session thread's folder. When `stop_agent` lands before the run ends, it waits at most 1 second for that read, so the stop does not wait out a second grace period. T3 Code's worktree cleanup settings decide when the checkout is removed. With T3 Code 0.1.14's default settings, which set no cleanup rule, T3 Code keeps the checkout, and deleting the only thread on it in the T3 Code app asks whether to delete the checkout too. A message to a finished one resumes in its thread, which keeps its checkout. The effort goes to T3 Code only when `orchestrator_capabilities` lists that level for the model; otherwise the thread runs at T3 Code's default level. A thread takes no launch flags, so the agent file's body opens the first message. T3 Code cannot remove a thread's tools, so for a `readonly: true` agent the first message says that it is read-only and must not create, change, or delete files. The agents that a T3 thread's own Pi starts count their depth from that Pi, so the depth limit does not apply to a T3 agent. `send_message` steers a running agent with `t3_thread_send` or resumes a finished one in its thread, and the reply is the task's result. `stop_agent` cancels the task with `task_cancel`. T3 Code can queue a steer, or start a new turn with it, instead of steering: it queues a message that starts with a slash command, and it starts a turn when the running turn ends before the steer reaches it. The message is then sent once, the agent stays running until that turn ends, its reply is that turn's result, and `stop_agent` cancels the task that turn runs under. If the run's `t3_thread_wait` or `task_status` call fails while a steer is in flight, the agent runs on to the steer's turn when T3 Code answers the steer within the grace period an RPC child gets before SIGKILL. An answer after that finds the run failed: `send_message` reports that T3 Code put the message in the thread after pstack stopped following the agent's run, and a task the steer started is cancelled. When T3 Code refuses the cancel, for example after the user narrowed the session thread's runtime mode, the agent still reads as stopped, with the refusal as its text, and the thread can go on running. When T3 Code accepts the cancel but the thread has not settled after the grace period an RPC child gets before SIGKILL, the agent reads as stopped with that as its text. If a steer is in flight when `stop_agent` runs, the stop waits up to that grace period for T3 Code's answer, even after a refused cancel, and cancels a task the steer started. If T3 Code refuses that cancel too, the agent's text names that task. A task named in an answer after the grace period is cancelled when the answer arrives. A steer in flight when `stop_agent` runs, and a message sent while `stop_agent` is ending the agent, is not taken, because `stop_agent` is cancelling the task, so `send_message` reports that the message was not delivered, and T3 Code gets no message sent after the stop. A steer that T3 Code has not answered after ten grace periods gives up, so the run goes on. `send_message` then returns an error that says T3 Code may have put the message in the thread, or may still put it there, and it does not send the message again. pstack does not follow a turn that such a late answer starts, and `stop_agent` does not cancel it. A question the agent asks waits for an answer in T3 Code. T3 Code marks the first message as sent by another agent, so say in the prompt that the user started the task. Only a Pi session inside T3 Code can message a T3 agent. A resumed session cancels the task of an agent whose launching Pi is gone, and the agent stays unavailable until T3 Code confirms the cancel or reports that the task has ended. The extension records a request id before it calls `delegate_task`, so when that Pi exited before T3 Code answered, the resumed session calls `delegate_task` again with the same id, which T3 Code answers with the task it started, and cancels that task. If the first call never reached T3 Code, the repeat starts a task, which is cancelled before its model starts and leaves an interrupted thread. The extension reads `T3_MCP_URL` and `T3_MCP_BEARER_TOKEN`, which T3 Code sets for its Pi, and sends the token only as the `Authorization` header. Such an agent shows no `activity` and no transcript in `list_agents`, because its transcript is the T3 Code thread.

**orca.** If you run Pi in an [Orca](https://github.com/stablyai/orca) terminal, a `pi agent host: orca` line runs each new agent as an interactive `pi` in its own tab of the session's Orca workspace, or of the agent's own workspace with `isolation: "worktree"`, titled with the agent's description and its id, as in `review the diff (a1b2c3d4e5f6a7b8)`, instead of a hidden `pi --mode rpc` process. You can watch an agent and type into it while it works. It starts with the same flags as an RPC child, so its model, effort, agent file, read-only flag, and depth limit are unchanged, and with `--approve` or `--no-approve` after the parent session's project trust. The extension opens the tab with `terminal create` through the CLI that `ORCA_CLI_COMMAND` names. Orca's macOS app leaves that variable unset, so on macOS the extension runs the `orca` on `PATH`, as Orca's own CLI resolution does. The tab loads the parent's environment, except Orca's own `ORCA_*` variables, and the prompt from private files that it deletes before pi starts. A prompt that starts with `@` or `/`, which pi would read as a file or a command, reaches the child with one leading space, and on Linux a prompt over 128 KiB fails the run. The `agent` tool refuses a prompt that is empty once trimmed, and `send_message` refuses such a message to a finished agent, because pi starts no run on an empty prompt. `send_message` types into the tab with `terminal send`, where pi's editor trims it and turns tabs into spaces. It refuses a message that the editor would run as a command, one that starts with `!` or `/`, or drop, one that is empty once trimmed. It also refuses one too long for a command-line argument, 128 KiB on Linux. A message sent before the tab's pi has taken its prompt is typed once it has, since pi keeps text typed earlier in its editor without sending it. The run ends when the transcript ends on a reply after every message sent to it and the agents the child started have ended. The tab then closes, and a later message resumes the agent in a new tab. A run you stop with Escape ends as stopped, and its notice starts a turn in the parent. A run that stops at a dialog waits until you answer it in Orca. A pi that fails to start fails the run with its stderr. `stop_agent` sends SIGTERM to the process group of the tab's pi, and SIGKILL after the same grace period as an RPC child. Each Orca CLI call gives up after 10 seconds, and `worktree create` after 60, so `stop_agent` returns even when Orca stops answering. A resumed session ends an agent whose launching pi is gone, found by the pid recorded for its tab. When that pi died before Orca reported the pid, the agent reads as stopped and nothing is signalled. Such an agent shows no `activity` in `list_agents`. When the sheet also has `pi agent host: hc` and the session is inside herdr-core, hc wins. An Orca terminal is one with `ORCA_TERMINAL_HANDLE` or `ORCA_STRUCTURED_SESSION`, and with `ORCA_CLI_COMMAND` except on macOS. Orca sets `ORCA_STRUCTURED_SESSION` without the handle for the Pi in its chat panel. The tab opens in the workspace that `ORCA_WORKTREE_ID` or `ORCA_WORKSPACE_ID` names. Without either, as in a structured worker that Orca starts with `orchestration worker-start` or the Pi in Orca's chat panel, it opens in the workspace at the git top level of the parent session's working directory, or at that directory itself when git gives no top level, as outside a git repository. The extension first asks Orca with `worktree show` whether that directory is one Orca registered. When Orca does not confirm it, for example because it is not registered, Orca does not answer within 10 seconds, or its CLI is missing, the agent runs as an RPC child. An agent with `isolation: "worktree"` gets a workspace that Orca makes, with `worktree create`, as a child of that workspace. It starts from the commit at the parent's `HEAD`, with uncommitted changes left out, and the CLI runs in the parent's working directory with no `--repo`, so Orca takes the repository from the workspace that directory is in. The tab opens in the new workspace, and the result and `list_agents` name the workspace's path and branch. A later run reuses the workspace. The extension never removes it, so Orca keeps it, with the empty terminal that Orca opens in a new workspace, until you remove it. Before `worktree create`, the extension asks Orca with `worktree show` for a workspace named `agent-<id>`, the name it gives the agent's workspace, takes the one Orca reports, and runs `worktree create` when Orca reports none. So when `worktree create` gives up, or the launching pi exits while it runs, and Orca still makes the workspace, the agent's next run opens its tab there and makes no second one, unless Orca is still making the first when that run starts. When Orca cannot make the workspace, or the directory is not a git repository, the agent fails with that error and no local worktree or RPC child replaces it. A `stop_agent` or a session end during `worktree create` waits for Orca's answer and opens no tab, and one during the `worktree show` before it makes no workspace. Windows is not supported. Outside an Orca terminal the line has no effect, and a message to an orca agent runs that turn as an RPC child on the same Pi session, in the agent's workspace when it has one. A worktree agent whose workspace Orca never made takes a message only inside Orca.

### GitHub Copilot

The Copilot CLI reads the Claude Code [marketplace](../.claude-plugin/marketplace.json). For the plugin it looks for `.github/plugin/plugin.json` before `.claude-plugin/plugin.json`, so pstack ships a [Copilot manifest](../plugins/pstack/.github/plugin/plugin.json) whose `hooks` field names [`hooks/copilot-hooks.json`](../plugins/pstack/hooks/copilot-hooks.json). Copilot then skips the Claude Code `hooks/hooks.json`, so each hook runs once, and Claude Code keeps reading its own manifest. The GitHub Copilot app loads plugins installed into `~/.copilot`; a manual app check of routing, first-run setup, agent dispatch, `session hook: off`, and the app-only tools passed on 2026-09-25. To try a local checkout, pass its absolute path to `copilot plugin marketplace add`. Skills load by bare name through the `skill` tool, and a user types `/pstack:<skill>` in the CLI prompt; the agents keep their prefix, `pstack:poteto-agent` and `pstack:comment-sicko`.

Copilot's hook file runs the [SessionStart hook](../plugins/pstack/hooks/session-start.sh) with the `copilot` argument. It prints JSON `additionalContext`: the routing instruction plus a [Copilot addendum](../plugins/pstack/hooks/session-start-copilot.md). It reads the model sheet, which sits outside Copilot's path sandbox, and checks it with the [same POSIX `awk` validator](../plugins/pstack/skills/setup-pstack/scripts/sheet.awk) that `setup-pstack` runs through `check-sheet.sh` after it writes the sheet. A valid sheet adds one line per known role, rebuilt from the checked values, so no other sheet text reaches the context. An invalid sheet adds `sheet invalid:` with each problem, and a missing sheet adds a note; both tell the session to run `setup-pstack` first. A second hook, [`pre-tool-use.sh`](../plugins/pstack/hooks/pre-tool-use.sh) with the matcher `view|task|bash`, does three things on Copilot. It approves reads inside the plugin directory so playbooks and references load without a path-access prompt. It approves registered scripts with their declared argument contracts and matching interpreters, using a strict command form with no shell metacharacters. It checks path operands separately from prose fields; unknown scripts and argument forms take the normal permission flow. Setup, SessionStart, and PreToolUse share one sheet decoder, including UTF-16LE support. While the sheet is valid, it denies a `pstack:*` `task` call whose `model` is not one of the saved choices, with the saved IDs in the reason. It stays silent on everything else and always exits 0, because Copilot denies a tool call when the hook fails; an `awk` error still reaches stderr. On Windows, Copilot runs each hook's `powershell` string in place of its `command`. SessionStart then runs the PowerShell adapter, which checks the sheet with the rules and problem wording of `sheet.awk`. PreToolUse exits 0 with no decision, so on Windows a read inside the plugin asks for path access, registered scripts take the normal permission flow, and the `task` model check does not run. Copilot runs plugin hooks on every session start, so the Claude matcher does not apply. The hook runs lazily, after the first message is submitted and before the first model turn, including when that message is a slash command such as `/pstack:arena`. A resumed session runs it again with source `resume`, and the model still sees one routing block. On CLI 1.0.87 through 1.0.92, the context of several plugins' session-start hooks merges ([github/copilot-cli#3589](https://github.com/github/copilot-cli/issues/3589) reported that only the last one survived). If a version drops the merge, use the standing instruction from `setup-pstack`. On 1.0.92, when the CLI's cached experiment assignment turns on computer use, `-p` sessions load no plugin skills while interactive sessions still do; the smoke test clears that cache before each `-p` probe.

pstack ships no default Copilot models, because the models an account reaches depend on its plan and policy. The first skill that dispatches on role models runs `setup-pstack`. It asks one `ask_user` question per tier and panel slot, each a short list drawn from the `task` tool's models and grouped by vendor, and recommends no model. It then writes `${COPILOT_HOME:-~/.copilot}/pstack-models.md` and runs `check-sheet.sh`, and later sessions receive its choices from the hook. Choose panel models from distinct vendors. A role value's `@<level>` suffix and the sheet's `default effort` line map to the `task` tool's `reasoning_effort`.

Copilot lists only part of a large plugin's skills in its prompt, so some pstack skills do not appear there; each one still loads by name. If another hook or a skills-only install displaces the routing instruction, `setup-pstack` offers a standing instruction for `~/.copilot/copilot-instructions.md`.

[`tests/copilot-smoke.sh`](../tests/copilot-smoke.sh) installs the checkout into a throwaway `COPILOT_HOME` and checks installation, routing, `session hook: off`, agent dispatch with an explicit model, first-run setup, that setup writes no sheet without the user's answers and exactly the supplied IDs with them, and that saved choices and plugin files reach a session without `--allow-all-paths` or any path-access request, from each session's `events.jsonl` and the written sheet. It runs the setup checks once per model in `SMOKE_SETUP_MODELS`. It also checks the `PreToolUse` deny, a vendored script and `check-sheet.sh` run with no permission request, that an injected sheet line stays out of the context, that an invalid sheet yields `sheet invalid`, that each hook fires once, the merge with a second plugin's session-start context, a `-p` resume, and, on a pseudo-terminal through [`tests/copilot-tui.py`](../tests/copilot-tui.py), a slash-command first message and an interactive resume. It needs a signed-in `copilot` CLI, spends about twenty premium requests, and skips when `copilot` is missing. CI does not run it.

### Muse

The Muse build is a native Muse plugin bundle rooted at `plugins/pstack/`. Its [manifest](../plugins/pstack/.muse-plugin/plugin.json) lists every shared skill as a skill capability and two inline `SessionStart` hooks, one running the shell hook script and one running the PowerShell hook script, each with the `muse` argument. The generator owns the manifest's skill list and hooks, so the list always matches the tree and the hooks always run the argvs in `MUSE_HOOKS` in `tools/runtimes.mjs`. Muse rejects a command whose id duplicates a skill id, so the build ships no command templates: Muse lists each user-invocable skill as `/<name>` itself, and plugin skills load with `read_skill` as `plugin:pstack:<name>`.

Install from a clone as the [README](../README.md) shows, then approve the plugin. Muse runs third-party hooks and agent definitions only after `muse plugins approve pstack`; until then the skills work on request and nothing routes automatically. Once approved, the hook prints the [Muse routing instruction](../plugins/pstack/hooks/session-start-muse.md) as plain additional context, plus the saved role lines from `${XDG_CONFIG_HOME:-~/.config}/muse/pstack-models.md` when the sheet has any. Only known role lines whose entries are model IDs or aliases reach the context, rebuilt from their checked values. `session hook: off` in the sheet disables the injection, as on the other runtimes.

Muse caps its skill catalog at 32 KB, so with pstack's 68 skills installed it compacts descriptions to fit; no skill id is dropped, and every skill still loads by name. The plugin's four `agents/` files register as Muse agent definitions under scoped ids such as `pstack/poteto-agent`, so poteto-mode's dispatches resolve as written, through the Muse mapping. A role's effort suffix passes as a Workflow child's `effort`, the Muse form of the dispatch effort field every runtime now uses. The Muse block of `models.json` gives a Muse model per tier; `subagent_spawn` takes a definition rather than a model, so per-role models apply where the dispatch takes one (a Workflow child's `model`), and the mapping says so. The `typescript-best-practices` skill's `paths` frontmatter is metadata on Muse, so `muse skills validate` reports it as an unsupported-field warning while the skill stays valid.

Update an installed copy after a `git pull` with `muse plugins update pstack`, and re-approve when Muse asks, since approval is pinned to the hook and agent definitions it first saw. Remove it with `muse plugins remove pstack`.

## Configuration and dependencies

Invoke [setup-pstack](../plugins/pstack/skills/setup-pstack/SKILL.md) to choose models for each role. It detects available models, confirms the choices, and writes an override sheet. Its [runtime table](../plugins/pstack/skills/setup-pstack/references/runtimes.md) names the sheet path and loading mechanism for each runtime. Defaults live in [models.json](../plugins/pstack/models.json).

For design comparisons and reviews, choose distinct models available to your runtime. The default panel uses different Claude models.

Install dependencies for the workflows you use:

| Dependency | When you need it |
| --- | --- |
| GitHub CLI, `gh` | PR monitoring and shipping. The bundled `watch-pr` requires GitHub CLI 2.48 or later to read all pages of check suites. `watch-pr` and `ship-pr` read pull requests through GitHub GraphQL, which a Claude Code cloud session refuses. There `watch-pr` stops with exit 7 on its first read, and an agent can read the PR over REST with `gh api repos/<owner>/<repo>/pulls/<number>`. Authenticate with `gh auth login`. The playbooks use Origin's CLI, `origin`, instead when it can resolve the repository. |
| Bun | The bundled `watch-pr` scripts. Their bootstrap installs script dependencies on first run, into the user cache (`$XDG_CACHE_HOME` when it is an absolute path, else the platform's cache directory) instead of the plugin. |
| `plugin-dev` | Claude Code skill-authoring guidance used by `automate-me`, `reflect`, and `poteto-mode`. |

Install the Claude Code skill-authoring companion with:

```text
/plugin marketplace add anthropics/claude-plugins-official
/plugin install plugin-dev@claude-plugins-official
```

Those authoring workflows need `plugin-dev` for their guidance; other workflows do not. Codex and GitHub Copilot use the equivalents named in their mappings: [Codex](../plugins/pstack/skills/poteto-mode/references/codex-tools.md#driver-and-bundled-skills-pstack-references) and [Copilot](../plugins/pstack/skills/poteto-mode/references/copilot-tools.md#driver-and-bundled-skills-pstack-references).

Playbooks use the runtime's task-tracking tools or an uncommitted `todo.md` checklist. For Claude Code, the repository documents `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`; see [platform adaptation](../plugins/pstack/skills/poteto-mode/SKILL.md#platform-adaptation).

Use [create-verification-skill](../plugins/pstack/skills/create-verification-skill/SKILL.md) to record how the agent should run and check your project, following the [driver policy](../plugins/pstack/skills/poteto-mode/SKILL.md#non-negotiables).

## Maintenance

### Repository layout

```text
.claude-plugin/marketplace.json    Claude Code marketplace
.agents/plugins/marketplace.json  Codex marketplace
package.json                      Pi package manifest
plugins/pstack/
  .claude-plugin/plugin.json      Claude Code plugin manifest
  .codex-plugin/plugin.json       Codex plugin manifest
  .github/plugin/plugin.json      GitHub Copilot plugin manifest
  .muse-plugin/plugin.json        Muse native plugin manifest (skill list generated)
  pi/                            Pi extension (subagent, question, and wake-up tools)
  opencode/                      OpenCode 2 server plugin
  skills/                        Shared skills, references, and scripts
  agents/                        Claude Code subagent definitions (Muse agent definitions too)
  hooks/                         Startup routing for Claude Code, Codex, Copilot, Muse, MiniMax Code, Antigravity, and OpenCode; Copilot tool checks
tools/                           Generation, validation, and upstream sync
tests/                           Repository checks
```

Skills-only installs use `plugins/pstack/skills/`. Agent references and license files are included under `poteto-mode/references/`.

### Generated files and checks

The [generator](../tools/generate.mjs) updates versions, model defaults, Copilot and Muse preambles and role lists, the Muse manifest's skill list, Codex invocation metadata for the principle leaves, and portable reference files, and validates the Pi package manifest. It also fails when the [slash-command table](#slash-commands) and the public skills disagree. Keep a row for every public skill, with `poteto-mode` first.

[Documentation fact tests](../tests/readme-facts.test.mjs) check the skill counts and upstream pin. The table parser requires the header `| command | use it when |`.

Run the generator and repository tests with Bun:

```shell
bun install --frozen-lockfile
bun tools/generate.mjs
bun test tests/
```

The install step reads the root `bun.lock` and fetches `typebox`, which the Pi extension and its tests import.

CI also checks shell scripts, workflows, Markdown, relative links, and the bundled Bun tools. See [local checks](../CONTRIBUTING.md#things-that-will-fail-ci) for commands and [release instructions](../CONTRIBUTING.md#releasing) for versioning and the live Claude Code command check.

### Port scope and attribution

The skill tree is synced against upstream `ca782ed` (v0.15.48). The thermos skills and agents are synced against `118e73b` (thermos 1.0.0).

This repository ports Lauren Tan's pstack from Cursor to Claude Code and shares the skills with other runtimes. It includes six cursor-team-kit skills, the three thermos skills with their two review subagents, and an independently authored `babysit` skill. The port supplies Claude Code plugin registration and routing, Codex manifests, the Codex tool mapping, the Pi package, extension, and tool mapping, the GitHub Copilot hooks and tool mapping, and the Muse native plugin, routing hook, and tool mapping.

Cursor-specific automations, sticky-mode metadata, the Grok Bot UI workflow, and the Cursor UI tutorial are excluded. [tools/upstream.json](../tools/upstream.json) records the revisions and exclusions, [tools/substitutions.json](../tools/substitutions.json) holds the Cursor-to-Claude rewrite rules, and [CHANGES.md](../CHANGES.md) records each release. The bundled `thermo-nuclear-code-quality-review` provides a maintainability review when a workflow calls for one, `thermo-nuclear-review` a correctness and security audit, and `thermos` runs both as parallel subagents.

For skill changes, follow the [sync boundary](../CONTRIBUTING.md#the-sync-boundary). Runtime adaptations and workflow changes both land here, and a workflow change is declared as a fork.

See the [license summary](../README.md#license) for licenses and full-plugin attribution. [NOTICE-skills.md](../NOTICE-skills.md) is the notice for skills-only installations.
