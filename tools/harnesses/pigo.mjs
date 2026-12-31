import { code } from "../plugin.mjs";
import { OFF_CASES, READ_SHEET_SH, panelSkills, roleSkills, SESSION_START_SH, tierRoles } from "./shared.mjs";

export function pigoModelNamesSection(models) {
  return (
    "Skills name Claude model aliases in their Models sections. pigo does not resolve Claude aliases. " +
    "Pass a model pigo can resolve as the `task` tool's `model`: a model ID, a connection name, `<connection>:<model>`, " +
    "or an alias from `[swarm.models]` in `config.toml`. `thinking_level` takes `off`, `minimal`, `low`, `medium`, " +
    "`high`, `xhigh`, or `max`; a `<spec> @<effort>` suffix on `model` does the same. List pigo's aliases and connections " +
    "with the `swarm` tool's `action: \"models\"` or `pigo provider list`, a connection's models with " +
    "`pigo provider models <connection>`, and the session's presets with `/models`.\n\n" +
    "- The model sheet is `${XDG_CONFIG_HOME:-~/.config}/pigo/pstack-models.md`. The routing hook reads only " +
    "its `session hook` line, so before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it with \`bash\` and \`cat\`. ` +
    "With no sheet, omit `model` to inherit the parent's model.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): the strongest model the user chose.\n` +
    `- Diverse-model panels (${panelSkills(models)}) need distinct configured models. When only one model family is ` +
    "reachable, vary `thinking_level` and note in the verdict that model diversity was reduced.\n\n" +
    "`/setup-pstack` writes the sheet. Write only aliases, connections, or model IDs the session lists."
  );
}

export default {
  id: "pigo",
  install: "pigo",
  name: "pigo",
  routing: "hook",
  envOptOut: "if-forwarded",
  mapping: "pigo-tools.md",
  // pigo's read refuses a file that a link in the skills directory leads to.
  readWith: "use `bash` with `cat` to read",
  preamble:
    "On pigo, use `bash` with `cat` to read the [platform mapping](../poteto-mode/references/pigo-tools.md), including its " +
    "per-skill notes, before following this skill, because pigo's `read` refuses pstack's linked files. If the relative link " +
    "is missing, find `poteto-mode` in the skill catalog and open `references/pigo-tools.md` from its directory.",
  modelNames: pigoModelNamesSection,
  windowsHook: {
    form: "unknown",
    file: "hooks/pigo-hooks.json",
    why: "open-pstack refuses to install for pigo on Windows, where pigo skips linked skills and never loads the plugin, and pigo runs hook commands through `sh -c`",
  },
  sheetReaders: [{ file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" }],
  reflect: {
    unknown:
      "pigo-tools.md names no project skill folder: pigo loads skills only from `~/.agents/skills/` or `$PIGO_SKILLS_DIR`, " +
      "so a project copy has no automatic load path",
  },
  sessionHookOff: { form: "silent", cases: OFF_CASES },
  wakeUp: [
    {
      when: "any session",
      answer: "unable",
      stated: "Count the session as unable to wake itself after the turn ends",
    },
  ],
  hookSources: () => ["hooks/pigo-hooks.json"],
};
