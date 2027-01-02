import { isDeepStrictEqual } from "node:util";
import { code, PLUGIN } from "../plugin.mjs";
import { OFF_CASES, panelSkills, READ_SHEET_SH, roleSkills, SESSION_START_PS1, SESSION_START_SH, tierRoles, WINDOWS_OFF_CASES } from "./shared.mjs";

// Kept local because tools/ runs standalone in sync fixtures without installer/.
const isCanonicalRelPath = (entry) =>
  typeof entry === "string" &&
  entry !== "" &&
  !entry.startsWith("/") &&
  !entry.endsWith("/") &&
  !entry.includes("\\") &&
  entry.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");

function assertCanonicalExclude(exclude = []) {
  for (const entry of exclude) {
    if (!isCanonicalRelPath(entry)) {
      throw new Error(`exclude entry "${entry}" must be a canonical POSIX relative path`);
    }
  }
}

const agyScript = "hooks/session-start.sh";
const agyWindowsScript = "hooks/session-start.ps1";
// sh treats the fallback as a comment. cmd suppresses the launch error and
// runs session-start.ps1 through Windows PowerShell by its full path, so
// Windows sessions need neither Git nor sh on PATH. Windows PowerShell exits
// 0xFFFD0000 when the -File script is missing, which reads as 0 to a caller
// that keeps only the low byte, so `|| exit 1` follows it.
const agyUnixCommand = `./${agyScript} agy`;
const agyCommand = `${agyUnixCommand} # 2>NUL || "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File hooks\\session-start.ps1 agy || exit 1`;
export const AGY_HOOKS = {
  "pstack-routing": { SessionStart: [{ type: "command", command: agyCommand }] },
};

export function validateAgyManifest(manifest, { claude, read, statOf, checkExecutable = true, exclude = [] }) {
  assertCanonicalExclude(exclude);
  for (const required of ["agents", "hooks/hooks.json"]) {
    if (!exclude.includes(required)) {
      throw new Error(`installer/lib/harnesses.mjs: agy layout must exclude "${required}"`);
    }
  }
  const at = `${PLUGIN}/.antigravity-plugin/plugin.json`;
  if (manifest.name !== claude.name) throw new Error(`${at}: name "${manifest.name}" != Claude Code manifest name "${claude.name}"`);
  if (manifest.logo) {
    if (!isCanonicalRelPath(manifest.logo)) {
      throw new Error(`${at}: logo "${manifest.logo}" must be a canonical POSIX relative path`);
    }
    if (!statOf(manifest.logo)?.isFile()) throw new Error(`${at}: ${manifest.logo} is not a file in the plugin`);
  }
  const hooksFile = `${PLUGIN}/hooks.json`;
  if (!isDeepStrictEqual(JSON.parse(read(hooksFile)), AGY_HOOKS)) {
    throw new Error(`${hooksFile}: expected pstack-routing.SessionStart to run ${agyCommand}`);
  }
  const script = statOf(agyScript);
  if (!script?.isFile()) throw new Error(`${hooksFile}: ${agyScript} is not a file in the plugin`);
  if (checkExecutable && !(script.mode & 0o111)) throw new Error(`${hooksFile}: ${agyScript} is not executable`);
  if (!statOf(agyWindowsScript)?.isFile()) throw new Error(`${hooksFile}: ${agyWindowsScript} is not a file in the plugin`);
  for (const rel of [manifest.logo, "hooks.json", agyScript, agyWindowsScript].filter(Boolean)) {
    const matched = exclude.find((ex) => rel === ex || rel.startsWith(`${ex}/`));
    if (matched) {
      throw new Error(`${at}: required path "${rel}" is excluded by "${matched}"`);
    }
  }
}

