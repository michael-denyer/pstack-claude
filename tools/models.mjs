// The model policy in plugins/pstack/models.json: its checks, and the text the
// generator stamps from it.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { code, codeList, isObject, PLUGIN, SKILLS } from "./plugin.mjs";
import { envOptOutSheetSentence, RUNTIMES } from "./runtimes.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

// A role's "models" names a tier (default, strongest, worker, panel) or lists slugs.
// A tier resolves to its models and stays on the role as `tier`, so moving a
// tier is one edit and the Codex mapping can follow the same keys.
export function resolveModels(models) {
  return {
    ...models,
    roles: models.roles.map((r) =>
      typeof r.models === "string" ? { ...r, tier: r.models, models: [models.tiers[r.models]].flat() } : r,
    ),
  };
}

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const TIERS = ["default", "strongest", "worker", "panel"];

// Check models.json's shape and resolve its tiers, throwing with the offending
// role, tier, or slug named. Parse fails naming the document or entry when the
// root or a roles entry is missing or not an object, so a typo cannot throw a
// bare TypeError mid-load.
// `skillExists(skill)` reports whether a role's skill directory carries a
// SKILL.md.
export function parseModels(raw, skillExists) {
  const fail = (message) => {
    throw new Error(`models.json: ${message}`);
  };
  const unique = (list, owner) => {
    const seen = new Set();
    for (const item of list) {
      if (seen.has(item)) fail(`${owner} lists "${item}" twice`);
      seen.add(item);
    }
  };
  // A typo that makes the document null or a non-object must name models.json,
  // not throw a bare TypeError when the first field is read.
  if (!isObject(raw)) fail("must be an object");
  for (const key of ["available", "efforts", "roles"]) if (!Array.isArray(raw[key])) fail(`"${key}" must be a list`);
  for (const key of ["tiers", ...RUNTIMES.filter((runtime) => runtime.key).map((runtime) => runtime.key)]) {
    if (!isObject(raw[key])) fail(`"${key}" must be an object`);
  }
  const available = new Set(raw.available);
  unique(raw.available, "available");
  for (const tier of TIERS) {
    if (!Object.hasOwn(raw.tiers, tier)) fail(`tiers has no "${tier}", which a stamped region renders from`);
  }
  const tierLists = new Map();
  for (const [tier, value] of Object.entries(raw.tiers)) {
    const slugs = [value].flat();
    unique(slugs, `tier "${tier}"`);
    for (const slug of slugs) {
      if (!available.has(slug)) fail(`tier "${tier}" names "${slug}", which is not in available`);
    }
    tierLists.set(slugs.join(), tier);
  }
  const labels = new Set();
  for (const [i, role] of raw.roles.entries()) {
    // A typo that makes a role entry null or a non-object must name the entry,
    // not throw a bare TypeError when the first field is read.
    if (!isObject(role)) fail(`roles[${i}] must be an object`);
    if (labels.has(role.role)) fail(`role "${role.role}" appears twice`);
    labels.add(role.role);
    if (!skillExists(role.skill)) fail(`role "${role.role}" names skill "${role.skill}", which has no SKILL.md`);
    if (typeof role.models === "string") {
      if (!Object.hasOwn(raw.tiers, role.models)) {
        fail(`role "${role.role}" names tier "${role.models}", which tiers does not define`);
      }
      continue;
    }
    if (!Array.isArray(role.models) || role.models.length === 0) {
      fail(`role "${role.role}" needs a tier name or a non-empty list of models`);
    }
    for (const slug of role.models) {
      if (!available.has(slug)) fail(`role "${role.role}" names "${slug}", which is not in available`);
    }
    const tier = tierLists.get(role.models.join());
    if (tier) fail(`role "${role.role}" lists tier "${tier}" literally; name the tier`);
  }
  unique(raw.efforts, "efforts");
  for (const level of raw.efforts) {
    if (!EFFORT_LEVELS.includes(level)) fail(`effort "${level}" is not one of ${EFFORT_LEVELS.join(", ")}`);
  }
  if (!raw.efforts.includes(raw.defaultEffort) && raw.defaultEffort !== "session") {
    fail(`defaultEffort "${raw.defaultEffort}" is not an effort level or "session"`);
  }
  for (const runtime of RUNTIMES) runtime.checkModels?.(raw[runtime.key], { raw, fail, unique, isObject });
  return resolveModels(raw);
}

