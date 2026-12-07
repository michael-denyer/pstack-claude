export default {
  id: "freehand",
  install: "freehand",
  name: "Freehand",
  routing: "none",
  envOptOut: "none",
  mapping: "freehand-tools.md",
  modelNames: () =>
    "Use `freehand models` to list models for the provider and `/model` to change the active session. " +
    "At launch, choose a model with `--model` and a supported reasoning level with `--effort`. " +
    "Freehand applies these settings to the session. This integration has no per-role overrides or routing hook.",
  preamble:
    "On Freehand, read the [platform mapping](../poteto-mode/references/freehand-tools.md), including its per-skill notes, " +
    "before following this skill. If the relative link is missing, find `poteto-mode` in the skill catalog and open " +
    "`references/freehand-tools.md` from its directory.",
  windowsHook: { form: "none", why: "the skills-only integration installs no session hook" },
  hookSources: () => [],
  sheetReaders: { none: "Freehand selects a model per session and has no pstack role sheet" },
  reflect: {
    folder: ".freehand/skills/",
    stated: "Freehand loads `.freehand/skills/` in a trusted project",
  },
  sessionHookOff: { form: "none", why: "the skills-only integration installs no session hook" },
  wakeUp: [{ when: "any session", answer: "unable", stated: "Count the session as unable to wake itself" }],
};
