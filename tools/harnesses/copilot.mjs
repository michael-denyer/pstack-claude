import { code, PLUGIN, SKILLS } from "../plugin.mjs";
import {
  OFF_CASES,
  panelSkills,
  READ_SHEET_SH,
  roleSkills,
  SESSION_START_PS1,
  SESSION_START_SH,
  SHEET_AWK,
  tierRoles,
  WINDOWS_OFF_CASES,
} from "./shared.mjs";

const ROLE_SKILLS_LINE = "Skills that dispatch on role models:";

// The Copilot manifest keeps the Claude Code plugin's name and points at a
// hooks file in the plugin. Copilot loads skills/ and agents/ by default.
export function validateCopilotManifest(manifest, { claude, pathExists }) {
  const at = `${PLUGIN}/.github/plugin/plugin.json`;
  if (manifest.name !== claude.name) throw new Error(`${at}: name "${manifest.name}" != Claude Code manifest name "${claude.name}"`);
  if (typeof manifest.hooks !== "string" || !pathExists(`${PLUGIN}/${manifest.hooks}`)) {
    throw new Error(`${at}: hooks "${manifest.hooks}" is not a file in the plugin`);
  }
}

// Copilot ships no default slugs: the models a Copilot account can reach vary
// by plan and policy, so the user picks them in setup-pstack.
export function copilotModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases are not Copilot model IDs, " +
    "and the Copilot build ships no default model IDs: the models an account can reach depend on its plan " +
    "and policy, so the user picks them once.\n\n" +
    "- The model sheet is `${COPILOT_HOME:-~/.copilot}/pstack-models.md`. It sits outside the workspace, so reading it " +
    "asks for path access. The plugin's SessionStart hook reads it, checks it, and adds its role lines to the " +
    "session context as the user's saved pstack model choices. Take role models from that block and do not `view` the " +
    "sheet. A role line names the model for that role.\n" +
    "- Read the sheet only when that block and the hook's `sheet invalid` or no-sheet note are all missing, as in a " +
    "skills-only install with no hook. `view`, `create`, and `edit` take literal paths and expand neither `~` nor " +
    "`$COPILOT_HOME`, so print the sheet's absolute path with `bash` first (" +
    "`echo \"${COPILOT_HOME:-$HOME/.copilot}/pstack-models.md\"`" +
    ") and read and write exactly that path; do not append `.copilot` or any other segment to it. A session with its " +
    "own `COPILOT_HOME` then never touches `~/.copilot`.\n" +
    `- No sheet, or the hook reports \`sheet invalid\`: before a skill that needs a role model (${roleSkills(models).map(code).join(", ")}), stop, load ` +
    "`setup-pstack` with the `skill` tool, and finish it first. In that same session, use the values it just wrote; " +
    "later sessions get them from the hook. Do not ask again on later runs.\n" +
    "- A role line in the sheet is the user's explicit model instruction, so pass it as the `task` tool's " +
    "`model` parameter. `inherit-parent` or `auto` omits `model`.\n" +
    "- The plugin's `PreToolUse` hook enforces this for pstack agents. While the sheet is valid, it denies a `task` " +
    "call whose `agent_type` starts with `pstack:` and whose `model` is not one of the sheet's values, and its reason " +
    "lists the saved IDs. Retry with the role's saved model; never retry on another unsaved model. It leaves calls " +
    "with no `model` and other agent types alone.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): ` +
    "the strongest model the user chose.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial ` +
    "signal comes from model diversity, so fill a panel from distinct vendors in the `task` tool's `model` " +
    "list (Claude, GPT, Gemini, Grok, and so on). pstack ships no default Copilot panel. If only one vendor is " +
    "reachable, vary reasoning effort and note in the verdict that diversity was reduced.\n\n" +
    "`setup-pstack` lists the models from the `model` enum of the `task` tool and writes only IDs it saw there. " +
    "After it writes the sheet, it runs its `check-sheet.sh` script, which applies the hook's checks.\n\n" +
    "Run `setup-pstack`, and the parent session that orchestrates a panel, on a model at least as strong as " +
    "gpt-5.4-mini or a Sonnet-class Claude model. On a Haiku-class model, setup picked models the user never " +
    "chose in about half of the smoke runs."
  );
}

export default {
  id: "copilot",
  install: "copilot",
  name: "GitHub Copilot",
  routing: "hook",
  envOptOut: "if-forwarded",
  mapping: "copilot-tools.md",
  modelNames: copilotModelNamesSection,
  windowsHook: { form: "powershell", file: "hooks/copilot-hooks.json" },
  sheetReaders: [
    { file: SESSION_START_SH, through: [READ_SHEET_SH, SHEET_AWK, `${PLUGIN}/hooks/copilot-context.awk`], cases: "tests/session-hook.test.mjs" },
    { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
    {
      file: `${PLUGIN}/hooks/pre-tool-use.sh`,
      through: [READ_SHEET_SH, SHEET_AWK, `${PLUGIN}/hooks/pre-tool-use.awk`],
      exempt: "reads the sheet's role values to check a task call's model and never the session hook line; tests/pre-tool-use.test.mjs covers it",
    },
    {
      file: `${SKILLS}/setup-pstack/scripts/check-sheet.sh`,
      through: [READ_SHEET_SH, SHEET_AWK, `${SKILLS}/setup-pstack/scripts/check-sheet.awk`],
      exempt: "reports a sheet's faults for setup-pstack and never decides injection; tests/check-sheet.test.mjs covers it",
    },
  ],
  reflect: { folder: "`.github/skills/`", stated: "on Copilot project skills live under `.github/skills/`" },
  sessionHookOff: { form: "keeps-roles", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
  wakeUp: [
    {
      when: "a session with `save_session_automation`",
      answer: "able",
      stated: "count a session whose tool list has `save_session_automation` as able to wake itself",
    },
    { when: "a session without it, such as one in the CLI", answer: "unable", stated: "Count a session without that tool, such as one in the CLI, as unable to wake itself" },
  ],
  skillPreambles: true,
  // Copilot reads .github/plugin/plugin.json before .claude-plugin/plugin.json,
  // so it gets its own hooks file and never runs the Claude Code hooks.
  manifest: `${PLUGIN}/.github/plugin/plugin.json`,
  validate: ({ manifest, read, pathExists }) =>
    validateCopilotManifest(manifest, { claude: JSON.parse(read(`${PLUGIN}/.claude-plugin/plugin.json`)), pathExists }),
  hooks: (manifest) => [manifest.hooks],
  pluginRootVar: "COPILOT_PLUGIN_ROOT",
  extraRegions(models, { lineStartingWith, tableRows }) {
    return [
      {
        file: `${SKILLS}/setup-pstack/copilot.md`,
        name: "roles by tier",
        locate: tableRows("| Tier | Roles |", "| "),
        render: () =>
          [
            ["Default", "default"],
            ["Strongest", "strongest"],
            ["Worker", "worker"],
            ["Panel", "panel"],
          ].map(([label, tier]) => `| ${label} | ${models.roles.filter((r) => r.tier === tier).map((r) => code(r.role)).join(", ")} |`),
      },
      {
        file: `${PLUGIN}/hooks/session-start-copilot.md`,
        name: "role-model skill list",
        locate: lineStartingWith(ROLE_SKILLS_LINE),
        render: () => [`${ROLE_SKILLS_LINE} ${roleSkills(models).map(code).join(", ")}.`],
      },
    ];
  },
};
