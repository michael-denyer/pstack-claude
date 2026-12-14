import { isDeepStrictEqual } from "node:util";
import { PLUGIN } from "../plugin.mjs";
import { MODEL_SHEET_JS, OFF_CASES } from "./shared.mjs";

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
    "settings. When `task.perCallModel` is on and `poteto-agent` has no `task.agentModelOverrides` entry, pass the " +
    "role's selector from the sheet as `model` on each `poteto-agent` item, or this session's own model for a role " +
    "the sheet does not name; there a `poteto-agent` item with no `model` is refused when the sheet saves concrete " +
    "models. An agent with a `task.agentModelOverrides` entry is dispatched without `model`. " +
    "Use only models listed by the active installation; do not copy Claude model aliases into OMP. " +
    "If the available agent roster cannot select distinct models for a requested panel, report that limitation."
  );
}

export default {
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
};
