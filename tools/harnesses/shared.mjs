// Shared constants and model-section helpers used by per-harness adapters under
// tools/harnesses/.
import { posix } from "node:path";
import { code, codeList, PLUGIN, SKILLS } from "../plugin.mjs";

export const SESSION_START_SH = `${PLUGIN}/hooks/session-start.sh`;
export const SESSION_START_PS1 = `${PLUGIN}/hooks/session-start.ps1`;
export const READ_SHEET_SH = `${SKILLS}/setup-pstack/scripts/read-sheet.sh`;
export const SHEET_AWK = `${SKILLS}/setup-pstack/scripts/sheet.awk`;
export const MODEL_SHEET_JS = `${PLUGIN}/lib/model-sheet.mjs`;
export const OFF_CASES = "tests/session-hook-off.test.mjs";
export const WINDOWS_OFF_CASES = "tests/session-hook-windows.test.mjs";

// The SessionStart hook's statusMessage. Codex titles the hook with it in
// its review list, and every runtime that reads it shows it while the hook
// runs, so users can tell the hook is pstack's.
export const SESSION_START_STATUS = "Loading pstack routing";

// A path in a repository-root manifest, made relative to the plugin root.
export const fromRepoRoot = (file) => posix.relative(PLUGIN, file);

// Codex and Muse have no Claude aliases, so each block gives a model per tier.
export function tierExamples(label) {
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

// The roles on one tier, as a backticked list.
export const tierRoles = (models, tier) =>
  models.roles
    .filter((r) => r.tier === tier)
    .map((r) => code(r.role))
    .join(", ");

export const panelSkills = (models) =>
  codeList([...new Set(models.roles.filter((r) => r.tier === "panel").map((r) => r.skill))]);

// The skills that dispatch on role models.
export const roleSkills = (models) => [...new Set(models.roles.map((r) => r.skill))].sort();

// The Model names section of a runtime whose models.json block gives a model
// per tier. `panel` follows "A good default panel", `dispatch` is an optional
// paragraph before the closing line, and `ids` names what the sheet lists.
export function tierModelNamesSection(models, { label, block, worker, panel, dispatch, ids }) {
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