export function agyModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases do not resolve on Antigravity (`agy`). " +
    "Antigravity's `invoke_subagent` `Model` parameter accepts the tier values `inherit` (the default, which uses " +
    "the parent session's active model), `flash_lite`, `flash`, and `pro`, plus any specific model display names " +
    "declared in the session's `invoke_subagent` `Model` enum (such as `Gemini Neon (High)`, `Gemini Carbon (Medium)`, " +
    "`Orchestrator (Neon)`, or third-party models when enabled on the account). Passing a specific model name or fixed " +
    "tier (`pro`, `flash`, `flash_lite`) routes subagents to that model instead of the parent session's active model. " +
    "A tier picks whichever model Antigravity assigns to it, which need not be the parent's model and can differ by " +
    "account or release. Where the enum lists display names, pass one to choose a model.\n\n" +
    "- The model sheet is `~/.gemini/config/pstack-models.md`. It sits behind Antigravity's system protection boundary, " +
    "so outside `/setup-pstack`, do not read or write it directly from agent tools. The plugin's `SessionStart` " +
    "hook reads it and appends any valid role lines (tiers, pstack aliases, and `Gemini`, `Claude`, `GPT-*`, or " +
    "`Orchestrator (...)` display names) to the session context as the user's saved pstack model choices, dropping any " +
    "trailing `@<level>` effort suffix because `invoke_subagent` takes no separate effort parameter (thinking level is " +
    "part of the display name when offered). Take role overrides from those lines (or from `AGENTS.md` / `GEMINI.md` " +
    "when pasted there, including any `Model` enum display name from another family that the hook does not forward). " +
    "After them the hook names each role whose saved line it ignored. Omit `Model` for those roles.\n" +
    `- When no saved role override is present for a role-model skill (${roleSkills(models).map(code).join(", ")}), ` +
    "omit `Model` (equivalent to `inherit`) so subagents run on the parent session's active model. Do not run " +
    "`setup-pstack` just because no sheet is injected, and do not pass a specific model or tier (`pro`, `flash`, or " +
    "`flash_lite`) unless a saved role line or the user explicitly asks for it.\n" +
    "- Pass each saved role value as `Model` on `invoke_subagent` when it is in `invoke_subagent`'s `Model` enum for " +
    "this session. For `inherit`, `inherit-parent`, or `auto`, omit `Model`. If a saved value is not in " +
    "`invoke_subagent`'s `Model` enum in this session, omit `Model` and tell the user that their saved choice is not " +
    "available in this session.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}) or strongest model (${tierRoles(models, "strongest")}): ` +
    "omit `Model` (`inherit`) unless the user configured an explicit override.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity. ` +
    "When the user has configured a panel list in the sheet, pass each entry that is in `invoke_subagent`'s `Model` " +
    "enum (omitting `Model` for `inherit`, `inherit-parent`, or `auto`). Do not fan out across `pro`, `flash`, and " +
    "`flash_lite` to simulate diversity, and do not invent model choices; when no panel list is configured in the " +
    "sheet, keep the panel on the parent model (omit `Model`) and report that model diversity was not established. " +
    "When a panel runs only models from one family (for example, all Gemini models), report that cross-family " +
    "diversity was not established.\n\n" +
    "`/setup-pstack` prints or updates the sheet when the user asks to configure explicit model or tier overrides or " +
    "turn off the `SessionStart` hook. Antigravity accepts `flash_lite` and exact display names from " +
    "`invoke_subagent`'s `Model` enum; the Copilot sheet checker rejects underscores, spaces, uppercase letters, and " +
    "parentheses in model IDs and does not apply to Antigravity."
  );
}

export default {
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
    },
    {
      file: SESSION_START_PS1,
      cases: "tests/session-hook-windows.test.mjs",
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
  configureInstall(profile) {
    return {
      validate: ({ manifest, claude, read, statOf, checkExecutable }) =>
        validateAgyManifest(manifest, { claude, read, statOf, checkExecutable, exclude: profile?.layout?.exclude }),
    };
  },
  hookSources: () => ["hooks.json"],
  mandate: "hooks/session-start-agy.md",
};
