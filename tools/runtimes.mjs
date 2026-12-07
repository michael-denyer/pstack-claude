// The runtimes other than Claude Code that pstack ships to: the table the
// generator iterates, with each runtime's Model names renderer, models.json
// check, versioned manifest, packaging validator, and hooks files.

import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { HARNESSES, harnessById } from "../installer/lib/harnesses.mjs";
import { code, codeList, PLUGIN, SKILLS } from "./plugin.mjs";

// Every runtime other than Claude Code that reads the skills through a mapping
// file under poteto-mode/references/. A row gives the runtime the generated
// Model names section in its mapping file, a pointer in poteto-mode's
// Platform Adaptation sentence, and a row with a `key` its
// models.json block, checked by `checkModels`. A `skillPreambles` runtime also gets a preamble under
// the first heading of each skill its Per-skill notes table lists. Pi has
// none: its one pointer is in poteto-mode's Platform
// Adaptation section. `manifest` is the file the generator stamps VERSION
// into, `validate` checks the runtime's packaging against the tree once that
// manifest parses. Skills-only rows omit `manifest` and `validate`; they still
// participate in mapping generation and shared skill validation.
// `hooks` lists the hooks files a native manifest names,
// relative to the plugin root. GitHub Copilot stamps preambles but has no
// models.json block, since it ships no default models.
// Muse declares its hooks inline in its native manifest, so it has no hooks
// file either. Its `stampManifest` rewrites the manifest's skill list from the tree.
// MiniMax Code reads the Claude Code build as it ships, so its row names the
// Claude Code manifest and stamps no preambles; its one pointer is in
// poteto-mode's Platform Adaptation section, as Pi's is.
// Antigravity keys its hooks by group name instead of the shared hooks schema.
//
// Every row also declares five obligations, which `obligationFaults` checks
// and the tests iterate, so a new runtime is asked for each:
// - `windowsHook`: how its session hook runs on Windows. `form` is one of
//   WINDOWS_HOOK_FORMS, and `file` is the hook source the form is checked
//   against, relative to the plugin root. `file` must be one of the files the
//   runtime loads a hook from, which `hooks` gives for a row whose manifest
//   names hooks files and `hookSources` gives, from the manifest, for the
//   rest; `none` must have no such file.
// - `sheetReaders`: the shipped files that read pstack-models.md for it, each
//   with the helpers it reads `through` and either the test file whose
//   `sheetCasesFor` loop runs it (`cases`, and `windowsCases` for a reader
//   Windows runs another way) or an `exempt` reason. `{ none }` says why no
//   code reads the sheet.
// - `reflect`: the folder the runtime loads a project skill from, where
//   `reflect` must copy an edited pstack skill, with the words of the mapping
//   file that state it. Only a mapping file with a `reflect` row can state
//   one: a file without the row has not looked at reflect on its runtime.
// - `sessionHookOff`: what its session hook does with `session hook: off` in
//   the sheet, as a form of SESSION_HOOK_OFF_FORMS, with the test file whose
//   `sessionHookOffCases` call proves it (`cases`, and `windowsCases` where
//   Windows runs the hook through another command). `none` says why there is
//   no hook to turn off.
// - `wakeUp`: whether a session can wake itself after the turn ends, the
//   question Shipping, Autopilot and Autonomous run turn on. Each entry names
//   a kind of session (`when`), its answer from WAKE_UP_ANSWERS, and the
//   words of the mapping's wake-up or `loop` row that give it (`stated`). An
//   `unknown` answer gives the reason, and its words still count the session
//   as unable.
// A fact this repository does not establish is declared as unknown, with the
// reason, and `bun tools/generate.mjs --check` lists it. No row guesses.
const SESSION_START_SH = `${PLUGIN}/hooks/session-start.sh`;
const SESSION_START_PS1 = `${PLUGIN}/hooks/session-start.ps1`;
const READ_SHEET_SH = `${SKILLS}/setup-pstack/scripts/read-sheet.sh`;
const SHEET_AWK = `${SKILLS}/setup-pstack/scripts/sheet.awk`;
const MODEL_SHEET_JS = `${PLUGIN}/lib/model-sheet.mjs`;
const OFF_CASES = "tests/session-hook-off.test.mjs";
const WINDOWS_OFF_CASES = "tests/session-hook-windows.test.mjs";

