import { code, PLUGIN } from "../plugin.mjs";
import { OFF_CASES, panelSkills, READ_SHEET_SH, roleSkills, SESSION_START_PS1, SESSION_START_SH, tierRoles, WINDOWS_OFF_CASES } from "./shared.mjs";

// The manifests MiniMax Code 0.7.4 looks for in a plugin directory, in the
// order its loader tries them. It reads the plugin through the reader for the
// first one present.
export const MINIMAX_MANIFESTS = ["plugin.json", ".minimax-plugin/plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];

// pstack runs on MiniMax Code through its Claude Code reader, the one that
// loads the plugin agents and hooks/hooks.json. A manifest earlier in the
// order would switch MiniMax Code to another reader.
export function validateMiniMaxPackage({ pathExists }) {
  const first = MINIMAX_MANIFESTS.find((file) => pathExists(`${PLUGIN}/${file}`));
  if (first !== ".claude-plugin/plugin.json") {
    throw new Error(
      `${PLUGIN}/${first}: MiniMax Code reads this manifest instead of .claude-plugin/plugin.json, ` +
        "so it would stop loading pstack through its Claude Code reader",
    );
  }
}

// MiniMax Code ships no default slugs: its models come from whichever
// providers the user connected, and every one is named <provider>/<model>.
export function minimaxModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases are not MiniMax Code model keys. " +
    "MiniMax Code names a model `<provider>/<model>`, and the models a session can reach depend on the providers the " +
    "user connected: MiniMax itself, OpenAI through its Codex sign-in, or a provider added with `mcode provider add`. " +
    "So the MiniMax Code build ships no default models, and the user picks them once.\n\n" +
    "- The model sheet is `~/.minimax/pstack-models.md`. Before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it. With no sheet, load \`setup-pstack\` with the \`skill\` ` +
    "tool and finish it first.\n" +
    "- A role line in the sheet is the user's explicit model instruction, so pass it as the `task` tool's `model`. " +
    "Pass the role's `@level`, or the sheet's `default effort`, as `effort`. The `task` tool fails a model other than " +
    "the parent's that offers effort levels when `effort` is missing or names a level the model does not offer, " +
    "such as `high` on MiniMax M3, which offers only `on` and `off`. When the level is not one the model offers, " +
    "ask the user which to use. `inherit-parent` or `auto` omits `model` and `effort`.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): ` +
    "the strongest model the user chose.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial ` +
    "signal comes from model diversity, so fill a panel from distinct providers. If only one model family is " +
    "reachable, vary reasoning effort and note in the verdict that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the configured model list. On MiniMax Code, list the models with `mcode provider list` " +
    "or the `model` slash command and write only keys they show."
  );
}

export default {
  id: "minimax",
  install: "minimax",
  name: "MiniMax Code",
  routing: "hook",
  envOptOut: "blocked",
  mapping: "minimax-tools.md",
  modelNames: minimaxModelNamesSection,
  // MiniMax Code runs the Claude Code hooks file in Git Bash on Windows, or in
  // PowerShell without -ExecutionPolicy when it finds no Git Bash, as its
  // Compatible Hook runner reads in @minimax-ai/code 0.9.4. The PowerShell half
  // sets the process's execution policy itself for that.
  windowsHook: { form: "powershell-sh-polyglot", file: "hooks/hooks.json" },
  sheetReaders: [
    { file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" },
    { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
  ],
  reflect: { folder: "`.claude/skills/`", stated: "load from `.claude/skills/`, `.agents/skills/`, or `.minimax/skills/` in the workspace" },
  sessionHookOff: { form: "silent", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
  wakeUp: [{ when: "any session", answer: "able", stated: "count the session as able to wake itself while it stays open" }],
  // MiniMax Code's Claude Code reader loads this manifest with the skills,
  // agents, and hooks/hooks.json beside it, so the build has no manifest or
  // hooks file of its own.
  manifest: `${PLUGIN}/.claude-plugin/plugin.json`,
  validate: validateMiniMaxPackage,
  // No hookSchema, because Claude Code's row already has this file checked.
  hookSources: () => ["hooks/hooks.json"],
  mandate: "hooks/session-start-minimax.md",
};
