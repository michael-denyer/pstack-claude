import { code, PLUGIN } from "../plugin.mjs";
import { OFF_CASES, panelSkills, READ_SHEET_SH, roleSkills, SESSION_START_PS1, SESSION_START_SH, tierRoles, WINDOWS_OFF_CASES } from "./shared.mjs";

const EXTENSION = "ai.mistral.vibe";

// Vibe caps a subagent description at 300 characters. Cut at the last sentence
// that fits, and refuse a first sentence that does not, so a human shortens the
// source rather than the generator inventing a description.
export function vibeDescription(description, file) {
  if (description.length <= 300) return description;
  let out = "";
  for (const sentence of description.match(/[^.!?]+[.!?]+/g) ?? []) {
    if ((out + sentence).trim().length > 300) break;
    out += sentence;
  }
  out = out.trim();
  if (!out) throw new Error(`${file}: the first sentence exceeds Vibe's 300-character description limit`);
  return out;
}

// One Vibe subagent document. JSON string escaping is a subset of TOML's basic
// string escapes, so the instructions survive quotes, backslashes and newlines.
export function vibeAgentToml({ file, description, instructions }) {
  return [
    `# Generated from ${file} by tools/generate.mjs.`,
    "schema_version = 1",
    'agent_type = "subagent"',
    `description = ${JSON.stringify(vibeDescription(description, file))}`,
    `instructions = ${JSON.stringify(instructions)}`,
    "",
  ].join("\n");
}

// Vibe's native plugin format needs its manifest at the plugin root, so the
// installer copies this build's manifest and ai.mistral.vibe directory there
// using the overlay from the runtime's declared install profile.
// The build carries the routing hook and one subagent document per Claude agent.
export function validateVibeBuild({ manifest, read, pathExists, readdir, overlays, manifestPath, extensionDir }) {
  for (const { from } of overlays) {
    if (!pathExists(`${PLUGIN}/${from}`)) {
      throw new Error(`installer/lib/harnesses.mjs: vibe overlay source ${PLUGIN}/${from} is missing`);
    }
  }
  const at = manifestPath;
  if (manifest.name !== "pstack") throw new Error(`${at}: expected pstack name`);
  if (manifest.extensions?.[EXTENSION]?.schemaVersion !== 1) {
    throw new Error(`${at}: extensions["ai.mistral.vibe"].schemaVersion must be 1`);
  }
  const extDir = `${PLUGIN}/${extensionDir}`;
  const hooks = `${extDir}/hooks.toml`;
  if (!pathExists(hooks)) throw new Error(`${at}: ${hooks} is missing`);
  const text = read(hooks);
  if (!text.includes('type = "session_start"')) throw new Error(`${hooks}: expected a session_start hook`);
  if (!text.includes("session-start.sh")) throw new Error(`${hooks}: the hook must run hooks/session-start.sh`);
  const agents = readdir(`${extDir}/agents`).filter((file) => file.endsWith(".toml"));
  const claude = readdir(`${PLUGIN}/agents`).filter((file) => file.endsWith(".md"));
  if (agents.length !== claude.length) {
    throw new Error(
      `${extDir}/agents: ${agents.length} subagent documents for ${claude.length} Claude agents`,
    );
  }
}

export function vibeModelNamesSection(models) {
  return (
    "Claude Code model aliases are not Vibe model aliases. Vibe names a model in a `[[models]]` entry of `config.toml`, " +
    "and `agents.spawn` has no model field: a child runs on the session's model, or on the `active_model` of the agent " +
    "configuration its `config_name` names.\n\n" +
    "- The model sheet is `${VIBE_HOME:-~/.vibe}/pstack-models.md`. Vibe loads no sheet by itself, so reference it from " +
    "`AGENTS.md` in that directory to have it in every session. Before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it.\n` +
    "- Express a role's model as an agent configuration under `${VIBE_HOME:-~/.vibe}/agents/` whose `active_model` names an alias from " +
    "`config.toml`, and pass that configuration's name as `config_name`. There is no per-call model or effort field.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): the strongest model the user chose.\n` +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, so spawn each ` +
    "panel member from a configuration on a different model. If only one model is configured, report that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the sheet. On Vibe, list the aliases in `config.toml` and write only those."
  );
}

export default {
  id: "vibe",
  install: "vibe",
  name: "Vibe",
  routing: "hook",
  envOptOut: "if-forwarded",
  mapping: "vibe-tools.md",
  modelNames: vibeModelNamesSection,
  sheetReaders: [
    { file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" },
    { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
  ],
  reflect: { unknown: "vibe-tools.md's reflect row covers transcripts only, and the file names no folder Vibe loads project skills from" },
  sessionHookOff: { form: "silent", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
  wakeUp: [{ when: "any session", answer: "unable", stated: "Count the session as unable to wake itself" }],
  skillPreambles: true,
  configureInstall(profile, id) {
    const overlays = profile?.layout?.add ?? [];
    const manifestSource = overlays.find(({ to }) => to === "plugin.json")?.from;
    const extensionDir = overlays.find(({ to }) => to === EXTENSION)?.from;
    if (!manifestSource || !extensionDir) {
      throw new Error(`Vibe: installer profile "${id}" must overlay plugin.json and ${EXTENSION}`);
    }
    const manifestPath = `${PLUGIN}/${manifestSource}`;
    const hook = `${extensionDir}/hooks.toml`;
    const agentDir = `${PLUGIN}/${extensionDir}/agents`;
    return {
      manifest: manifestPath,
      validate: (options) => validateVibeBuild({ ...options, overlays, manifestPath, extensionDir }),
      hookSources: (manifest) => manifest.extensions?.[EXTENSION] ? [hook] : [],
      // Git Bash runs the sh half. PowerShell runs session-start.ps1.
      windowsHook: { form: "powershell-polyglot", file: hook },
      ownedDirs: [agentDir],
      planFiles({ agents, put }) {
        for (const agent of agents) {
          put(`${agentDir}/${agent.name}.toml`, vibeAgentToml(agent));
        }
      },
    };
  },
};