// Claude Code is not a RUNTIMES row: the skills are written for it, so it has
// no mapping file, Model names section, or packaging validator. Its hooks file
// and sheet reader carry the same obligations, declared here.
export const CLAUDE_CODE = {
  id: "claude",
  install: "claude",
  name: "Claude Code",
  routing: "hook",
  envOptOut: "always",
  windowsHook: {
    form: "unknown",
    file: "hooks/hooks.json",
    why: "the hook's one command starts a .sh script; nothing here says which shell Claude Code runs a plugin hook with on Windows",
  },
  hookSources: () => ["hooks/hooks.json"],
  sheetReaders: [{ file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" }],
  reflect: {
    folder: "`.claude/skills/<skill>/`",
    stated: "show its destination, `.claude/skills/<skill>/` or",
    doc: `${SKILLS}/reflect/SKILL.md`,
  },
  sessionHookOff: { form: "silent", cases: OFF_CASES },
  wakeUp: [
    {
      when: "a session running `/loop` in dynamic mode",
      answer: "able",
      stated: "a real `/loop` in dynamic mode, which schedules its own wake-up",
      doc: `${SKILLS}/poteto-mode/playbooks/autopilot-full.md`,
    },
  ],
};

export const RUNTIMES = [
  {
    id: "codex",
    install: "codex",
    name: "Codex",
    routing: "hook",
    envOptOut: "if-forwarded",
    key: "codex",
    mapping: "codex-tools.md",
    modelNames: codexModelNamesSection,
    windowsHook: { form: "commandWindows", file: "hooks/codex-hooks.json" },
    sheetReaders: [
      { file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" },
      { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
    ],
    reflect: { folder: "`.agents/skills/<skill>/`", stated: "the repository's `.agents/skills/<skill>/` for a project copy" },
    sessionHookOff: { form: "silent", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
    wakeUp: [
      {
        when: "a scheduled task in the ChatGPT desktop app",
        answer: "able",
        condition: "returns to this chat with its context while the computer is on and the app is running, when the default sandbox allows the step's commands and none would wait for approval",
        evidence: "ChatGPT desktop scheduled tasks docs",
        stated: "arm a wake-up as a scheduled task in this chat, which returns to the chat with its context while the computer is on and the app is running",
      },
      {
        when: "a scheduled task in ChatGPT web",
        answer: "able",
        condition: "returns to this chat with no local folder or worktree between runs, only when the step needs no local checkout and its commands run there",
        evidence: "ChatGPT web scheduled tasks docs",
        stated: "On the web a scheduled task returns to the chat but keeps no local folder or worktree between runs",
      },
      {
        when: "the Codex CLI or IDE extension",
        answer: "unable",
        condition: "scheduled tasks are managed in ChatGPT web/desktop and docs do not establish returning to a CLI or IDE session (`clock.sleep` pauses inside the active turn; `create_goal` takes no wake-up time)",
        evidence: "Codex CLI 0.173.0-alpha.4.1 probe (`tools/runtime-schemas/codex.json`) and docs",
        stated: "count that session as unable to wake itself after the turn ends",
      },
    ],
    stampWakeUp: true,
    checkModels: tierExamples("codex"),
    skillPreambles: true,
    manifest: `${PLUGIN}/.codex-plugin/plugin.json`,
    validate: ({ manifest, read, pathExists }) =>
      validateCodexMarketplace(read(".agents/plugins/marketplace.json"), { expectedName: manifest.name, pathExists }),
    hooks: (manifest) => [manifest.hooks],
  },
  {
    id: "pi",
    install: "pi",
    name: "Pi",
    routing: "module",
    envOptOut: "sheet-only",
    key: "pi",
    mapping: "pi-tools.md",
    modelNames: piModelNamesSection,
    windowsHook: { form: "module", file: "pi/index.ts" },
    sheetReaders: [{ file: `${PLUGIN}/pi/config.ts`, through: [MODEL_SHEET_JS], cases: "tests/pi/prompt.test.mjs" }],
    reflect: { folder: "`.pi/skills/<skill>/`", stated: "copy the skill folder there: `.pi/skills/<skill>/` for a project copy" },
    sessionHookOff: { form: "keeps-roles", cases: OFF_CASES },
    wakeUp: [
      { when: "an interactive session", answer: "able", stated: "count an interactive session as able to wake itself while Pi stays open" },
      { when: "a print or JSON mode run, or a child agent", answer: "unable", stated: "Count a print or JSON mode run, or a child agent, as unable to wake itself" },
    ],
    checkModels: checkPiModels,
    manifest: "package.json",
    validate: ({ text, pathExists }) => validatePiPackage(text, { pathExists }),
    hookSources: (manifest) => manifest.pi.extensions.map(fromRepoRoot),
  },
  {
    id: "copilot",
    install: "copilot",
    name: "GitHub Copilot",
    routing: "hook",
    envOptOut: "if-forwarded",
    mapping: "copilot-tools.md",
    modelNames: copilotModelNamesSection,
    windowsHook: { form: "powershell", file: "hooks/copilot-hooks.json" },
    sheetReaders: [
      { file: SESSION_START_SH, through: [READ_SHEET_SH, SHEET_AWK, `${PLUGIN}/hooks/copilot-context.awk`], cases: "tests/session-hook.test.mjs" },
      { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
      {
        file: `${PLUGIN}/hooks/pre-tool-use.sh`,
        through: [READ_SHEET_SH, SHEET_AWK, `${PLUGIN}/hooks/pre-tool-use.awk`],
        exempt: "reads the sheet's role values to check a task call's model and never the session hook line; tests/pre-tool-use.test.mjs covers it",
      },
      {
        file: `${SKILLS}/setup-pstack/scripts/check-sheet.sh`,
        through: [READ_SHEET_SH, SHEET_AWK, `${SKILLS}/setup-pstack/scripts/check-sheet.awk`],
        exempt: "reports a sheet's faults for setup-pstack and never decides injection; tests/check-sheet.test.mjs covers it",
      },
    ],
    reflect: { folder: "`.github/skills/`", stated: "on Copilot project skills live under `.github/skills/`" },
    sessionHookOff: { form: "keeps-roles", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
    wakeUp: [
      {
        when: "a session with `save_session_automation`",
        answer: "able",
        stated: "count a session whose tool list has `save_session_automation` as able to wake itself",
      },
      { when: "a session without it, such as one in the CLI", answer: "unable", stated: "Count a session without that tool, such as one in the CLI, as unable to wake itself" },
    ],
    skillPreambles: true,
    // Copilot reads .github/plugin/plugin.json before .claude-plugin/plugin.json,
    // so it gets its own hooks file and never runs the Claude Code hooks.
    manifest: `${PLUGIN}/.github/plugin/plugin.json`,
    validate: ({ manifest, read, pathExists }) =>
      validateCopilotManifest(manifest, { claude: JSON.parse(read(`${PLUGIN}/.claude-plugin/plugin.json`)), pathExists }),
    hooks: (manifest) => [manifest.hooks],
    pluginRootVar: "COPILOT_PLUGIN_ROOT",
  },
  {
    id: "muse",
    install: "muse",
    name: "Muse",
    routing: "hook",
    envOptOut: "if-forwarded",
    key: "muse",
    mapping: "muse-tools.md",
    modelNames: museModelNamesSection,
    windowsHook: { form: "powershell-argv", file: ".muse-plugin/plugin.json" },
    sheetReaders: [
      { file: SESSION_START_SH, through: [READ_SHEET_SH, SHEET_AWK, `${PLUGIN}/hooks/muse-context.awk`], cases: "tests/session-hook.test.mjs" },
      { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
    ],
    reflect: {
      unknown:
        "muse-tools.md sends other skills' project copies to `.agents/skills/`, but its reflect row names no folder and " +
        "nothing says whether Muse loads `.claude/skills/`",
    },
    sessionHookOff: { form: "keeps-roles", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
    wakeUp: [
      {
        when: "any session",
        answer: "unknown",
        why: "muse-tools.md does not say whether a `cron_create` run or a `monitor` event reaches this session after the turn ends",
        stated: "so count the session as unable to wake itself",
      },
    ],
    checkModels: tierExamples("muse"),
    skillPreambles: true,
    manifest: `${PLUGIN}/.muse-plugin/plugin.json`,
    validate: ({ manifest, read, pathExists }) =>
      validateMuseManifest(manifest, { claude: JSON.parse(read(`${PLUGIN}/.claude-plugin/plugin.json`)), pathExists }),
    hookSources: (manifest) => (manifest.capabilities?.hooks?.length ? [".muse-plugin/plugin.json"] : []),
    stampManifest: stampMuseManifest,
  },
  {
    id: "minimax",
    install: "minimax",
    name: "MiniMax Code",
    routing: "hook",
    envOptOut: "blocked",
    mapping: "minimax-tools.md",
    modelNames: minimaxModelNamesSection,
    windowsHook: {
      form: "unknown",
      file: "hooks/hooks.json",
      why: "MiniMax Code runs the Claude Code hooks file, whose command starts a .sh script; nothing here says how MiniMax Code runs it on Windows",
    },
    sheetReaders: [{ file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" }],
    reflect: { folder: "`.claude/skills/`", stated: "load from `.claude/skills/`, `.agents/skills/`, or `.minimax/skills/` in the workspace" },
    sessionHookOff: { form: "silent", cases: OFF_CASES },
    wakeUp: [{ when: "any session", answer: "able", stated: "count the session as able to wake itself while it stays open" }],
    // MiniMax Code's Claude Code reader loads this manifest with the skills,
    // agents, and hooks/hooks.json beside it, so the build has no manifest or
    // hooks file of its own.
    manifest: `${PLUGIN}/.claude-plugin/plugin.json`,
    validate: validateMiniMaxPackage,
    hookSources: () => ["hooks/hooks.json"],
  },
  {
    id: "agy",
    install: "agy",
    name: "Antigravity",
    routing: "hook",
    envOptOut: "if-forwarded",
    mapping: "agy-tools.md",
    modelNames: agyModelNamesSection,
    windowsHook: { form: "polyglot", file: "hooks.json" },
    sheetReaders: [
      {
        file: SESSION_START_SH,
        through: [READ_SHEET_SH, `${PLUGIN}/hooks/agy-context.awk`],
        cases: "tests/session-hook.test.mjs",
        windowsCases: "tests/session-hook-windows.test.mjs",
      },
    ],
    reflect: {
      unknown:
        "agy-tools.md's reflect row names no destination; its general sentence that project skills load from `.agents/skills/` " +
        "(or `.claude/skills/` when registered) does not say where reflect's copy goes",
    },
    sessionHookOff: { form: "keeps-roles", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
    wakeUp: [
      {
        when: "any session",
        answer: "unknown",
        why: "agy-tools.md does not say whether the `schedule` tool's `Prompt` runs in this session",
        stated: "so count the session as unable to wake itself",
      },
    ],
    skillPreambles: true,
    manifest: `${PLUGIN}/.antigravity-plugin/plugin.json`,
    validate: ({ manifest, read, statOf, checkExecutable }) =>
      validateAgyManifest(manifest, { claude: JSON.parse(read(`${PLUGIN}/.claude-plugin/plugin.json`)), read, statOf, checkExecutable }),
    hookSources: () => ["hooks.json"],
  },
  {
    id: "omp",
    install: "omp",
    name: "OMP",
    routing: "module",
    envOptOut: "sheet-only",
    mapping: "omp-tools.md",
    modelNames: ompModelNamesSection,
    windowsHook: { form: "module", file: "omp/index.mjs" },
    sheetReaders: [{ file: `${PLUGIN}/omp/index.mjs`, through: [MODEL_SHEET_JS], cases: "tests/omp.test.mjs" }],
    reflect: { folder: "`.omp/skills/<skill>/`", stated: "copy the skill folder there: `.omp/skills/<skill>/` for a project copy" },
    sessionHookOff: { form: "drops-mandate", cases: OFF_CASES },
    wakeUp: [{ when: "any session", answer: "unable", stated: "Only the user can start it, so count the session as unable to wake itself" }],
    manifest: `${PLUGIN}/package.json`,
    validate: ({ manifest, read, pathExists }) =>
      validateOmpPackage(manifest, { marketplace: JSON.parse(read(".claude-plugin/marketplace.json")), pathExists }),
    hookSources: (manifest) => manifest.omp.extensions,
  },
  {
    id: "kimi",
    install: "kimi",
    name: "Kimi Code CLI",
    routing: "prompt",
    envOptOut: "none",
    mapping: "kimi-tools.md",
    modelNames: kimiModelNamesSection,
    windowsHook: { form: "none", why: "no hook: kimi.plugin.json's systemPromptPath loads hooks/kimi-instructions.md as text" },
    sheetReaders: { none: "no code reads the sheet: kimi-tools.md tells the agent to read it before a role-model skill" },
    reflect: {
      unknown:
        "kimi-tools.md has no reflect row: its tool table names `.kimi-code/skills/` and `.agents/skills/` for project " +
        "skills, and nobody has checked that Kimi loads a reflect copy placed there",
    },
    sessionHookOff: { form: "none", why: "no hook: the routing instructions are static system prompt text, which kimi-tools.md says does not read the `session hook` setting" },
    wakeUp: [
      {
        when: "any session",
        answer: "unknown",
        why: "kimi-tools.md calls `CronCreate` a one-time wake-up, but nothing says the task's `prompt` returns to this session",
        stated: "so count the session as unable to wake itself",
      },
    ],
    manifest: "kimi.plugin.json",
    validate: ({ manifest, pathExists }) => validateKimiManifest(manifest, { pathExists }),
    hookSources: () => [],
  },
  {
    id: "grok",
    install: "grok",
    name: "Grok Build",
    routing: "hint",
    envOptOut: "none",
    mapping: "grok.md",
    modelNames: grokModelNamesSection,
    windowsHook: { form: "none", why: "no hook: the routing instruction ships as the grok/skills/pstack-routing skill" },
    sheetReaders: { none: "no code reads the sheet: grok.md tells the agent to read it before a role-model skill" },
    reflect: { unknown: "grok.md has no reflect row and names no folder Grok Build loads project skills from" },
    sessionHookOff: { form: "none", why: "no hook: grok.md says `session hook: off` does not suppress the routing skill's description" },
    wakeUp: [
      { when: "an interactive session", answer: "able", stated: "count an interactive session as able to wake itself while it stays open" },
      { when: "a headless `grok -p` run", answer: "unable", stated: "so count a headless run as unable" },
    ],
    manifest: `${PLUGIN}/.grok-plugin/plugin.json`,
    validate: ({ manifest, pathExists, agentSkills }) => validateGrokPlugin(manifest, { pathExists, agentSkills }),
    hookSources: () => [],
  },
  {
    id: "dsh",
    install: "skills",
    name: "DeepSeek Harness",
    routing: "none",
    envOptOut: "none",
    mapping: "dsh-tools.md",
    modelNames: dshModelNamesSection,
    windowsHook: { form: "none", why: "no hook: the skills-only integration ships the skill tree and nothing that runs" },
    sheetReaders: { none: "no sheet reader: dsh-tools.md says this integration has no automatic per-role sheet reader" },
    reflect: { unknown: "dsh-tools.md has no reflect row and names no folder DeepSeek Harness loads project skills from" },
    sessionHookOff: { form: "none", why: "no hook: the skills-only integration ships the skill tree and nothing that runs" },
    wakeUp: [
      {
        when: "any session",
        answer: "unknown",
        why: "dsh-tools.md does not show that a `schedule_create` run returns to this session",
        stated: "so count the session as unable to wake itself",
      },
    ],
    // Skills-only: the filesystem provider reads the shared tree; no native
    // plugin manifest or host package dependencies are needed.
    hookSources: () => [],
  },
  {
    id: "opencode",
    install: "opencode",
    name: "OpenCode 2",
    routing: "module",
    envOptOut: "sheet-only",
    mapping: "opencode-tools.md",
    modelNames: openCodeModelNamesSection,
    windowsHook: { form: "module", file: "opencode/index.js" },
    sheetReaders: [{ file: `${PLUGIN}/opencode/index.js`, through: [MODEL_SHEET_JS], cases: "tests/opencode.test.mjs" }],
    reflect: {
      unknown:
        "opencode-tools.md calls `.claude/skills/` a Claude-specific path that proves no load, and names no folder " +
        "OpenCode loads an edited skill from",
    },
    sessionHookOff: { form: "silent", cases: OFF_CASES },
    wakeUp: [
      {
        when: "a session with `schedule_create` alone",
        answer: "unknown",
        why: "nothing shows that a `schedule_create` run returns to the session",
        stated: "with that tool alone count the session as unable to wake itself",
      },
      {
        when: "a local session",
        answer: "able",
        stated: "Count a local session as able to wake itself while the OpenCode server runs and automations are on",
      },
    ],
    manifest: "package.json",
    validate: ({ manifest, pathExists }) => validateOpenCodePackage(manifest, { pathExists }),
    hookSources: (manifest) => [fromRepoRoot(manifest.exports["./server"])],
  },
  {
    id: "vibe",
    install: "vibe",
    name: "Vibe",
    routing: "hook",
    envOptOut: "if-forwarded",
    mapping: "vibe-tools.md",
    modelNames: vibeModelNamesSection,
    // Vibe 3.2 runs a hook's command in the session's shell on Windows: Git
    // Bash, or PowerShell when it finds no bash.exe. Git Bash runs the sh
    // half, and PowerShell runs session-start.ps1.
    windowsHook: { form: "powershell-polyglot", file: "vibe/ai.mistral.vibe/hooks.toml" },
    sheetReaders: [
      { file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" },
      { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
    ],
    reflect: { unknown: "vibe-tools.md's reflect row covers transcripts only, and the file names no folder Vibe loads project skills from" },
    sessionHookOff: { form: "silent", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
    wakeUp: [{ when: "any session", answer: "unable", stated: "Count the session as unable to wake itself" }],
    skillPreambles: true,
    // Vibe's native plugin format needs its manifest at the plugin root, so this
    // build lives under vibe/ and the installer copies it there. It carries the
    // routing hook and one subagent document per Claude agent.
    manifest: `${PLUGIN}/vibe/plugin.json`,
    validate: validateVibeBuild,
    hookSources: (manifest) => Object.keys(manifest.extensions ?? {}).map((extension) => `vibe/${extension}/hooks.toml`),
  },
].map((runtime) => ({
  ...runtime,
  tools: `${SKILLS}/poteto-mode/references/${runtime.mapping}`,
  notesHeader: `| Skill | On ${runtime.name} |`,
  preamble: runtime.skillPreambles
    ? `On ${runtime.name}, read the [platform mapping](../poteto-mode/references/${runtime.mapping}), ` +
      "including its per-skill notes, before following this skill."
    : null,
}));

// poteto-mode's Platform Adaptation sentence points at each mapping in row
// order, so the order of RUNTIMES is the order a reader meets the runtimes.
export const PLATFORM_ADAPTATION_OPEN = "These skills use Claude Code tool names";

export function platformAdaptation() {
  const pointer = (runtime) => `On ${runtime.name}, read [\`references/${runtime.mapping}\`](references/${runtime.mapping})`;
  const [first, ...rest] = RUNTIMES;
  return [
    `${PLATFORM_ADAPTATION_OPEN} (the \`Skill\` tool, the \`Agent\` tool, \`AskUserQuestion\`) and the Claude model names ` +
      "the `Agent` tool accepts, as each Models section lists them. On Claude Code they work as written.",
    `${pointer(first)} for the ${first.name} equivalent of a Claude tool, model, or skill named by these workflows.`,
    ...rest.map((runtime) => `${pointer(runtime)} instead.`),
    "Other runtimes can discover the same Agent Skills tree, but they must use their own tool, model, and " +
      "configuration equivalents. No one of these mappings is a cross-runtime map.",
  ].join(" ");
}

// Codex and Muse have no Claude aliases, so each block gives a model per tier.
// A declaration, so the RUNTIMES rows above can call it at module load.
function tierExamples(label) {
  return (block, { raw, fail, unique }) => {
    for (const tier of Object.keys(raw.tiers)) {
      if (!Object.hasOwn(block, tier)) fail(`${label} has no example for tier "${tier}"`);
    }
    for (const [tier, value] of Object.entries(block)) {
      if (!Object.hasOwn(raw.tiers, tier)) fail(`${label} names "${tier}", which is not a tier`);
      unique([value].flat(), `${label} "${tier}"`);
    }
  };
}

// The Muse manifest's skill list, rewritten from the tree the generator
// planned: one skill capability per skill directory, each pointing at its
// SKILL.md in the package. Commands stay empty: Muse surfaces each
// user-invocable skill as a slash command itself and rejects a command whose
// id duplicates a skill id. The SessionStart hooks are rewritten from
// MUSE_HOOKS.
export function stampMuseManifest(text, { skills }) {
  const manifest = JSON.parse(text);
  manifest.capabilities = {
    ...manifest.capabilities,
    skills: skills.map((name) => ({ id: name, path: `skills/${name}/SKILL.md`, enabledDefault: true })),
    hooks: MUSE_HOOKS.map(({ id, command }) => ({
      id,
      event: "SessionStart",
      command,
      timeoutMs: 5000,
      statusMessage: SESSION_START_STATUS,
    })),
  };
  return JSON.stringify(manifest, null, 2) + "\n";
}

// The SessionStart hook's statusMessage. Codex titles the hook with it in
// its review list, and every runtime that reads it shows it while the hook
// runs, so users can tell the hook is pstack's.
export const SESSION_START_STATUS = "Loading pstack routing";

// Muse's native hook schema takes one command argv per hook, with no
// per-OS variant, and rejects a `commandWindows`-style field. One argv
// cannot spawn on every OS: Windows has no `sh` unless Git's usr\bin lands
// on the harness PATH, and Unix has no powershell.exe. The manifest
// therefore declares a pair, the shell script and the PowerShell script,
// and each stands down on the OS the other owns.
export const MUSE_HOOKS = [
  { id: "session-start", script: "hooks/session-start.sh", command: ["sh", "hooks/session-start.sh", "muse"] },
  {
    id: "session-start-windows",
    script: "hooks/session-start.ps1",
    command: ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "hooks/session-start.ps1", "muse"],
  },
];

// The Muse build is a native Muse plugin bundle: its manifest keeps the
// Claude Code plugin's name, and every capability path it lists exists in the
// package. The SessionStart hooks print the Muse context.
export function validateMuseManifest(manifest, { claude, pathExists }) {
  const at = `${PLUGIN}/.muse-plugin/plugin.json`;
  if (manifest.name !== claude.name) throw new Error(`${at}: name "${manifest.name}" != Claude Code manifest name "${claude.name}"`);
  if (manifest.schemaVersion !== 1) throw new Error(`${at}: schemaVersion "${manifest.schemaVersion}" is not 1`);
  if (manifest.compat?.source !== "native" || manifest.compat?.manifestDir !== ".muse-plugin") {
    throw new Error(`${at}: compat must be the native .muse-plugin manifest`);
  }
  const skillIds = new Set();
  const lists = [["skills", manifest.capabilities?.skills, true], ["commands", manifest.capabilities?.commands ?? [], false]];
  for (const [kind, entries, required] of lists) {
    if (!Array.isArray(entries) || (required && !entries.length)) throw new Error(`${at}: capabilities.${kind} is empty`);
    const ids = new Set();
    for (const entry of entries) {
      if (ids.has(entry.id)) throw new Error(`${at}: capabilities.${kind} repeats "${entry.id}"`);
      ids.add(entry.id);
      if (kind === "skills") skillIds.add(entry.id);
      if (kind === "commands" && skillIds.has(entry.id)) {
        throw new Error(`${at}: command "${entry.id}" duplicates a skill id; Muse rejects it`);
      }
      if (typeof entry.path !== "string" || !pathExists(`${PLUGIN}/${entry.path}`)) {
        throw new Error(`${at}: ${kind} "${entry.id}" path "${entry.path}" is not a file in the plugin`);
      }
    }
  }
  if (!manifest.capabilities.skills.some((entry) => entry.id === "poteto-mode")) {
    throw new Error(`${at}: capabilities.skills has no "poteto-mode"`);
  }
  for (const { id, script } of MUSE_HOOKS) {
    if (!pathExists(`${PLUGIN}/${script}`)) throw new Error(`${at}: SessionStart hook "${id}" runs ${script}, which is not in the plugin`);
  }
  // The PowerShell hook reads the roles from models.json at runtime, where
  // sheet.awk has them stamped in.
  if (!pathExists(`${PLUGIN}/models.json`)) throw new Error(`${at}: hooks/session-start.ps1 reads models.json, which is not in the plugin`);
}

// The manifests MiniMax Code 0.7.4 looks for in a plugin directory, in the
// order its loader tries them. It reads the plugin through the reader for the
// first one present.
export const MINIMAX_MANIFESTS = ["plugin.json", ".minimax-plugin/plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];

// pstack runs on MiniMax Code through its Claude Code reader, the one that
// loads the plugin agents and hooks/hooks.json. A manifest earlier in the
// order would switch MiniMax Code to another reader.
export function validateMiniMaxPackage({ pathExists }) {
  const first = MINIMAX_MANIFESTS.find((file) => pathExists(`${PLUGIN}/${file}`));
  if (first !== ".claude-plugin/plugin.json") {
    throw new Error(
      `${PLUGIN}/${first}: MiniMax Code reads this manifest instead of .claude-plugin/plugin.json, ` +
        "so it would stop loading pstack through its Claude Code reader",
    );
  }
}

// The pstack Pi extension resolves each Claude alias a skill names through the
// table of the session's provider, or the fallback table on any other provider,
// so every table maps exactly the available aliases to that provider's models.
function checkPiModels(pi, { raw, fail, isObject }) {
  for (const key of Object.keys(pi)) {
    if (key !== "fallback" && key !== "models") fail(`pi names "${key}"; its keys are "fallback" and "models"`);
  }
  if (!isObject(pi.models)) fail('pi needs a "models" object');
  if (!Object.hasOwn(pi.models, pi.fallback)) fail(`pi.fallback "${pi.fallback}" is not a provider in pi.models`);
  for (const [provider, table] of Object.entries(pi.models)) {
    const at = `pi.models.${provider}`;
    if (!isObject(table)) fail(`${at} must be an object`);
    for (const alias of raw.available) {
      if (!Object.hasOwn(table, alias)) fail(`${at} has no Pi model for "${alias}"`);
    }
    for (const [alias, id] of Object.entries(table)) {
      if (!raw.available.includes(alias)) fail(`${at} names "${alias}", which is not in available`);
      if (typeof id !== "string" || !id.startsWith(`${provider}/`) || /\s/.test(id) || id === `${provider}/`) {
        fail(`${at} "${alias}" is "${id}", not a ${provider}/<id>`);
      }
    }
  }
}

// The roles on one tier, as a backticked list.
const tierRoles = (models, tier) =>
  models.roles
    .filter((r) => r.tier === tier)
    .map((r) => code(r.role))
    .join(", ");

const panelSkills = (models) =>
  codeList([...new Set(models.roles.filter((r) => r.tier === "panel").map((r) => r.skill))]);

// The Model names section of a runtime whose models.json block gives a model
// per tier. `panel` follows "A good default panel", `dispatch` is an optional
// paragraph before the closing line, and `ids` names what the sheet lists.
function tierModelNamesSection(models, { label, block, worker, panel, dispatch, ids }) {
  return (
    "Skills name Claude defaults (a single-role default for code/prose/judgment, a worker model for " +
    "feature and refactoring code, plus a diverse-model panel for diverse-model panels; each model-consuming skill lists its own in a " +
    `Models section). These slugs do not resolve on ${label}. Substitute your configured ${label} models:\n\n` +
    `- Single-model roles: your primary ${label} model (for example ${code(block.default)}).\n` +
    `- Roles that default to the Claude worker model (${tierRoles(models, "worker")}): ` +
    `your ${worker} (for example ${code(block.worker)}).\n` +
    `- Roles that default to the strongest Claude model (${tierRoles(models, "strongest")}): ` +
    `your strongest ${label} model (for example ${code(block.strongest)}).\n` +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial ` +
    `signal comes from model diversity, so use the distinct ${label} models available to you. A good default panel ` +
    panel(codeList(block.panel)) +
    "\n\n" +
    (dispatch ? `${dispatch}\n\n` : "") +
    `\`/setup-pstack\` writes the configured model list. On ${label}, set it to your ${ids}.`
  );
}

export function codexModelNamesSection(models) {
  return tierModelNamesSection(models, {
    label: "Codex",
    block: models.codex,
    worker: "fast Codex code model",
    panel: (list) =>
      `on ChatGPT is ${list}. If only one model family is reachable, or \`spawn_agent\` exposes no \`model\` field, ` +
      "vary reasoning effort where the schema has `reasoning_effort`, and note in the verdict that diversity was reduced.",
    ids: "Codex model slugs",
  });
}

export function museModelNamesSection(models) {
  return tierModelNamesSection(models, {
    label: "Muse",
    block: models.muse,
    worker: "fast Muse model",
    panel: (list) =>
      `is ${list}. Muse serves one model family, so vary reasoning effort across the panel ` +
      "too and note in the verdict that diversity was reduced.",
    dispatch:
      "Pass a role's model where the dispatch takes one: a Workflow child's `model`, or the session model when " +
      "the dispatch has no model field. `subagent_spawn` takes an agent definition, not a model, so a role " +
      "dispatched that way runs on the session's model and effort; a Workflow child takes both (see Subagent policy). " +
      "`inherit-parent` or `auto` omits `model`.",
    ids: "Muse model IDs, as `muse model-profile` and the model catalog name them",
  });
}

export function piModelNamesSection(models) {
  const { fallback, models: tables } = models.pi;
  const columns = Object.keys(tables);
  const table =
    `| Alias | ${columns.map(code).join(" | ")} |\n| --- |${" --- |".repeat(columns.length)}\n` +
    models.available.map((alias) => `| ${code(alias)} | ${columns.map((p) => code(tables[p][alias])).join(" | ")} |`).join("\n");
  return (
    "Skills name models by the Claude aliases in their Models sections. On Pi, pass the alias as the `agent` " +
    "tool's `model`. The table lists the catalog-compatible defaults for the provider the session's current model " +
    `comes from. Other providers use the ${code(fallback)} column.\n\n` +
    table +
    `\n\nOn the two OpenAI providers, Pi first looks for the Codex default (${code(models.codex.default)} for ${code(models.tiers.default)}), ` +
    `worker (${code(models.codex.worker)} for ${code(models.tiers.worker)}), or strongest model (${code(models.codex.strongest)} for ${code(models.tiers.strongest)}) ` +
    "in the session's model registry. When that model is absent, Pi uses the ID in the table." +
    "\n\nPi warns that Anthropic bills Claude used through Pi per token, as extra usage, even on a Claude subscription. " +
    "Pi shows that warning only in interactive mode, never for the `pi --mode rpc` children the `agent` tool runs.\n\n" +
    "A `pi models: opus=<provider/id>, sonnet=<provider/id>` line in the Pi override sheet points each alias " +
    "it names at another Pi model, whatever the session's provider. Add one when the session's provider has no " +
    `column above and Pi has no credentials for ${code(fallback)}, because each alias then resolves to an ${code(`${fallback}/*`)} ` +
    `ID and the ${code("agent")} call fails with ${code(`No API key found for ${fallback}`)}. ` +
    "The `agent` tool also takes a full " +
    "`provider/id`, passed through unchanged, and `inherit-parent`, `auto`, or no `model` runs the child on the " +
    `parent's current model. Diverse-model panels (${panelSkills(models)}) ` +
    "stay diverse only while their aliases resolve to distinct models. If one model family is all you can reach, " +
    "vary the reasoning effort and note in the verdict that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the configured model list. On Pi, keep the aliases and remap them with `pi models:`."
  );
}

export function validateCodexMarketplace(text, { expectedName, pathExists }) {
  const manifest = JSON.parse(text);
  const plugins = manifest.plugins ?? [];
  if (plugins.length !== 1) {
    throw new Error(`.agents/plugins/marketplace.json: expected 1 plugin entry, found ${plugins.length}`);
  }
  const [plugin] = plugins;
  if (plugin.name !== expectedName) {
    throw new Error(
      `.agents/plugins/marketplace.json: plugin name "${plugin.name}" != Codex manifest name "${expectedName}"`,
    );
  }
  const path = plugin.source?.path;
  if (!path || !pathExists(path)) {
    throw new Error(`.agents/plugins/marketplace.json: source.path "${path}" does not resolve to a directory`);
  }
}

// The Copilot manifest keeps the Claude Code plugin's name and points at a
// hooks file in the plugin. Copilot loads skills/ and agents/ by default.
export function validateCopilotManifest(manifest, { claude, pathExists }) {
  const at = `${PLUGIN}/.github/plugin/plugin.json`;
  if (manifest.name !== claude.name) throw new Error(`${at}: name "${manifest.name}" != Claude Code manifest name "${claude.name}"`);
  if (typeof manifest.hooks !== "string" || !pathExists(`${PLUGIN}/${manifest.hooks}`)) {
    throw new Error(`${at}: hooks "${manifest.hooks}" is not a file in the plugin`);
  }
}

const PI_PACKAGE = { skills: SKILLS, extensions: `${PLUGIN}/pi/index.ts` };

// `pi install` reads the repo-root package.json's `pi` key. A path there that
// does not exist loads nothing without failing the install, and an entry the
// key omits never loads, so both directions are checked here.
export function validatePiPackage(text, { pathExists }) {
  const manifest = JSON.parse(text);
  const fail = (message) => {
    throw new Error(`package.json: ${message}`);
  };
  if (!manifest.keywords?.includes("pi-package")) fail('keywords must include "pi-package"');
  if (Object.keys(manifest.dependencies ?? {}).length) fail("the Pi package has no runtime dependencies");
  for (const [key, required] of Object.entries(PI_PACKAGE)) {
    const listed = manifest.pi?.[key] ?? [];
    for (const path of listed) {
      if (!pathExists(path.replace(/^\.\//, ""))) fail(`pi.${key} names ${path}, which does not exist`);
    }
    if (!listed.includes(`./${required}`)) fail(`pi.${key} must list ./${required}`);
  }
}

// The skills that dispatch on role models, which on Copilot need a model sheet.
export const roleSkills = (models) => [...new Set(models.roles.map((r) => r.skill))].sort();

// Copilot ships no default slugs: the models a Copilot account can reach vary
// by plan and policy, so the user picks them in setup-pstack.
export function copilotModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases are not Copilot model IDs, " +
    "and the Copilot build ships no default model IDs: the models an account can reach depend on its plan " +
    "and policy, so the user picks them once.\n\n" +
    "- The model sheet is `${COPILOT_HOME:-~/.copilot}/pstack-models.md`. It sits outside the workspace, so reading it " +
    "asks for path access. The plugin's SessionStart hook reads it, checks it, and adds its role lines to the " +
    "session context as the user's saved pstack model choices. Take role models from that block and do not `view` the " +
    "sheet. A role line names the model for that role.\n" +
    "- Read the sheet only when that block and the hook's `sheet invalid` or no-sheet note are all missing, as in a " +
    "skills-only install with no hook. `view`, `create`, and `edit` take literal paths and expand neither `~` nor " +
    "`$COPILOT_HOME`, so print the sheet's absolute path with `bash` first (" +
    "`echo \"${COPILOT_HOME:-$HOME/.copilot}/pstack-models.md\"`" +
    ") and read and write exactly that path; do not append `.copilot` or any other segment to it. A session with its " +
    "own `COPILOT_HOME` then never touches `~/.copilot`.\n" +
    `- No sheet, or the hook reports \`sheet invalid\`: before a skill that needs a role model (${roleSkills(models).map(code).join(", ")}), stop, load ` +
    "`setup-pstack` with the `skill` tool, and finish it first. In that same session, use the values it just wrote; " +
    "later sessions get them from the hook. Do not ask again on later runs.\n" +
    "- A role line in the sheet is the user's explicit model instruction, so pass it as the `task` tool's " +
    "`model` parameter. `inherit-parent` or `auto` omits `model`.\n" +
    "- The plugin's `PreToolUse` hook enforces this for pstack agents. While the sheet is valid, it denies a `task` " +
    "call whose `agent_type` starts with `pstack:` and whose `model` is not one of the sheet's values, and its reason " +
    "lists the saved IDs. Retry with the role's saved model; never retry on another unsaved model. It leaves calls " +
    "with no `model` and other agent types alone.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): ` +
    "the strongest model the user chose.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial ` +
    "signal comes from model diversity, so fill a panel from distinct vendors in the `task` tool's `model` " +
    "list (Claude, GPT, Gemini, Grok, and so on). pstack ships no default Copilot panel. If only one vendor is " +
    "reachable, vary reasoning effort and note in the verdict that diversity was reduced.\n\n" +
    "`setup-pstack` lists the models from the `model` enum of the `task` tool and writes only IDs it saw there. " +
    "After it writes the sheet, it runs its `check-sheet.sh` script, which applies the hook's checks.\n\n" +
    "Run `setup-pstack`, and the parent session that orchestrates a panel, on a model at least as strong as " +
    "gpt-5.4-mini or a Sonnet-class Claude model. On a Haiku-class model, setup picked models the user never " +
    "chose in about half of the smoke runs."
  );
}

// MiniMax Code ships no default slugs either: its models come from whichever
// providers the user connected, and every one is named <provider>/<model>.
export function minimaxModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases are not MiniMax Code model keys. " +
    "MiniMax Code names a model `<provider>/<model>`, and the models a session can reach depend on the providers the " +
    "user connected: MiniMax itself, OpenAI through its Codex sign-in, or a provider added with `mcode provider add`. " +
    "So the MiniMax Code build ships no default models, and the user picks them once.\n\n" +
    "- The model sheet is `~/.minimax/pstack-models.md`. Before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it. With no sheet, load \`setup-pstack\` with the \`skill\` ` +
    "tool and finish it first.\n" +
    "- A role line in the sheet is the user's explicit model instruction, so pass it as the `task` tool's `model`. " +
    "Pass the role's `@level`, or the sheet's `default effort`, as `effort`. The `task` tool fails a model other than " +
    "the parent's that offers effort levels when `effort` is missing or names a level the model does not offer, " +
    "such as `high` on MiniMax M3, which offers only `on` and `off`. When the level is not one the model offers, " +
    "ask the user which to use. `inherit-parent` or `auto` omits `model` and `effort`.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): ` +
    "the strongest model the user chose.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial ` +
    "signal comes from model diversity, so fill a panel from distinct providers. If only one model family is " +
    "reachable, vary reasoning effort and note in the verdict that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the configured model list. On MiniMax Code, list the models with `mcode provider list` " +
    "or the `model` slash command and write only keys they show."
  );
}

export function validateOpenCodePackage(manifest, { pathExists }) {
  const entry = "./plugins/pstack/opencode/index.js";
  if (manifest.exports?.["./server"] !== entry) throw new Error(`package.json: exports["./server"] must be ${entry}`);
  if (!pathExists(entry.slice(2))) throw new Error(`package.json: ${entry} does not exist`);
}

export function openCodeModelNamesSection(models) {
  return (
    "Claude Code model aliases are not OpenCode model IDs. Select a configured chat model only when the user explicitly " +
    "asks for a model or variant; otherwise let the subagent inherit its model. OpenCode accepts " +
    "`providerID/modelID` or `providerID/modelID#variant` in the `subagent` tool's `model` field. " +
    "Look up the ID and variant with the `models` tool; do not guess.\n\n" +
    "- The model sheet is `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`. Add that path to the " +
    "OpenCode configuration's `instructions` array to load role choices; the plugin reads the `session hook` setting directly.\n" +
    `- For role-model skills (${roleSkills(models).map(code).join(", ")}), treat a saved user choice as an explicit ` +
    "instruction only when it identifies a configured model. The `subagent` input has no separate effort field; " +
    "use a listed `#variant` when requested. Omit `model` for `inherit-parent` or `auto`.\n" +
    "- For diverse-model panels, use different available providers only when the user requests those models. " +
    "Otherwise inherit and state that model diversity was not established.\n\n" +
    "Use the `models` command to inspect configured models before writing the sheet."
  );
}

// Vibe's native plugin format needs its manifest at the plugin root, so the
// installer copies this build's manifest and ai.mistral.vibe directory there
// using the overlay declared on the `vibe` profile in installer/lib/harnesses.mjs.
// The build carries the routing hook and one subagent document per Claude agent.
export function validateVibeBuild({ manifest, read, pathExists, readdir }) {
  const layout = harnessById("vibe")?.layout;
  const overlays = layout?.add ?? [];
  const manifestOverlay = overlays.find((entry) => entry.to === "plugin.json");
  const extensionOverlay = overlays.find((entry) => entry.to === "ai.mistral.vibe");
  if (!manifestOverlay || !extensionOverlay) {
    throw new Error("installer/lib/harnesses.mjs: vibe layout must overlay plugin.json and ai.mistral.vibe");
  }
  for (const { from } of overlays) {
    if (!pathExists(`${PLUGIN}/${from}`)) {
      throw new Error(`installer/lib/harnesses.mjs: vibe overlay source ${PLUGIN}/${from} is missing`);
    }
  }
  const at = `${PLUGIN}/${manifestOverlay.from}`;
  if (manifest.name !== "pstack") throw new Error(`${at}: expected pstack name`);
  if (manifest.extensions?.["ai.mistral.vibe"]?.schemaVersion !== 1) {
    throw new Error(`${at}: extensions["ai.mistral.vibe"].schemaVersion must be 1`);
  }
  const extDir = `${PLUGIN}/${extensionOverlay.from}`;
  const hooks = `${extDir}/hooks.toml`;
  if (!pathExists(hooks)) throw new Error(`${at}: ${hooks} is missing`);
  const text = read(hooks);
  if (!text.includes('type = "session_start"')) throw new Error(`${hooks}: expected a session_start hook`);
  if (!text.includes("session-start.sh")) throw new Error(`${hooks}: the hook must run hooks/session-start.sh`);
  const agents = readdir(`${extDir}/agents`).filter((file) => file.endsWith(".toml"));
  const claude = readdir(`${PLUGIN}/agents`).filter((file) => file.endsWith(".md"));
  if (agents.length !== claude.length) {
    throw new Error(
      `${extDir}/agents: ${agents.length} subagent documents for ${claude.length} Claude agents`,
    );
  }
}

export function vibeModelNamesSection(models) {
  return (
    "Claude Code model aliases are not Vibe model aliases. Vibe names a model in a `[[models]]` entry of `config.toml`, " +
    "and `agents.spawn` has no model field: a child runs on the session's model, or on the `active_model` of the agent " +
    "configuration its `config_name` names.\n\n" +
    "- The model sheet is `${VIBE_HOME:-~/.vibe}/pstack-models.md`. Vibe loads no sheet by itself, so reference it from " +
    "`AGENTS.md` in that directory to have it in every session. Before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it.\n` +
    "- Express a role's model as an agent configuration under `${VIBE_HOME:-~/.vibe}/agents/` whose `active_model` names an alias from " +
    "`config.toml`, and pass that configuration's name as `config_name`. There is no per-call model or effort field.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): the strongest model the user chose.\n` +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, so spawn each ` +
    "panel member from a configuration on a different model. If only one model is configured, report that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the sheet. On Vibe, list the aliases in `config.toml` and write only those."
  );
}

const agyScript = "hooks/session-start.sh";
// sh treats the fallback as a comment. cmd suppresses the launch error and
// reaches Git, which adds its bundled sh to PATH on Windows. An explicit Git
// directory keeps a shell alias in the plugin root, even inside a checkout.
// The alias's ! needs cmd's default of delayed expansion off.
const agyUnixCommand = `./${agyScript} agy`;
const agyCommand = `${agyUnixCommand} # 2>NUL || git --git-dir=.git -c alias.pstack-session-start=!sh pstack-session-start ${agyUnixCommand}`;
export const AGY_HOOKS = {
  "pstack-routing": { SessionStart: [{ type: "command", command: agyCommand }] },
};

export function validateAgyManifest(manifest, { claude, read, statOf, checkExecutable = true }) {
  const exclude = harnessById("agy")?.layout?.exclude ?? [];
  if (!exclude.includes("agents")) {
    throw new Error('installer/lib/harnesses.mjs: agy layout must exclude top-level "agents"');
  }
  const at = `${PLUGIN}/.antigravity-plugin/plugin.json`;
  if (manifest.name !== claude.name) throw new Error(`${at}: name "${manifest.name}" != Claude Code manifest name "${claude.name}"`);
  if (manifest.logo && !statOf(manifest.logo)?.isFile()) throw new Error(`${at}: ${manifest.logo} is not a file in the plugin`);
  const hooksFile = `${PLUGIN}/hooks.json`;
  if (!isDeepStrictEqual(JSON.parse(read(hooksFile)), AGY_HOOKS)) {
    throw new Error(`${hooksFile}: expected pstack-routing.SessionStart to run ${agyCommand}`);
  }
  const script = statOf(agyScript);
  if (!script?.isFile()) throw new Error(`${hooksFile}: ${agyScript} is not a file in the plugin`);
  if (checkExecutable && !(script.mode & 0o111)) throw new Error(`${hooksFile}: ${agyScript} is not executable`);
  for (const rel of [manifest.logo, "hooks.json", agyScript].filter(Boolean)) {
    const top = rel.split("/")[0];
    if (exclude.includes(top)) {
      throw new Error(`${at}: required path "${rel}" sits under excluded top-level entry "${top}"`);
    }
  }
}

export function agyModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases do not resolve on Antigravity (`agy`). " +
    "Antigravity's `invoke_subagent` `Model` parameter accepts only the tier values `inherit` (the default, which uses " +
    "the parent session's active model), `flash_lite`, `flash`, and `pro`. It does not accept specific models such as " +
    "Gemini 4 Argon, Carbon, or Neon, nor other model families. Passing `pro`, `flash`, or `flash_lite` routes " +
    "subagents to fixed tier models instead of the parent session's active model.\n\n" +
    "- The model sheet is `~/.gemini/config/pstack-models.md`. It sits behind Antigravity's system protection boundary, " +
    "so outside `/setup-pstack`, do not read or write it directly from agent tools. The plugin's `SessionStart` " +
    "hook reads it and appends any valid role lines to the session context as the user's saved pstack model choices, " +
    "without a reasoning effort, which `invoke_subagent` does not take. Take role overrides from those lines " +
    "(or from `AGENTS.md` / `GEMINI.md` when pasted there). After them the hook names each role whose saved line it " +
    "ignored. Omit `Model` for those roles.\n" +
    `- When no saved role override is present for a role-model skill (${roleSkills(models).map(code).join(", ")}), ` +
    "omit `Model` (equivalent to `inherit`) so subagents run on the parent session's active model. Do not run " +
    "`setup-pstack` just because no sheet is injected, and do not pass `pro`, `flash`, or `flash_lite` unless a " +
    "saved role line or the user explicitly asks for that tier.\n" +
    "- Pass a saved role's tier as `Model` on `invoke_subagent`. For `inherit`, `inherit-parent`, or `auto`, omit `Model`.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}) or strongest model (${tierRoles(models, "strongest")}): ` +
    "omit `Model` (`inherit`) unless the user configured an explicit tier override.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, which ` +
    "`invoke_subagent` cannot provide because it cannot select distinct model families or specific Gemini 4 models. " +
    "Do not fan out across `pro`, `flash`, and `flash_lite` to simulate diversity unless the user configured those " +
    "tiers in the sheet: keep the panel on the parent model (omit `Model`) and report that model diversity was not " +
    "established.\n\n" +
    "`/setup-pstack` prints or updates the sheet when the user asks to configure explicit tier overrides or turn off " +
    "the `SessionStart` hook. Antigravity accepts `flash_lite`; the Copilot sheet checker rejects underscores " +
    "in model IDs and does not apply to Antigravity."
  );
}

export function validateOmpPackage(manifest, { marketplace, pathExists }) {
  const entry = marketplace.plugins?.find((plugin) => plugin.name === "pstack");
  if (manifest.name !== "pstack" || entry?.source !== "./plugins/pstack" || entry.version !== manifest.version) {
    throw new Error("OMP package must match the pstack marketplace entry and version");
  }
  if (!isDeepStrictEqual(manifest.omp?.extensions, ["./omp/index.mjs"])) {
    throw new Error("OMP package must load ./omp/index.mjs");
  }
  for (const path of ["omp/index.mjs", "skills/poteto-mode/SKILL.md", "hooks/session-start-context.md"]) {
    if (!pathExists(`${PLUGIN}/${path}`)) throw new Error(`OMP package missing ${path}`);
  }
}

export function ompModelNamesSection() {
  return (
    "OMP uses its own model selection; without a pstack sheet, use the runtime's defaults. " +
    "The global `~/.omp/pstack-models.md` is shared across OMP profiles; `session hook: off` there disables " +
    "main-session routing while retaining the subagent mapping. Configure models only when the user asks. " +
    "List available chat models with `omp models --kind chat` and inspect the active OMP configuration with " +
    "`omp config`. Ask which available models the user wants for routine, worker and demanding roles. Configure " +
    "OMP's own `modelRoles` and `task.agentModelOverrides` through its configuration interface, preserving unrelated " +
    "settings. Use only models listed by the active installation; do not copy Claude model aliases into OMP. " +
    "If the available agent roster cannot select distinct models for a requested panel, report that limitation."
  );
}

export function dshModelNamesSection(models) {
  return (
    "DSH selects providers, models, and reasoning efforts through its current deployment. " +
    "Do not pass Claude Code model aliases to DSH or use the Pi/Copilot mapping merely because the parent model comes from that provider. " +
    "Use `list_subagent_models` when exposed: first list providers, then models for a provider, then efforts for the exact provider/model pair. " +
    "Without that tool, use the deployment's model settings or omit unsupported selectors. Pass `provider`, `model`, and " +
    "`reasoning_effort` only when the live delegation schema accepts them; omit all selectors to use its documented defaults.\n\n" +
    `Roles used by ${roleSkills(models).map(code).join(", ")} are prompt responsibilities, not DSH model IDs or built-in agent types. ` +
    `Diverse-model panels (${panelSkills(models)}) require distinct available model families; report when that is unavailable. ` +
    "Do not manufacture diversity by relabeling the same model.\n\n" +
    "This skills-only integration has no automatic per-role sheet reader. `setup-pstack` uses the " +
    "native delegation defaults, as its Other runtimes table describes."
  );
}

export function validateKimiManifest(manifest, { pathExists }) {
  if (manifest.name !== "pstack") throw new Error("kimi.plugin.json: expected pstack name");
  if (manifest.skills !== "./plugins/pstack/skills" || !pathExists("plugins/pstack/skills/poteto-mode/SKILL.md")) {
    throw new Error("kimi.plugin.json: skills must point to the packaged skill tree");
  }
  if (manifest.systemPromptPath !== "./plugins/pstack/hooks/kimi-instructions.md" || !pathExists("plugins/pstack/hooks/kimi-instructions.md")) {
    throw new Error("kimi.plugin.json: systemPromptPath must point to the packaged instructions");
  }
}

export function kimiModelNamesSection(models) {
  return "Skills name Claude model aliases; do not assume they are available on Kimi. Use only models advertised by the current `Agent` tool; " +
    "if it has no `model` parameter, omit `model`. Omitting it uses the configured subagent default when present, otherwise the parent's model. " +
    "Kimi does not expose a per-call effort parameter.\n\n" +
    "Read `<KIMI_CODE_HOME>/pstack-models.md` before a skill that needs a role model (" + roleSkills(models).map(code).join(", ") + "). " +
    "KIMI_CODE_HOME defaults to `~/.kimi-code`. If the sheet is absent, omit `model`. " +
    "For diverse-model panels, use available distinct models and report if diversity is unavailable. " +
    "`setup-pstack` writes the model choices; `inherit-parent` and `auto` both omit `model`.";
}

// Grok discovers the common skills and the Grok-only routing skill through
// its native manifest. Validate both paths and the routing skill's metadata.
export function validateGrokPlugin(manifest, { pathExists, agentSkills }) {
  if (manifest.name !== "pstack" || !isDeepStrictEqual(manifest.skills, ["./skills", "./grok/skills"])) {
    throw new Error("Grok manifest must name pstack and list both skill directories");
  }
  for (const path of ["skills/poteto-mode/SKILL.md", "grok/skills/pstack-routing/SKILL.md"]) {
    if (!pathExists(`${PLUGIN}/${path}`)) throw new Error(`Grok plugin missing ${path}`);
  }
  agentSkills(`${PLUGIN}/grok/skills`);
}

export function grokModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Grok Build's available models depend on " +
    "the user's configuration; do not pass a Claude alias as a Grok model.\n\n" +
    "- The model sheet is `${GROK_HOME:-~/.grok}/pstack-models.md`. Before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it. With no sheet, use the runtime default; run \`setup-pstack\` only when the user asks to configure roles.\n` +
    "- The `spawn_subagent` tool says to omit `model` unless the user explicitly requests one. It has no effort parameter; " +
    "when it cannot apply a sheet choice, report that limitation instead of claiming model diversity.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): the strongest model the user chose.\n` +
    `- Diverse-model panels (${panelSkills(models)}) require distinct models. ` +
    "Report when the available dispatch cannot provide that diversity.\n\n" +
    "`/setup-pstack` writes the sheet. Choose only models the session exposes."
  );
}

// The command hooks of a hooks file in the shared schema, whatever their event.
const commandHooks = (text) =>
  Object.values(JSON.parse(text).hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks ?? [])
    .filter((hook) => hook.type === "command");

const onEveryCommand = (field) => (text) => {
  const hooks = commandHooks(text);
  if (!hooks.length) return ["has no command hook"];
  return hooks.filter((hook) => typeof hook[field] !== "string" || !hook[field].trim()).map((hook) => `has no ${field} for: ${hook.command}`);
};

const startsPowerShell = (hook) => Array.isArray(hook.command) && /^powershell(?:\.exe)?$/i.test(hook.command[0]);

// Vibe's hooks.toml, parsed: its session_start hooks.
const sessionStartHooks = (source) => (Array.isArray(source.hooks) ? source.hooks : []).filter((hook) => hook.type === "session_start");
// `set <name> "\" ; <PowerShell> ; exit $LASTEXITCODE # \"" ; <sh> # >NUL 2>NUL & <cmd.exe>`:
// the shape the hooks.toml comment explains. sh reads the PowerShell half inside
// double quotes, so the half holds no quote, backslash, backtick, `$(`, or `${`.
// cmd.exe reads the PowerShell half outside any quote, so it holds no `&`,
// `|`, `<`, `>`, `^`, or `%`. The sh half's quotes pair up, and outside them
// it holds none of those either.
const POWERSHELL_POLYGLOT = /^set \w+ "\\" ; (?:[^"\\`$&|<>^%]|\$(?![({]))+ ; exit \$LASTEXITCODE # \\"" ; (?:[^"#&|<>^%]|"[^"]*")+ # >NUL 2>NUL & \S/;

// The ways a session hook can run on Windows. Each checks the row's hook
// source, as text, and returns what the declared form lacks there.
export const WINDOWS_HOOK_FORMS = {
  // A per-OS command beside `command` in a hooks file (Codex).
  commandWindows: onEveryCommand("commandWindows"),
  // The string GitHub Copilot runs on Windows in place of `command`.
  powershell: onEveryCommand("powershell"),
  // A second hook whose argv starts PowerShell with no shell between (Muse).
  "powershell-argv": (text) => {
    const hooks = JSON.parse(text).capabilities?.hooks ?? [];
    return hooks.some(startsPowerShell) ? [] : ["has no hook whose argv starts powershell.exe"];
  },
  // One command that sh runs and cmd.exe falls through to its own half of (Antigravity).
  polyglot: (text) => {
    const commands = Object.values(JSON.parse(text)).flatMap((group) => Object.values(group).flat()).map((hook) => hook.command);
    if (!commands.length) return ["has no command hook"];
    return commands.filter((command) => !/ # 2>NUL \|\| \S/.test(command ?? "")).map((command) => `has no cmd.exe half after "# 2>NUL ||" in: ${command}`);
  },
  // One command that PowerShell runs the first half of and exits, that sh
  // runs the second half of, past a string PowerShell closes sooner, and that
  // cmd.exe falls through to its own third of (Vibe).
  "powershell-polyglot": (text) => {
    const commands = sessionStartHooks(Bun.TOML.parse(text)).map((hook) => hook.command);
    if (!commands.length) return ["has no session_start hook"];
    return commands
      .filter((command) => !POWERSHELL_POLYGLOT.test(command ?? ""))
      .map((command) => `has no PowerShell half free of sh expansions and cmd.exe operators that exits before the sh half, then a cmd.exe half after "# >NUL 2>NUL &", in: ${command}`);
  },
  // JavaScript or TypeScript the runtime loads in its own process, so no OS shell runs it.
  module: (_, { file }) => (/\.(?:[cm]?js|ts)$/.test(file) ? [] : ["is not a JavaScript or TypeScript module"]),
  // No hook at all: the routing instruction reaches the runtime another way.
  none: () => [],
  // A hook with no Windows form, where nothing here establishes what the runtime does with it on Windows.
  unknown: (text) => (/commandWindows|powershell|2>NUL/i.test(text) ? ["carries a Windows form, so its Windows hook is no longer unknown"] : []),
};

// The SessionStart command each form gives Windows to run, from the parsed
// hook source: a string for a shell form, an argv for Muse. A `module` hook
// runs in the runtime's process, and `none` and `unknown` have no command.
const WINDOWS_STARTS = {
  commandWindows: (source) => source.hooks?.SessionStart?.[0]?.hooks?.[0]?.commandWindows,
  powershell: (source) => source.hooks?.SessionStart?.[0]?.hooks?.[0]?.powershell,
  "powershell-argv": (source) => source.capabilities?.hooks?.find(startsPowerShell)?.command,
  polyglot: (source) => Object.values(source).find((group) => group?.SessionStart)?.SessionStart[0]?.command,
  "powershell-polyglot": (source) => sessionStartHooks(source)[0]?.command,
};
export const WINDOWS_COMMAND_FORMS = Object.keys(WINDOWS_STARTS);

// A hook source as its runtime reads it: TOML for Vibe's hooks.toml, JSON for the rest.
const parseHookSource = (file, text) => (file.endsWith(".toml") ? Bun.TOML.parse(text) : JSON.parse(text));

// The SessionStart command `subject`'s declared Windows form runs, read from
// the file the row names. The obligation check and the Windows hook tests both
// read it here, so a source they disagree on cannot pass one and fail the other.
export function windowsSessionStart(subject, read) {
  const { form, file } = subject.windowsHook;
  if (!Object.hasOwn(WINDOWS_STARTS, form)) throw new Error(`${subject.name} declares windowsHook form "${form}", which has no command to run`);
  const command = WINDOWS_STARTS[form](parseHookSource(file, read(`${PLUGIN}/${file}`)));
  const words = [command].flat();
  if (!words.length || words.some((word) => typeof word !== "string" || !word.trim())) {
    throw new Error(`${PLUGIN}/${file} has no SessionStart command for the "${form}" form`);
  }
  return command;
}

const reason = (value) => typeof value === "string" && value.trim() !== "";

// What a session hook does with `session hook: off` in the sheet, as the test
// names say it. Off always drops the mandate. A hook that injects the sheet's
// role lines keeps them with it off, so `silent` and `drops-mandate` are for
// hooks that take nothing from the sheet; tests/session-hook-off.mjs checks
// that, and each form, against the hook itself.
export const SESSION_HOOK_OFF_FORMS = {
  "keeps-roles": "drops only the mandate and keeps the sheet note and role lines",
  silent: "injects nothing",
  "drops-mandate": "drops the mandate and keeps the rest of what it injects",
  none: "has no hook to turn off",
};

// The answers a row gives to whether a session can wake itself after the
// turn ends, each with the words of a mapping row that count as giving it. An
// able answer quotes words saying the wake-up returns to the session; unable
// and unknown quote words counting the session as unable, so a runtime that
// nothing establishes is held to the safe answer.
export const WAKE_UP_ANSWERS = {
  able: /\bas able to wake itself\b|\breturns to the chat\b|\bschedules its own wake-up\b/,
  unable: /\bas unable\b/,
  unknown: /\bas unable\b/,
};

// Bounded wake-up capability verdict table rendered into mappings that opt in
// via `stampWakeUp: true`, keeping the structured per-client facts owned once
// in tools/runtimes.mjs.
export function renderWakeUpVerdicts(runtime) {
  const verdict = (answer) => (answer === "able" ? "able (conditional)" : answer === "unknown" ? "unknown (treat as unable)" : "unable");
  const rows = runtime.wakeUp.map(
    (entry) => `| ${entry.when} | ${verdict(entry.answer)} | ${entry.condition} *(evidence: ${entry.evidence})* |`,
  );
  return [
    "Stamped from `tools/runtimes.mjs` (edit there, rerun `tools/generate.mjs`). Unknown or unverified client modes count as unable to wake themselves after the turn ends; run active-turn work only.",
    "",
    "| Client / session | Wake-up verdict | Conditions and evidence |",
    "| --- | --- | --- |",
    ...rows,
  ].join("\n");
}
// The line a row states its answer on names the `loop` skill or ScheduleWakeup.
const WAKE_UP_ROW = /`\/?loop`|ScheduleWakeup/;

// A path in a repository-root manifest, made relative to the plugin root.
const fromRepoRoot = (file) => posix.relative(PLUGIN, file);

// The files, relative to the plugin root, that `subject`'s runtime loads a
// hook from, by its `hooks` or `hookSources` reader. Undefined when the
// manifest does not parse or lacks what the reader looks for: the packaging
// check reports that, once.
function hookSourcesOf(subject, read) {
  try {
    const manifest = subject.manifest === undefined ? undefined : JSON.parse(read(subject.manifest));
    const files = (subject.hooks ?? subject.hookSources)(manifest);
    return files.filter((file) => typeof file === "string").map((file) => file.replace(/^\.\//, ""));
  } catch {
    return undefined;
  }
}

// What `subject` (a RUNTIMES row or CLAUDE_CODE) leaves out of its declared
// obligations, or declares that the tree does not carry. `read` returns a
// repo-relative file's text and `exists` says whether one is there.
export function obligationFaults(subject, { read, exists }) {
  const faults = [];
  const fail = (field, message) => faults.push(`${subject.name}: ${field} ${message}`);

  if (typeof subject.id !== "string" || !/^[a-z0-9-]+$/.test(subject.id)) {
    fail("id", "must be a lowercase slug (letters, digits, hyphens)");
  }
  if (typeof subject.install !== "string" || !harnessById(subject.install)) {
    fail("install", `must name a profile id in installer/lib/harnesses.mjs (got "${subject.install}")`);
  }

  const hook = subject.windowsHook;
  if (!hook || !Object.hasOwn(WINDOWS_HOOK_FORMS, hook.form ?? "")) {
    fail("windowsHook", `must declare a form, one of ${Object.keys(WINDOWS_HOOK_FORMS).join(", ")}`);
  } else {
    if (["none", "unknown"].includes(hook.form) && !reason(hook.why)) fail("windowsHook", `form "${hook.form}" needs a why`);
    if (hook.form === "none") {
      if (hook.file !== undefined) fail("windowsHook", 'form "none" names no file, since there is no hook');
    } else if (typeof hook.file !== "string") {
      fail("windowsHook", `form "${hook.form}" needs the file that holds the hook`);
    } else {
      const file = `${PLUGIN}/${hook.file}`;
      if (!exists(file)) fail("windowsHook", `names ${file}, which does not exist`);
      else {
        const lacks = WINDOWS_HOOK_FORMS[hook.form](read(file), hook);
        for (const lack of lacks) fail("windowsHook", `declares "${hook.form}", but ${file} ${lack}`);
        if (!lacks.length && WINDOWS_COMMAND_FORMS.includes(hook.form)) {
          try {
            windowsSessionStart(subject, read);
          } catch (error) {
            fail("windowsHook", `declares "${hook.form}", but ${error.message}`);
          }
        }
      }
    }
    // The declared file is one the runtime loads a hook from, and "none" is
    // declared only where it loads none.
    if (typeof (subject.hooks ?? subject.hookSources) !== "function") {
      fail("hookSources", `must list the files ${subject.name} loads a hook from, or [] for none`);
    } else {
      const sources = hookSourcesOf(subject, read);
      if (sources && hook.form === "none" && sources.length) {
        fail("windowsHook", `declares "none", but ${subject.name} loads a hook from ${sources.join(", ")}`);
      } else if (sources && typeof hook.file === "string" && !sources.includes(hook.file)) {
        fail("windowsHook", `names ${hook.file}, not a hook source of ${subject.name} (${sources.join(", ") || "it loads none"})`);
      }
    }
  }

  const readers = subject.sheetReaders;
  if (Array.isArray(readers) ? !readers.length : !reason(readers?.none)) {
    fail("sheetReaders", "must list each file that reads pstack-models.md, or give { none: <why> }");
  } else if (Array.isArray(readers)) {
    for (const reader of readers) {
      const at = `reader ${reader.file}`;
      if (typeof reader.file !== "string" || !exists(reader.file)) {
        fail("sheetReaders", `${at} does not exist`);
        continue;
      }
      const text = read(reader.file);
      for (const helper of reader.through ?? []) {
        if (!exists(helper)) fail("sheetReaders", `${at} reads through ${helper}, which does not exist`);
        else if (!text.includes(helper.split("/").at(-1))) fail("sheetReaders", `${at} never names ${helper.split("/").at(-1)}`);
      }
      if ((reader.cases === undefined) === (reader.exempt === undefined)) {
        fail("sheetReaders", `${at} needs either cases, the test file that runs sheetCases against it, or an exempt reason`);
      }
      if (reader.exempt !== undefined && !reason(reader.exempt)) fail("sheetReaders", `${at} has an empty exempt reason`);
      for (const tests of [reader.cases, reader.windowsCases]) {
        if (tests !== undefined && !exists(tests)) fail("sheetReaders", `${at} names ${tests}, which does not exist`);
      }
    }
  }

  const reflect = subject.reflect;
  if (!reflect || (reflect.unknown === undefined) === (reflect.folder === undefined)) {
    fail("reflect", "must declare { folder, stated }, or { unknown: <why> }");
  } else if (reflect.unknown !== undefined) {
    if (!reason(reflect.unknown)) fail("reflect", "has an empty unknown reason");
  } else {
    const doc = reflect.doc ?? subject.tools;
    if (!reason(reflect.stated) || !reflect.stated.includes(reflect.folder)) fail("reflect", `stated must quote the words of ${doc} that name ${reflect.folder}`);
    else if (!exists(doc) || !read(doc).includes(reflect.stated)) fail("reflect", `${doc} does not say "${reflect.stated}"`);
    else if (reflect.doc === undefined && !read(doc).split("\n").some((line) => line.startsWith("| `reflect` |")))
      fail("reflect", `declares a folder, but ${doc} has no reflect row: declare { unknown: <why> } until it has one`);
  }

  const off = subject.sessionHookOff;
  if (!off || !Object.hasOwn(SESSION_HOOK_OFF_FORMS, off.form ?? "")) {
    fail("sessionHookOff", `must declare a form, one of ${Object.keys(SESSION_HOOK_OFF_FORMS).join(", ")}`);
  } else if (off.form === "none") {
    if (!reason(off.why)) fail("sessionHookOff", 'form "none" needs a why');
    if (off.cases !== undefined || off.windowsCases !== undefined) fail("sessionHookOff", 'form "none" names no cases, since there is no hook to run');
    if (hook && hook.form !== "none") fail("sessionHookOff", `declares "none", but windowsHook declares a "${hook.form}" hook`);
  } else {
    if (hook?.form === "none") fail("sessionHookOff", `declares "${off.form}", but windowsHook declares no hook`);
    if (!reason(off.cases)) fail("sessionHookOff", `form "${off.form}" needs cases, the test file whose sessionHookOffCases call proves it`);
    // Windows runs a command form's hook through another script or launcher,
    // so its cases run there too. A row with no valid windowsHook has that fault already.
    const windows = WINDOWS_COMMAND_FORMS.includes(hook?.form);
    if (windows && !reason(off.windowsCases)) fail("sessionHookOff", `needs windowsCases, since Windows runs its "${hook.form}" hook another way`);
    if (windows && reason(off.windowsCases) && off.windowsCases === off.cases) {
      fail("sessionHookOff", "names one file as both cases and windowsCases, so one set of cases stands for two commands");
    }
    if (!windows && Object.hasOwn(WINDOWS_HOOK_FORMS, hook?.form ?? "") && off.windowsCases !== undefined) {
      fail("sessionHookOff", `names windowsCases, but windowsHook "${hook.form}" gives Windows no command of its own`);
    }
    for (const tests of [off.cases, off.windowsCases]) {
      if (typeof tests === "string" && !exists(tests)) fail("sessionHookOff", `names ${tests}, which does not exist`);
    }
  }

  const wake = subject.wakeUp;
  if (!Array.isArray(wake) || !wake.length) {
    fail("wakeUp", `must list { when, answer, stated } for each kind of session, with answer one of ${Object.keys(WAKE_UP_ANSWERS).join(", ")}`);
  } else {
    for (const entry of wake) {
      if (entry === null || typeof entry !== "object") {
        fail("wakeUp", "has an entry that is not { when, answer, stated }");
        continue;
      }
      const at = `(${entry.when})`;
      if (!reason(entry.when)) fail("wakeUp", "has an entry with no when");
      if (!Object.hasOwn(WAKE_UP_ANSWERS, entry.answer ?? "")) {
        fail("wakeUp", `${at} answer must be one of ${Object.keys(WAKE_UP_ANSWERS).join(", ")}`);
        continue;
      }
      if (entry.answer === "unknown" ? !reason(entry.why) : entry.why !== undefined) fail("wakeUp", `${at} needs a why when, and only when, its answer is unknown`);
      if (subject.stampWakeUp && (!reason(entry.condition) || !reason(entry.evidence))) {
        fail("wakeUp", `${at} must declare condition and evidence when stampWakeUp is enabled`);
      }
      // A row states its answer in its own mapping. Only Claude Code, which has
      // none, names the file that states it.
      if (subject.tools !== undefined && entry.doc !== undefined) fail("wakeUp", `${at} names doc ${entry.doc}, but its answer belongs in ${subject.tools}`);
      const doc = subject.tools ?? entry.doc;
      const counted = entry.answer === "able" ? "able" : "unable";
      if (!reason(entry.stated) || !WAKE_UP_ANSWERS[entry.answer].test(entry.stated)) {
        fail("wakeUp", `${at} stated must quote the words of ${doc} that count the session as ${counted}`);
      } else if (typeof doc !== "string" || !exists(doc)) {
        fail("wakeUp", `${at} names ${doc}, which does not exist`);
      } else {
        const lines = read(doc).split("\n").filter((each) => each.includes(entry.stated));
        if (!lines.length) fail("wakeUp", `${at} ${doc} does not say "${entry.stated}"`);
        else if (!lines.some((each) => WAKE_UP_ROW.test(each))) fail("wakeUp", `${at} ${doc} says "${entry.stated}" outside a row that names \`loop\` or ScheduleWakeup`);
      }
    }
  }
  return faults;
}

export const OBLIGED = [CLAUDE_CODE, ...RUNTIMES];

const englishList = (items, conj = "and") =>
  items.length <= 1 ? (items[0] ?? "") : items.length === 2 ? `${items[0]} ${conj} ${items[1]}` : `${items.slice(0, -1).join(", ")}, ${conj} ${items.at(-1)}`;

// Derived prose sentences stamped into README.md, setup-pstack, and the
// override sheet so adding a harness cannot leave a runtime list behind.
export function autoRoutingRuntimesSentence() {
  const names = OBLIGED.filter((r) => ["hook", "module", "prompt"].includes(r.routing)).map((r) => r.name);
  return `pstack provides automatic routing on ${englishList(names)}.`;
}

export function sessionHookRuntimesSentence() {
  const plugins = OBLIGED.filter((r) => r.sessionHookOff.form !== "none" && r.id !== "pi").map((r) => r.name);
  return `The \`session hook\` line applies to the ${englishList(plugins)} plugins and to the pstack Pi extension.`;
}

export function envOptOutPhrase(conj = "and") {
  const always = OBLIGED.filter((r) => r.envOptOut === "always").map((r) => r.name);
  const forwarded = OBLIGED.filter((r) => r.envOptOut === "if-forwarded").map((r) => r.name);
  return `on ${englishList(always, conj)}, ${conj} on ${englishList(forwarded, conj)} when the runtime passes the variable to its hooks`;
}

export function envOptOutSheetOnlyClause() {
  const blocked = OBLIGED.filter((r) => r.envOptOut === "blocked").map((r) => r.name);
  const sheetOnly = OBLIGED.filter((r) => r.envOptOut === "sheet-only").map((r) => r.name);
  return `${englishList(blocked)} passes its hooks a fixed set of variables, and the ${englishList(sheetOnly)} plugins read only the sheet`;
}

export function envOptOutSheetSentence() {
  return `Setting \`PSTACK_SESSION_HOOK=off\` in the environment also keeps the hook off ${envOptOutPhrase()}; ${envOptOutSheetOnlyClause()}.`;
}

export const runtimeById = (id) => OBLIGED.find((subject) => subject.id === id);

// Registry-wide invariants across OBLIGED and installer/lib/harnesses.mjs:
// every runtime has a unique stable id, and every installer profile is linked
// by at least one runtime row so neither registry drifts silently.
export function registryFaults(subjects = OBLIGED, profiles = HARNESSES) {
  const faults = [];
  const seen = new Set();
  const linked = new Set();
  for (const subject of subjects) {
    if (seen.has(subject.id)) faults.push(`duplicate runtime id "${subject.id}"`);
    seen.add(subject.id);
    if (typeof subject.install === "string") linked.add(subject.install);
  }
  for (const profile of profiles) {
    if (!linked.has(profile.id)) {
      faults.push(`installer profile "${profile.id}" is not linked by any runtime row in tools/runtimes.mjs`);
    }
  }
  return faults;
}

// Each fact a row declares unknown instead of guessing, as "<runtime>: <field>: <why>",
// or "<runtime>: wakeUp: <when>: <why>" for a kind of session.
export const declaredUnknowns = () =>
  OBLIGED.flatMap((subject) => [
    ...(subject.windowsHook?.form === "unknown" ? [`${subject.name}: windowsHook: ${subject.windowsHook.why}`] : []),
    ...(subject.reflect?.unknown !== undefined ? [`${subject.name}: reflect: ${subject.reflect.unknown}`] : []),
    ...(subject.wakeUp ?? []).filter((entry) => entry.answer === "unknown").map((entry) => `${subject.name}: wakeUp: ${entry.when}: ${entry.why}`),
  ]);

// The runtimes that declare `tests` as a file proving what `session hook: off`
// does, as `cases` or, on Windows, as `windowsCases`.
export const sessionHookOffIn = (tests) =>
  OBLIGED.filter(({ sessionHookOff: off }) => off?.cases === tests || off?.windowsCases === tests).map((subject) => subject.name);

// The (runtime, reader) pairs that declare `tests` as the file running
// sheetCases against them, as `cases` or, on Windows, as `windowsCases`.
export const sheetReadersIn = (tests) =>
  OBLIGED.flatMap((subject) =>
    (Array.isArray(subject.sheetReaders) ? subject.sheetReaders : [])
      .filter((reader) => reader.cases === tests || reader.windowsCases === tests)
      .map((reader) => ({ runtime: subject.name, file: reader.file })),
  );
