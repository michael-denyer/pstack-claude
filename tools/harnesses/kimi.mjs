import { code } from "../plugin.mjs";
import { roleSkills } from "./shared.mjs";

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
  return (
    "Skills name Claude model aliases; do not assume they are available on Kimi. Use only models advertised by the current `Agent` tool; " +
    "if it has no `model` parameter, omit `model`. Omitting it uses the configured subagent default when present, otherwise the parent's model. " +
    "Kimi does not expose a per-call effort parameter.\n\n" +
    "Read `<KIMI_CODE_HOME>/pstack-models.md` before a skill that needs a role model (" + roleSkills(models).map(code).join(", ") + "). " +
    "KIMI_CODE_HOME defaults to `~/.kimi-code`. If the sheet is absent, omit `model`. " +
    "For diverse-model panels, use available distinct models and report if diversity is unavailable. " +
    "`setup-pstack` writes the model choices; `inherit-parent` and `auto` both omit `model`."
  );
}

export default {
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
  mandate: "hooks/kimi-instructions.md",
};
