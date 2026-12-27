import { isDeepStrictEqual } from "node:util";
import { code, PLUGIN } from "../plugin.mjs";
import { panelSkills, roleSkills, tierRoles } from "./shared.mjs";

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

export default {
  id: "grok",
  install: "grok",
  name: "Grok Build",
  routing: "hint",
  envOptOut: "none",
  mapping: "grok.md",
  modelNames: grokModelNamesSection,
  skillPreambles: true,
  windowsHook: { form: "none", why: "no hook: the routing instruction ships as the grok/skills/pstack-routing skill" },
  sheetReaders: { none: "no code reads the sheet: grok.md tells the agent to read it before a role-model skill" },
  reflect: {
    folder: ".grok/skills/<skill>/",
    stated: "Put an edited copy in `.grok/skills/<skill>/` for the project",
  },
  sessionHookOff: { form: "none", why: "no hook: grok.md says `session hook: off` does not suppress the routing skill's description" },
  wakeUp: [
    { when: "an interactive session", answer: "able", stated: "count an interactive session as able to wake itself while it stays open" },
    { when: "a headless `grok -p` run", answer: "unable", stated: "so count a headless run as unable" },
  ],
  manifest: `${PLUGIN}/.grok-plugin/plugin.json`,
  validate: ({ manifest, pathExists, agentSkills }) => validateGrokPlugin(manifest, { pathExists, agentSkills }),
  hookSources: () => [],
};
