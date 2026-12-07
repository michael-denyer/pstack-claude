import { PLUGIN } from "../plugin.mjs";
import {
  OFF_CASES,
  READ_SHEET_SH,
  SESSION_START_PS1,
  SESSION_START_SH,
  SESSION_START_STATUS,
  SHEET_AWK,
  tierExamples,
  tierModelNamesSection,
  WINDOWS_OFF_CASES,
} from "./shared.mjs";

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
  if (!pathExists(`${PLUGIN}/models.json`)) throw new Error(`${at}: hooks/session-start.ps1 reads models.json, which is not in the plugin`);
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

export default {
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
};