export function loadModels(root = repo) {
  const skillsDir = join(root, SKILLS);
  return parseModels(JSON.parse(readFileSync(join(root, PLUGIN, "models.json"), "utf8")), (skill) =>
    existsSync(join(skillsDir, skill, "SKILL.md")),
  );
}

export function modelsSection(roles) {
  const bullets = roles.map((r) => `- ${r.role}: ${codeList(r.models)}`).join("\n");
  return (
    "Role defaults, stamped from `plugins/pstack/models.json` (edit there, rerun `tools/generate.mjs`). " +
    "A matching role line in the `pstack-models.md` override sheet overrides each at runtime; `/setup-pstack` writes it and lists its path per runtime.\n\n" +
    bullets
  );
}

// An override value may name a reasoning effort after its slug. Every runtime
// takes the level as a field on the dispatch.
export function effortSection(levels, defaultEffort) {
  return (
    "A role value in the override sheet may name a reasoning effort after its model, as in `opus @xhigh`. " +
    "Levels on Claude Code: " + codeList(levels) + ". Which ones apply depends on the model. " +
    "A value without `@` takes the sheet's `default effort` line, a level or `session`, " +
    `and ${code(defaultEffort)} when the sheet has no such line. On Claude Code, \`session\` sets no effort. ` +
    "On other runtimes, follow the platform mapping for `session`. " +
    "Strip the suffix before reading the model: `inherit-parent` or `auto` still omits `model` " +
    "at every level, and a model name is passed as `model`. " +
    "Pass the level as the dispatch's effort field and keep the `subagent_type` you would otherwise use. " +
    "That is `effort` on the Claude Code `Agent` call and `reasoning_effort` on Codex's `spawn_agent`. " +
    "On Codex, pass `model` and `reasoning_effort` only as the platform mapping's schema check allows. " +
    "On Muse it is `effort` on a Workflow child; a `subagent_spawn` dispatch keeps the session's effort."
  );
}

export function setupModelsSection(models) {
  return (
    "Stamped from `plugins/pstack/models.json` (edit there, rerun `tools/generate.mjs`).\n\n" +
    `- Available Claude models: ${codeList(models.available)}\n` +
    `- Default panel: ${codeList(models.tiers.panel)}\n` +
    `- Reasoning effort levels: ${codeList(models.efforts)}\n` +
    `- Default reasoning effort: ${code(models.defaultEffort)}\n` +
    `- Single-role default: ${code(models.tiers.default)}`
  );
}

// The override sheet the setup skill writes for users. The preamble is fixed;
// the role rows come from models.json.
export function overrideSheetBlock(models) {
  const rows = models.roles.map((r) => `${r.role}: ${r.models.join(", ")}`).join("\n");
  return (
    "# pstack model configuration\n\n" +
    "Per-role model overrides for pstack skills. Each pstack SKILL.md names its defaults in a Models section; " +
    "the values here override those defaults. Delete a line to fall back to the skill default. " +
    "A value of `inherit-parent` or `auto` runs that role on the parent session's model (the `Agent` call omits `model`); " +
    "an alias entry in a panel list still counts toward that panel's fan-out. " +
    "A model may carry a reasoning effort, as in `opus @xhigh` (levels: " + models.efforts.join(", ") + "); " +
    "the role's subagent then runs at that level, each entry of a panel list on its own. " +
    "`default effort` sets the level for a value without one; `session` uses the runtime's platform mapping to start from the parent session's effort. On Codex this requires active-turn metadata or an explicit effort choice. " +
    "`session hook: off` stops the supported runtime's pstack routing hook from injecting the poteto-mode mandate; " +
    "any other value, or no line, leaves it on. " +
    envOptOutSheetSentence() + "\n\n" +
    rows +
    `\n\ndefault effort: ${models.defaultEffort}\nsession hook: on`
  );
}

// awk string literals: models.json role labels and effort levels hold no quote
// or backslash, which parseModels does not check, so check here.
export function sheetRoles(models) {
  const quote = (s) => {
    if (/["\\]/.test(s)) throw new Error(`models.json: "${s}" cannot go in an awk string`);
    return `"${s}"`;
  };
  return [
    ...models.roles.map((r) => `  roles[++n] = ${quote(r.role)}`),
    ...models.roles.filter((r) => r.tier === "panel").map((r) => `  panel[${quote(r.role)}] = 1`),
    ...models.efforts.map((level) => `  SHEET_EFFORT[${quote(level)}] = 1`),
  ];
}
