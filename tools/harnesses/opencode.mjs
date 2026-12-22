import { code, PLUGIN } from "../plugin.mjs";
import { fromRepoRoot, MODEL_SHEET_JS, OFF_CASES, roleSkills } from "./shared.mjs";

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
    "Look up the ID and variant with `tools.opencode.models` in Code Mode or `opencode_models` when tools are listed directly; do not guess.\n\n" +
    "- The model sheet is `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`. Add that path to the " +
    "OpenCode configuration's `instructions` array to load role choices; the plugin reads the `session hook` setting directly.\n" +
    `- For role-model skills (${roleSkills(models).map(code).join(", ")}), treat a saved user choice as an explicit ` +
    "instruction only when it identifies a configured model. The `subagent` input has no separate effort field; " +
    "use a listed `#variant` when requested. Omit `model` for `inherit-parent` or `auto`.\n" +
    "- For diverse-model panels, use different available providers only when the user requests those models. " +
    "Otherwise inherit and state that model diversity was not established.\n\n" +
    "Use `opencode models` in the shell to list configured model IDs before writing the sheet."
  );
}

export default {
  id: "opencode",
  install: "opencode",
  name: "OpenCode 2",
  routing: "module",
  envOptOut: "sheet-only",
  mapping: "opencode-tools.md",
  modelNames: openCodeModelNamesSection,
  skillPreambles: true,
  windowsHook: { form: "module", file: "opencode/index.js" },
  sheetReaders: [{ file: `${PLUGIN}/opencode/index.js`, through: [MODEL_SHEET_JS], cases: "tests/opencode.test.mjs" }],
  reflect: {
    folder: ".opencode/skills/<skill>/",
    stated: "Put an edited copy in `.opencode/skills/<skill>/` for the project",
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
  mandate: "hooks/session-start-opencode.md",
};
