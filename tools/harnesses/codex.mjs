import { PLUGIN, SKILLS } from "../plugin.mjs";
import {
  OFF_CASES,
  READ_SHEET_SH,
  SESSION_START_PS1,
  SESSION_START_SH,
  tierExamples,
  tierModelNamesSection,
  WINDOWS_OFF_CASES,
} from "./shared.mjs";

// Codex's per-skill metadata, planned for every principle leaf (#543).
const CODEX_PRINCIPLE_POLICY = "policy:\n  allow_implicit_invocation: false\n";

export function codexModelNamesSection(models) {
  return tierModelNamesSection(models, {
    label: "Codex",
    block: models.codex,
    worker: "fast Codex code model",
    panel: (list) =>
      `on ChatGPT is ${list}. If only one model family is reachable, or \`spawn_agent\` exposes no \`model\` field, ` +
      "vary reasoning effort where the schema has `reasoning_effort`, and note in the verdict that diversity was reduced.",
    ids: "Codex model slugs",
  });
}

export function validateCodexMarketplace(text, { expectedName, pathExists }) {
  const manifest = JSON.parse(text);
  const plugins = manifest.plugins ?? [];
  if (plugins.length !== 1) {
    throw new Error(`.agents/plugins/marketplace.json: expected 1 plugin entry, found ${plugins.length}`);
  }
  const [plugin] = plugins;
  if (plugin.name !== expectedName) {
    throw new Error(
      `.agents/plugins/marketplace.json: plugin name "${plugin.name}" != Codex manifest name "${expectedName}"`,
    );
  }
  const path = plugin.source?.path;
  if (!path || !pathExists(path)) {
    throw new Error(`.agents/plugins/marketplace.json: source.path "${path}" does not resolve to a directory`);
  }
}

export default {
  id: "codex",
  install: "codex",
  name: "Codex",
  routing: "hook",
  envOptOut: "if-forwarded",
  key: "codex",
  mapping: "codex-tools.md",
  modelNames: codexModelNamesSection,
  windowsHook: { form: "commandWindows", file: "hooks/codex-hooks.json" },
  sheetReaders: [
    { file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" },
    { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
  ],
  reflect: { folder: "`.agents/skills/<skill>/`", stated: "the repository's `.agents/skills/<skill>/` for a project copy" },
  sessionHookOff: { form: "silent", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
  wakeUp: [
    {
      when: "a scheduled task in the ChatGPT desktop app",
      answer: "able",
      condition: "returns to this chat with its context while the computer is on and the app is running. The task runs unattended under your default sandbox, which must allow the step's commands. Where admin requirements disallow `approval_policy = \"never\"`, the task falls back to the approvals of your permission mode, so it is a wake-up only when none of the step's commands would wait for an approval.",
      evidence: "ChatGPT desktop scheduled tasks docs",
    },
    {
      when: "a scheduled task in ChatGPT web",
      answer: "able",
      condition: "returns to this chat with no local folder or worktree between runs, only when the step needs no local checkout and its commands run there",
      evidence: "ChatGPT web scheduled tasks docs",
    },
    {
      when: "the Codex CLI or IDE extension",
      answer: "unable",
      condition: "Scheduled tasks are created and managed in ChatGPT web and the desktop app, and the docs don't say that one can return to a Codex CLI or IDE extension session, so count that session as unable to wake itself after the turn ends. `clock.sleep` pauses inside the active turn, and `create_goal` takes no wake-up time. Neither has been tested in a signed-in session after the turn ends.",
      evidence: "Codex CLI 0.173.0-alpha.4.1 probe (`tools/runtime-schemas/codex.json`) and docs",
    },
  ],
  stampWakeUp: true,
  checkModels: tierExamples("codex"),
  skillPreambles: true,
  manifest: `${PLUGIN}/.codex-plugin/plugin.json`,
  validate: ({ manifest, read, pathExists }) =>
    validateCodexMarketplace(read(".agents/plugins/marketplace.json"), { expectedName: manifest.name, pathExists }),
  hooks: (manifest) => [manifest.hooks],
  planFiles({ skills, put }) {
    // #543: Codex ignores user-invocable, so principle leaves reach its catalog
    // unless per-skill policy metadata opts them out of implicit invocation.
    for (const { name } of skills.filter(({ name }) => name.startsWith("principle-"))) {
      put(`${SKILLS}/${name}/agents/openai.yaml`, CODEX_PRINCIPLE_POLICY);
    }
  },
};
