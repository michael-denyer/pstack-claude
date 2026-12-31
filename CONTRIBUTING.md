# Contributing

Thanks for helping out. This repo is a **port**, not an original work: the `skills/` tree tracks [upstream pstack](https://github.com/cursor/plugins/tree/main/pstack) and gets synced forward periodically. That one fact shapes most of what follows.

[CONTEXT.md](CONTEXT.md) is the glossary for the terms below.

## The sync boundary

Upstream owns skill content. This port owns the Cursor-to-Claude-Code translation. It also carries named forks, each declared in [`tools/forks.json`](tools/forks.json) as a `port-feature` (Claude Code, Codex, Pi, GitHub Copilot, Muse, or MiniMax Code mechanics upstream cannot carry) or a `policy` (a workflow change the port chose to keep).

Both kinds of `SKILL.md` change land here. Upstream rarely merges pull requests from outside its own team, so this port does not ask you to land a change there first. Before changing a `SKILL.md`, work out which kind yours is:

- **Fixing the port.** A Cursor primitive that resolves wrong on Claude Code, a broken cross-reference, a stale model slug. Open a PR.
- **Changing what a skill does.** New steps, a different workflow, reworded guidance. Open a PR here too. The port keeps the change as a `policy` fork, and every later sync merges it three ways against upstream's new text. Keep the edit small and in one place, because a wide rewrite conflicts each time upstream touches the same lines, and someone has to settle the change again under time pressure.

Declare each file your change forks in `tools/forks.json` in the same PR, so the next sync knows it is deliberate and not drift. Set the entry's `upstream` field to `not-proposed`, or to the URL of an upstream PR or issue if you opened one.

Put new port behavior in a file of its own where you can, rather than in a file upstream owns. A port-only file never conflicts in a sync. `watch-pr/shipping.ts` and `watch-pr/landing.ts` are port-only, while the edits inside `watch-pr/policy.ts` and `watch-pr/github.ts` are forks that every sync touching those files has to settle again. The `watch-pr` forks already hold most of the port's forked lines, as `bun tools/sync.mjs pstack <pinned sha> --dry-run` prints.

Each substitution rule in [`tools/substitutions.json`](tools/substitutions.json) has a `rationale` field that gives its reason. If you add a rule, fill in its `rationale` in the same PR.

### Running a sync

```shell
bun tools/sync.mjs pstack <new-upstream-sha>
```

`tools/upstream.json` pins the current upstream SHA per component; `tools/substitutions.json` holds the mechanical Cursor-to-Claude rewrites and a denylist of Cursor-isms that need a rewritten sentence rather than a token swap. A rewrite matches a literal `pattern` or a `regex`, optionally only in files whose upstream-relative path matches `files`, and carries a literal `replacement` and a `rationale`; a denylist entry is a literal `token` or a `regex`. Rewrites run in order, each on the output of the ones before it, so a pattern goes above any shorter pattern it contains. The tool fails on a rule in the reverse order, on an unknown field, and on a rule without exactly one matcher. Match a shape, such as a backticked model slug, rather than one version of it, so an upstream model bump needs no new rule. When upstream rewords a sentence a rule matches, split the rule around the words that changed, so one set of rules reads both pins. `bun tools/sync.mjs --check-rules`, which CI runs, fails on each rule that matches no upstream file at the pinned SHAs. Delete such a rule. If upstream may bring its text back, add a denylist entry for that text instead, because the denylist fails the sync that reintroduces it. The tool fetches both upstream revisions with a fresh clone of the upstream remote on each run. To read an existing clone instead, set `PSTACK_UPSTREAM_CLONE` to its path. The tool clones it with `git clone --shared` into a scratch directory and writes nothing to it, so it must be a full clone, with no `--filter` and no `--depth`. A pinned or target commit missing from it, such as one that no upstream branch or tag reaches after a force-push, is fetched from the remote by its SHA. CI fetches upstream once with the job's token and sets this variable for every call, because GitHub answers anonymous clones with HTTP 429 when it rate-limits them. The tool derives each upstream file into its port form: the substitutions, then `deriveSkill` in `tools/generate.mjs`. It sets a skill's or plugin agent's `name` to its directory or file name, drops the Cursor-only `mode`, `icon`, `color`, `reminder`, and `is_background` keys, and drops `disable-model-invocation` (or swaps it for `user-invocable: false` on a `principle-*` leaf). Then it applies the generator's stamps, appending a `## Models` section where upstream has none. It writes files whose only local differences came from upstream (new files included), deletes files upstream removed that the port never edited in text or mode, and runs `git merge-file` on the rest: a file the port forked that upstream left alone (its text or only its mode) is counted as forked and left alone, non-overlapping edits are merged and written, and a real conflict is written with git's `<<<<<<< local`, `=======`, and `>>>>>>> upstream` markers and listed with its hunk count. A written file takes upstream's file mode, except that a merged or conflicted file keeps the port's mode when upstream left the mode alone. Mode here means what git records, executable or not. A write grants no permission that the file's own bits or your umask withhold. A new file is created through the umask. An existing file changes only when its mode has to, and then only in its execute bits, which are set where the file is readable or all cleared. An upstream change to the executable bit alone is written too. Symlinks, upstream's or the port's at an upstream path or at a directory above one, and files upstream deleted that the port had edited join the same conflicts list under their own reason. A deleted file the port had edited stays, and prints under the pinned summary as now port-only, so the changelog fragment can record that decision. The tool never follows or writes through a symlink on either side. An upstream link's target can sit outside the clone, and writing through a port link would change or create its target. A file that differs three ways cannot carry markers when upstream's or the port's copy is binary, so it fails the run with its path: replace it with upstream's version or add it to `exclude`, then rerun. A port path in the way of a file upstream writes also fails the run, before any write, with the port's path: a file where upstream has a directory, a directory where upstream has a file, or an entry spelled another way that the filesystem treats as the same name, as the default macOS filesystem does for case and Unicode normalisation. Rename or delete it, then rerun. Any denylist token in a written file, conflict markers included, fails the run with the file, line, and hint — add a substitution rule or rewrite the sentence, then rerun. A failed run writes nothing. The pin advances only on success, and a run with conflicts succeeds: the generator fails on any conflict-marker line under `plugins/pstack`, so resolve every hunk before you commit. Write the changelog fragment from the printed report, then run the generator and the tests as usual.

`--dry-run` reports without writing. The tool takes the component, the SHA, and `--dry-run`, or `--check-rules` alone, and any other argument exits 2 naming it, so a mistyped flag never runs a real sync. Passing the pinned SHA itself under `--dry-run` prints the ownership map. Every file under the forked count is one the port has forked, nothing is written or conflicted, and everything else syncs clean. Each forked file prints with its changed lines against the derived upstream text, largest first, above a total, and a fork that differs only in file mode prints `mode`. The `port-only` list names every file under the component's local path that no component carries upstream at its pin, excluded paths aside.

`tools/forks.json` declares every fork under its component, keyed by repo-relative path. Each entry has a `kind` (`port-feature` or `policy`), a one-sentence `why` naming the mechanism, the `since` release the fork first shipped in, and an `upstream` status: `not-proposed`, or the URL of the upstream PR or issue. The ownership map prints each fork's kind beside its count. A forked, merged, or conflicted path with no entry fails the run, dry runs included, and a real run then writes nothing. Add the entry in the PR that forks the file. An entry whose path is not forked or no longer exists fails a run at the pinned SHA, which is the CI check, and the run writes nothing. So does an upstream file the port deleted without adding it to `exclude`, since a sync to a new SHA would write it back. On a sync to a new SHA the same entry only warns, because upstream absorbed the fork in that run; delete the entry in the sync's PR.

When a clean merge matches the new upstream text and mode, the sync reports it as `updated`. Any existing fork declaration becomes stale in that same run, and removing the declaration does not block the update. A surviving port mode change still counts as a fork even when the text matches upstream.

## Before you open a PR

Install the root dependencies and the copy of Pi the tests load, then run the generator and the tests:

```shell
bun install --frozen-lockfile
bun install --frozen-lockfile --cwd plugins
bun tools/generate.mjs
bun test tests/
```

The root `package.json` declares `typebox` and the optional `@earendil-works/pi-coding-agent` as peer dependencies, because Pi provides both to an extension at runtime. The root `bun.lock` pins `typebox` for the generator, which checks hook files against it, and for the tests under `tests/pi/`, which load the extension outside Pi. Those tests load Pi's package as a Pi process does, signal handlers included, from the copy that `plugins/package.json` pins and `plugins/bun.lock` locks. It sits on the extension's module path but outside every plugin and outside the root package that `pi install` installs, so no user downloads it, and npm never resolves it on a user's install.

Read a format that has a spec, such as YAML, JSON, or Markdown, with a parser the runtime already ships rather than a new one, as `pi/agent-files.ts` reads agent frontmatter with Pi's `parseFrontmatter`. Pi resolves `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-tui`, and `typebox` for every extension it loads, and no other package. The session hooks are the exception, because they run under `sh` and PowerShell before any runtime is loaded.

The generator writes `VERSION` into the Claude manifests, the installer and Pi `package.json` files, and every manifest declared by a runtime, and stamps model defaults from `plugins/pstack/models.json`. It writes the runtime sentence in the Platform Adaptation section of `skills/poteto-mode/SKILL.md` from `RUNTIMES` in `tools/runtimes.mjs`, one mapping pointer per row in row order, so a new runtime gets its pointer by gaining a row. It also owns the lines under the first heading of some files: the driver-skill line on the playbooks in `DRIVER_PLAYBOOKS`, and the runtime preamble on each skill with a row in the Per-skill notes table of every `RUNTIMES` row that sets `skillPreambles: true` (or carries its own `preamble` descriptor), stamped in `RUNTIMES` row order. An exact generated line in an unassigned Markdown file under the skills tree fails the generator, so a skill gets a runtime's preamble by gaining a row in that runtime's Per-skill notes table. For Muse it also stamps the `.muse-plugin/plugin.json` skill list from the skills tree and its `SessionStart` hooks from `MUSE_HOOKS` in `tools/harnesses/muse.mjs`, and `muse plugins validate plugins/pstack` plus `tests/muse.test.mjs` check the bundle's manifest contents. No skill file carries a generated Pi preamble: `poteto-mode/SKILL.md` points at `pi-tools.md` once, and a skill's Pi note is a row in that file. For Copilot it also stamps the role list in `skills/setup-pstack/scripts/sheet.awk`, the roles-by-tier table in `setup-pstack/copilot.md`, and the role-model skill list in `hooks/session-start-copilot.md` from `models.json`. It validates each skill's `name` and `description`, and checks that the [slash-command table](docs/reference.md#slash-commands) has one row for each public skill.

It also copies the files in `PORTABLE_ASSETS` into the skills-only installation and removes stale generated files. It writes `agents/openai.yaml` into every `principle-*` leaf, which keeps the leaf out of Codex's implicit skill catalog, since Codex ignores `user-invocable`. `NOTICE-skills.md` supplies the notice included with those skills.

Each row of `RUNTIMES`, and `CLAUDE_CODE` beside them, also declares five obligations, and the generator fails when a row leaves one out or declares what the tree does not carry:

- `windowsHook` says how the session hook runs on Windows: `commandWindows`, `powershell`, `powershell-argv`, `polyglot`, `powershell-polyglot`, `module`, `none` with the reason, or `unknown` with the reason. The generator checks the declared form against the hook source the row names.
- `sheetReaders` lists each shipped file that reads `pstack-models.md` for the runtime, with either the test file whose `sheetCasesFor` loop runs it or the reason it is exempt. `tests/runtime-obligations.test.mjs` fails a shipped file that names the sheet and is no row's reader.
- `reflect` names the folder the runtime loads a project skill from, with the words of the mapping file that state it. A mapping file with no `reflect` row cannot state one, so its row declares the folder unknown.
- `sessionHookOff` says what the session hook does with `session hook: off` in the sheet: `keeps-roles` (drops only the mandate and keeps the sheet note and role lines), `silent`, `drops-mandate`, or `none` with the reason, and names the test file whose `sessionHookOffCases` call runs the hook, plus `windowsCases` where Windows runs it through a command of its own. A hook that injects the sheet's role lines must keep them with the hook off, so the cases fail `silent` and `drops-mandate` for a hook that takes anything from the sheet.
- `wakeUp` says, for each kind of session, whether it can wake itself after the turn ends: `able`, `unable`, or `unknown` with the reason. For mappings that maintain their own verdicts, each entry quotes the words that give the answer, and those words must sit on a line of the row's own mapping file that names `loop` or `ScheduleWakeup`; only `CLAUDE_CODE`, which has no mapping file, names the file it quotes. An `able` quote counts the session as able to wake itself, says the wake-up returns to the chat, or says the session schedules its own wake-up; an `unable` or `unknown` quote counts it as unable, so a runtime nothing establishes is held to the safe answer.

Codex stamps its Wake-up verdicts from `tools/harnesses/codex.mjs`. Its entries declare the conditions and evidence, and the mapping's loop row points to the table. The obligation checks that the table matches the adapter.

A runtime whose session hook is a command also needs an entry in `COMMAND_HOOKS` in `tests/session-hook-commands.mjs`, which says how the command starts and what text it should inject. If Windows runs a command of its own, it needs a starter in `RUNNERS` in `tests/session-hook-windows.test.mjs` too. The tests fail until both are there.

Declare a fact as unknown when nothing in the repository establishes it. Do not guess. `bun tools/generate.mjs --check` prints one `unknown:` line for each. `tests/session-hook-windows.test.mjs` and `tests/reflect-destinations.test.mjs` take their cases from the rows, so a new runtime gets them by gaining a row and, for the Windows ones, a starter. So does `tests/mapping-coverage.test.mjs`, which checks every row's mapping file for a row on each Claude term the skills name; a mapping with no row for a term declares why in that file, and the test prints each one as an `unmapped:` line. The test also reads each path below `.claude/` or `CLAUDE_CONFIG_DIR` that the skills' Markdown names. A new one fails until `TERMS` has it, so that each mapping needs a row, or `CLAUDE_ONLY` says why none does.

The generator rejects missing Markdown links, links outside the skills tree, and instructions to open unreachable files. It checks for stray model names, requires a matching `CHANGES.md` heading, and validates the Codex marketplace and Claude hook paths. It also enforces these rules:

- No `commands/` directory.
- No `disable-model-invocation` on a skill.
- Every `principle-*` leaf sets `user-invocable: false`.
- Plugin agents use their namespaced `pstack:<name>` names.

CI runs `bun tools/generate.mjs --check`, which writes nothing and fails naming each generated file that is stale, missing, or orphaned, so commit the generator's output. Run the same command locally to preview CI. It checks your working tree, not the commit, so a gitignored file such as `.DS_Store` in a generated directory fails only locally, and uncommitted regenerated output passes only locally. `.pre-commit-config.yaml` runs the same command before each commit once you run `prek install` (or `pre-commit install`) in your clone.

When adding a skill, include `name` and `description` in its frontmatter. Public skills also need a row in the slash-command table. The generator reports any skill missing a row or any row without a skill.

Change model defaults in `models.json`, never in a skill body. A role names a tier from `tiers` (`default`, `strongest`, or `panel`), so moving a tier is one edit, the `codex` block gives the Codex example for each tier, and the `pi` block maps each available family name to a Pi model ID once per Pi provider, with a `fallback` provider for sessions on any other. The generator checks the configuration's structure as it loads it (`parseModels` in `tools/models.mjs`) and fails naming the offending role, tier, or slug. `tests/models.test.mjs` proves each malformed shape is rejected and checks that skills name every role they use. A full `claude-*` ID or a backticked available name such as `` `fable` `` outside a generated region fails the generator with its file and line.

`bun test tests/` covers the generator, the sync tool, the link validator, and `tests/invariants.test.mjs`, which builds fixture trees that must trip each layout invariant. One check is behavioral and lives in `tests/skill-collision-repro.sh`: it needs the `claude` CLI and API access and makes one haiku call to prove a user-typed `/plugin:name` reaches a skill with no `commands/` present. CI cannot run it, so run it locally at least once before a release.

If you touched `plugins/pstack/pi/` or `pi-tools.md`, run the Pi checks against a signed-in `pi` 1.5.1 as well. `bun tools/typecheck-pi.mjs` typechecks the extension under strict against the installed Pi package's own types; it uses `PI_PACKAGE_DIR` when set and otherwise looks under the global npm root, then Homebrew's `pi-coding-agent` formula (`$(brew --prefix)/opt/pi-coding-agent/libexec/lib/node_modules`), then bun's global directory (`BUN_INSTALL_GLOBAL_DIR`, then `$BUN_INSTALL/install/global`, then `$XDG_CACHE_HOME/.bun/install/global`, then `~/.bun/install/global` and `~/.cache/.bun/install/global`), as `tests/pi/catalog.test.mjs` and `tests/pi/runtime.test.mjs` do through `tools/pi-package.mjs`. CI's `Pi extension types` job installs the pinned release in the global npm root. `PI_FLOOR` in `tools/pi-package.mjs` names that release, and `tests/pi-package.test.mjs` fails when CI's install line or one of the statements it lists names another. When the installed Pi is older than `PI_FLOOR`, `tests/pi/catalog.test.mjs` and `tests/pi/slash.test.mjs` skip the checks that read it and print a warning, unless `PSTACK_PI_REQUIRE_CATALOG=1` or `PSTACK_PI_REQUIRE_RUNTIME=1` is set. To run those checks, set `PI_PACKAGE_DIR` to a package of that release or a newer one. After `bun install` in `plugins/`, `PI_PACKAGE_DIR=plugins/node_modules/@earendil-works/pi-coding-agent` is one. `PSTACK_PI_LIVE=1 bun test tests/pi/live.test.mjs` drives the extension through real `pi` processes in about five minutes. It makes real model calls, on the shipped `openai` models by default. Set `PSTACK_PI_LIVE_PROVIDER=anthropic` to call the Claude models instead, or set `PSTACK_PI_LIVE_MODELS` to a `pi models:` line to replace individual models.

If you touched `plugins/pstack/hooks/`, `copilot-tools.md`, or `setup-pstack`, run `tests/copilot-smoke.sh` against a signed-in `copilot` CLI. It installs the checkout into a throwaway `HOME` and `COPILOT_HOME`, spends about twenty premium requests, and skips when `copilot` is missing. Set `SMOKE_GITHUB=<owner>/<repo>@<ref>` to repeat the plugin-file checks on a GitHub marketplace install of a pushed ref.

If you touched the Grok plugin manifest, routing skill, or mapping, run `python3 tests/grok-smoke.py` with Grok Build installed. It uses an isolated home and synthetic local provider to check the routing description and explicit skill content; it does not make real model calls.

If you touched `plugins/pstack/hooks/`, `minimax-tools.md`, or the plugin's manifests, run `tests/minimax-smoke.sh`. It installs `@minimax-ai/code` into a throwaway npm prefix, or uses the `mcode` that `MCODE` names, copies the checkout into a throwaway `MINIMAX_DATA_DIR` as a local plugin, and checks that MiniMax Code reads it through the Claude Code manifest with every skill and agent. It makes no model calls and needs no sign-in.

If you touched `plugins/pstack/opencode/`, `plugins/pstack/hooks/session-start-opencode.md`, or `opencode-tools.md`, run `node tests/opencode-smoke.mjs` with OpenCode 2 installed (set `OPENCODE` if the binary is not on `PATH`). It loads the checkout's plugin in an isolated home against a loopback stub model, checks skill and agent registration, the routing hook and `session hook: off`, the `subagent` tool schema, `opencode session list`/`export`, and `opencode models`, and makes no real model calls.

`tests/runtime-schemas.test.mjs` checks each mapping's Tool actions table against the tools its runtime's own CLI sends the model. `tools/runtime-schema-probe.mjs` records those tools. It runs the CLI headless in a throwaway home against a loopback stub model that answers every request with `DONE`, under each of a few configurations it calls variants, and prints every tool with its parameters and enum values. It makes no model calls and needs no sign-in. The snapshots live in `tools/runtime-schemas/`, one per runtime. In the right-hand cell of each Tool actions row, each backticked name, such as `todo_write`, `todo_write()`, `in-progress` or `"pending"`, must be a tool in the snapshot, or a parameter or enum value of the nearest tool named before it. A backticked `name: value` must name a parameter of that tool, and a value its enum allows. Paths, dotted names, and commands with arguments are not checked. When the check cannot place a token that is not meant as a tool or parameter, such as a shell command or an environment variable, declare it in `tools/runtime-schemas/declared.json` with the runtime, the tool before it (or `null`), and the reason. When the token would be a mistake in other wording, as `run_in_background` is beside `spawn_subagent` in `grok.md`, add a `phrase` the cell must contain, so the exception covers only the wording you checked. The test fails an exception that no longer matches a token. A runtime with no snapshot needs an `unknown` reason there, and `bun tools/runtime-schemas.mjs` prints one `unknown:` line for each. When a runtime updates, or a mapping row names a tool its snapshot lacks, probe the version the mapping describes and commit the snapshot's diff. The Codex CLI is `codex` on the `PATH` or the one the ChatGPT desktop app bundles at `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`:

```shell
node tools/runtime-schema-probe.mjs grok ~/.grok/bin/grok > /tmp/grok.json && mv /tmp/grok.json tools/runtime-schemas/grok.json
node tools/runtime-schema-probe.mjs codex "$(command -v codex)" > /tmp/codex.json && mv /tmp/codex.json tools/runtime-schemas/codex.json
node tools/runtime-schema-probe.mjs freehand "$(command -v freehand)" > /tmp/freehand.json && mv /tmp/freehand.json tools/runtime-schemas/freehand.json
node tools/runtime-schema-probe.mjs pigo "$(command -v pigo)" > /tmp/pigo.json && mv /tmp/pigo.json tools/runtime-schemas/pigo.json
node tools/runtime-schema-probe.mjs opencode "$(command -v opencode)" > /tmp/opencode.json && mv /tmp/opencode.json tools/runtime-schemas/opencode.json
```

A `variantClaims` entry names the Tool actions row and its exact right-hand cell. The checker verifies tool availability and arguments for the claimed variant. A `fallbackTool` names the alternative the row uses in the `absentIn` variants. New snapshots record schema differences between variants. Re-probe an older snapshot before adding a variant-specific argument claim for a tool shared across variants.

The Antigravity probe runs in a throwaway container, because the CLI installs itself into the home directory. Read the installer before you run it:

```shell
mkdir -p /tmp/agy-probe
curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/agy-probe/install.sh
cp tools/runtime-schema-probe.mjs /tmp/agy-probe/
COPYFILE_DISABLE=1 tar -C /tmp/agy-probe -cf - install.sh runtime-schema-probe.mjs |
  docker run --rm -i node:24-bookworm sh -c 'mkdir /w && cd /w && tar -xf - && bash install.sh >&2 && node runtime-schema-probe.mjs agy /root/.local/bin/agy' \
  > /tmp/agy-probe/agy.json && mv /tmp/agy-probe/agy.json tools/runtime-schemas/agy.json
```

If you touched `skills/poteto-mode/scripts/`:

```shell
cd plugins/pstack/skills/poteto-mode/scripts
bun install --frozen-lockfile
bun run typecheck
bun test watch-pr
bunx prettier@3.6.2 --check .
```

The scripts use Prettier 3.6.2 at upstream's settings in `.prettierrc.json`, CI runs the same check, and `.prettierignore` names each file the check skips and why.

`ship-pr` has one check CI cannot run. `watch-pr/live-merge-safety.mjs` creates a private repository on your `gh` account, drives `ship-pr inspect` and `cancel-pending` against a stale head, a moved base, and a retargeted base, confirms GitHub refuses a merge at a stale SHA, merges the current head, and deletes the repository. The delete needs the `gh` token's `delete_repo` scope; when it fails, the script prints the command to delete the repository by hand. Run it from the same directory before a release that changes `watch-pr/`:

```shell
bun watch-pr/live-merge-safety.mjs --live-disposable
```

`watch-pr/replay.port.test.ts` replays GitHub's recorded answers for real pull request heads through the CLI and checks the verdict for each. `watch-pr/replay/heads.json` lists the heads, each with its expected verdict and the reasoning, set by hand from the `evidence` in its fixture. To refresh the fixtures, or after adding a head, run the recorder from the same directory. It reads GitHub through `gh`, passes on reads only, and exits 1 when a head has moved on or its verdict is no longer the expected one:

```shell
bun watch-pr/replay/record.ts
```

`tests/worktree-audit-census.test.mjs` builds one worktree for each state a worktree can be in, such as an edit to a skip-worktree file or a stopped rebase, and checks the audit's `DIRTY` cell and bucket for each. When you learn of a state it lacks, add a case, with the reason it is held or the reason it is safe.

If you touched a workflow, audit it before pushing:

```shell
uvx zizmor@1.33.1 --persona pedantic --min-severity low --collect default -- .
```

`--collect default` matches what CI scans. Pointing zizmor at `.github/workflows/` alone skips `dependabot.yml`, so the local run comes back clean on findings CI will fail on.

## Things that will fail CI

- **A `plugins/pstack/commands/` directory.** Claude Code renders commands and user-invocable skills in the same slash menu, so a trampoline paired with its skill duplicates every `/pstack:<name>` row ([#22](https://github.com/michael-denyer/pstack-claude/issues/22)). Remove the directory; each skill already serves its own slash command.
- **`disable-model-invocation` in a skill's frontmatter.** On a skill it makes the Skill tool refuse the invocation outright, which breaks the SessionStart mandate. The `principle-*` leaves use `user-invocable: false` instead.
- **Stale generated output.** The `Generated files current` job runs `bun tools/generate.mjs --check`, which fails naming each generated file to write or orphan to remove. Editing `VERSION` without regenerating, hand-editing a manifest's `version` field, or bumping without a matching `CHANGES.md` heading all land here. Outside a release, editing `VERSION` or adding a release heading at all fails the job's `bun tools/release.mjs check` step, as does a fragment that the fold would refuse ([Releasing](#releasing)). The same run validates `hooks/hooks.json`, the Codex hooks file `.codex-plugin/plugin.json` names, and the Copilot hooks file `.github/plugin/plugin.json` names: every `${CLAUDE_PLUGIN_ROOT}` path a command names, or `${COPILOT_PLUGIN_ROOT}` path in the Copilot file, must exist in the plugin.
- **An unresolved sync conflict.** `bun tools/generate.mjs` fails on any line under `plugins/pstack` that starts with seven `<`, `|`, `=`, or `>` followed by a space or the line end, and names the file and line. A sync writes the `<`, `=`, and `>` markers for every text conflict. A `|` line comes from a merge run by hand under a `diff3` conflict style.
- **A missing or escaping local Markdown link.** `tools/validate-skills.mjs` resolves bare, `./`, `../`, and reference-style targets against their Markdown file. Every local target must exist inside `plugins/pstack/skills`.
- **Prose naming a plugin file the install does not carry.** The same tool resolves every backticked relative path against its Markdown file and against the plugin root. A token that lands on a real file or directory outside `plugins/pstack/skills` (`agents/comment-sicko.md`, `../../hooks/hooks.json`) fails. Tokens that resolve to nothing (placeholders, slash commands, `plugins/pstack/models.json` maintainer notes) pass. A Markdown link is caught by the link check; this covers the backticked form that is not a link.
- **A shell script that fails shellcheck.** Every `.sh` file outside `node_modules` is linted at warning severity.
- **An action pinned to a tag.** Use the full 40-character commit SHA with a version comment. A mutable tag can be force-pushed into our runners.
- **A workflow file that fails `actionlint`.** Invalid YAML, a malformed expression, an unknown runner label, or a `needs:` pointing at a job that does not exist. Run `actionlint` from the repository root.
- **A Markdown correctness error.** Reversed link syntax, an empty link target, a missing image alt, a fragment link to a heading that is not there, or an undefined or unused reference definition. The rule set is deliberately correctness-only and lives in `.markdownlint-cli2.jsonc`. Run `npx --yes markdownlint-cli2@0.18.1 '**/*.md'`.
- **A broken relative link in any Markdown file.** The link job resolves file and fragment targets offline and never touches a remote URL, so external link rot cannot fail your PR. Run `lychee --offline --include-fragments --exclude-path node_modules --exclude-path .git '**/*.md'`.
- **A plugin-scanner score below 75.** The `HOL Plugin Scanner` job runs HOL's `plugin-scanner`, the check the [awesome-ai-plugins](https://github.com/hashgraph-online/awesome-ai-plugins) catalog runs before it lists a plugin, and fails when the score drops below 75. A finding alone does not fail the job. A missing `plugins/pstack/LICENSE` and a long placeholder `api_key` in a test each cost points before [#427](https://github.com/michael-denyer/pstack-claude/pull/427).

No finding from the `SkillEvaluator (advisory)` job fails your PR. When you change `plugins/pstack/`, it runs [NVIDIA SkillEvaluator](https://github.com/NVIDIA/SkillEvaluator)'s static checks and security scan on the base and on your change, and reports the findings that only your change has. An old finding counts as new when you edit its line, add an identical line, or rename its file. It also reports where only your change's scan is incomplete, and dependency folders that the scan skips, such as `node_modules`. SkillEvaluator leaves a skill's `evals`, `results` and `versions` folders out of the security scan without a note, so read any file that you add there yourself. The job annotates the first 10 findings of medium severity or above and lists the first 50 in its summary. Many of its rules match ordinary text, such as `return prompt` in a script or a `git push --force` that a skill warns about, so judge each finding and do not reword upstream text to silence one. The full reports are in the run's `skill-evaluator-reports` artifact.

## Dependency updates

Dependabot keeps the pinned action SHAs current. The vendored scripts' one runtime dependency (`commander`) follows upstream's pin and moves with `tools/sync.mjs`; `osv-scanner` scans every `bun.lock` weekly, so a CVE still surfaces. The root `bun.lock` pins `typebox`, which the generator and the Pi extension tests import, and `plugins/bun.lock` pins the copy of Pi the tests load. If you bump either by hand, run `bun install` in its directory and commit the resulting `bun.lock` in the same change.

## Releasing

Plugin auto-update installs **by version number**, not by tracking `main`. A skill fix merged without a version bump is inert on every installed copy, because the updater sees the same version it already has and does nothing.

So any PR that changes skill behavior is followed by a release PR. The PR itself leaves `VERSION` and `CHANGES.md` alone and adds one changelog fragment, `changes/<slug>.md`: the paragraph the release entry will carry, saying what changed and why. Link repository files from the fragment's own folder, as `../plugins/...`; the fold rewrites each `../` link to resolve from `CHANGES.md`. Two open PRs then never claim the same version or edit the same lines. For an outside contributor's PR, open the fragment with frontmatter naming their handle (`author: <handle>`, or a list), and the release credits them and links the PR. CI runs `bun tools/release.mjs check HEAD^1` on every PR and every push to `main`, against the base the merge commit was made from. It fails a PR that edits `VERSION` or adds a `CHANGES.md` release heading unless its diff is a release fold, and it fails any `VERSION` edit from an author who cannot push to this repository (`--no-release`). CI checks out the PR merged into its base; to preview locally, run it against the merge base, `bun tools/release.mjs check "$(git merge-base origin/main HEAD)"`, since a branch behind a release compared with `origin/main` itself reads as lowering `VERSION`.

A release is a PR of its own. `bun tools/release.mjs fold --title "<title>"` writes every fragment into a `## <version> - <title>` entry at the top of `CHANGES.md`, raises the patch number in `VERSION` (pass a version after the title to pick another), deletes the fragments, and runs `bun tools/generate.mjs` to stamp the manifests. It reads each credited fragment's PR number from the squash commit that added it, whose subject ends in `(#N)`; set `pr: N` in the frontmatter when that commit has none. A release must fold at least one fragment and add none of its own. A fragment that merges while the release PR is open stays in `changes/` for the next fold. Reorder or join the paragraphs before committing if the entry needs it. Run the full invariant script (including the behavioral leg) before merging.

The `open-pstack` installer in `installer/` is versioned with the rest: the generator stamps `installer/package.json` from `VERSION`. Pushing the `vX.Y.Z` tag runs `.github/workflows/release-npm.yml`, which checks that the tag, `VERSION`, and the installer version agree, then publishes `open-pstack` to npm with provenance through trusted publishing. It skips a version npm already has. Trusted publishing is configured from the package's settings page, so the package must exist first: publish the first version by hand with `npm login` and `npm publish --access public` in `installer/`, then add this repository and `release-npm.yml` as the trusted publisher. A new trusted publisher expires unless it completes a publish within 2 days, so add it shortly before pushing the next tag. Run `npm pack --dry-run` in `installer/` to preview the tarball, which `prepack` fills with the plugin and licenses.

## Commit and PR style

- Explain what changed and why. The diff already shows how.
- One concern per PR. A behavior fix and a refactor in the same diff are two separate reviews, and reviewing them together means doing neither properly.
- Claim only what you verified, and name the check. "52/52 bun tests pass" beats "tests pass"; "did not run the behavioral leg" beats silence.

## Reporting bugs

Include the pstack version, the Claude Code (or Codex, Pi, GitHub Copilot, Muse, or MiniMax Code) version, and the reproduction steps. [#22](https://github.com/michael-denyer/pstack-claude/issues/22) is the model to copy: it named versions, gave numbered steps, and included the experiment that isolated the cause.

Reproduce the bug on the latest release before you file it, because only that release receives fixes. The [bug report form](.github/ISSUE_TEMPLATE/bug_report.yml) asks for each of these fields. An issue filed through `gh` or the API skips the form, so give the same fields in the same order.
