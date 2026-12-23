import { code, PLUGIN, SKILLS } from "../plugin.mjs";
import { fromRepoRoot, MODEL_SHEET_JS, OFF_CASES, panelSkills } from "./shared.mjs";

const PI_PACKAGE = { skills: SKILLS, extensions: `${PLUGIN}/pi/index.ts` };

// The pstack Pi extension resolves each Claude alias a skill names through the
// table of the session's provider, or the fallback table on any other provider,
// so every table maps exactly the available aliases to that provider's models.
function checkPiModels(pi, { raw, fail, isObject }) {
  for (const key of Object.keys(pi)) {
    if (!["fallback", "models", "preferred", "minimaxFlagship"].includes(key)) fail(`pi names "${key}"; its keys are "fallback", "models", "preferred" and "minimaxFlagship"`);
  }
  if (pi.minimaxFlagship !== undefined && (typeof pi.minimaxFlagship !== "string" || !/^[^/\s]+$/.test(pi.minimaxFlagship))) {
    fail("pi.minimaxFlagship must be a bare MiniMax model ID");
  }
  if (!isObject(pi.models)) fail('pi needs a "models" object');
  if (!Object.hasOwn(pi.models, pi.fallback)) fail(`pi.fallback "${pi.fallback}" is not a provider in pi.models`);
  const checkTable = (at, provider, table) => {
    if (!isObject(table)) fail(`${at} must be an object`);
    for (const [alias, id] of Object.entries(table)) {
      if (!raw.available.includes(alias)) fail(`${at} names "${alias}", which is not in available`);
      if (typeof id !== "string" || !id.startsWith(`${provider}/`) || /\s/.test(id) || id === `${provider}/`) {
        fail(`${at} "${alias}" is "${id}", not a ${provider}/<id>`);
      }
    }
  };
  for (const [provider, table] of Object.entries(pi.models)) {
    const at = `pi.models.${provider}`;
    checkTable(at, provider, table);
    for (const alias of raw.available) {
      if (!Object.hasOwn(table, alias)) fail(`${at} has no Pi model for "${alias}"`);
    }
  }
  // Models the oldest supported Pi does not list, so the catalog check covers only pi.models.
  if (pi.preferred === undefined) return;
  if (!isObject(pi.preferred)) fail("pi.preferred must be an object");
  for (const [provider, table] of Object.entries(pi.preferred)) {
    if (!Object.hasOwn(pi.models, provider)) fail(`pi.preferred "${provider}" is not a provider in pi.models`);
    checkTable(`pi.preferred.${provider}`, provider, table);
  }
}

export function piModelNamesSection(models) {
  const { fallback, minimaxFlagship, preferred = {}, models: tables } = models.pi;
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
    (minimaxFlagship ? ` For the strongest alias (${code(models.tiers.strongest)}), both MiniMax providers use ${code(minimaxFlagship)} when the session's model registry lists it, and the ID in the table otherwise.` : "") +
    Object.entries(preferred)
      .map(([provider, newer]) => {
        const runs = Object.entries(newer).map(([alias, id]) => `${code(alias)} runs ${code(id)}`);
        return ` The ${code(provider)} column's ${runs.join(" and its ")} when the session's model registry lists that model, and the ID in the table otherwise.`;
      })
      .join("") +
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

export default {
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
};
