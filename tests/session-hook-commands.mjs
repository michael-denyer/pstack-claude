// How each runtime that runs session-start.sh starts it, and the text the hook
// should inject. A runtime is one entry in COMMAND_HOOKS, which every suite that
// runs these hooks reads. Pi, OMP, and OpenCode 2 load a module instead.
import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MUSE_HOOKS } from "../tools/harnesses/muse.mjs";
import { everyRoleSheet } from "./session-hook-off.mjs";
import { writeSheet } from "./session-hook-sheets.mjs";
import { scratch } from "./scratch.mjs";

export const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const read = (file) => readFileSync(join(pluginRoot, file), "utf8");
const commandIn = (file) => JSON.parse(read(file)).hooks.SessionStart[0].hooks[0].command;
const hooksOf = (manifest) => JSON.parse(read(manifest)).hooks;

const mandate = read("hooks/session-start-context.md");
const note = (name) => read(`hooks/session-start-${name}.md`).trimEnd();
const close = "</EXTREMELY_IMPORTANT>";
// A note over the lines it introduces, when there are any.
const under = (name, lines, gap = "\n") => (lines.length ? [`${note(name)}${gap}${lines.join("\n")}`] : []);
// The mandate unless the hook is off, then what the hook says about the sheet.
const blocks = (name, { off, roles, ignored }) => [...(off ? [] : [note(name)]), ...under(`${name}-sheet`, roles), ...under(`${name}-ignored`, ignored)];
const holds = (sheet, line) => typeof sheet === "string" && line.test(sheet);

// A sheet Copilot accepts names every role.
const copilotSheet = everyRoleSheet("claude-sonnet-5", "claude-opus-5, gpt-5.5");

// `roots` are the variables that name the plugin root, `path` the keys down to
// the text in a hook that prints JSON, and `empty` what the hook prints to
// inject nothing. `text` builds what a hook that reads more than `session hook:
// off` injects, from expectedText's facts, and `reads` gives those facts for one
// of sheetCases. `sheet` is role lines the runtime accepts and `roles` the ones
// its hook injects. `inPlugin` starts the hook in the plugin root.
export const COMMAND_HOOKS = {
  "Claude Code": { command: commandIn("hooks/hooks.json"), sheetDir: ".claude", roots: ["CLAUDE_PLUGIN_ROOT"], mandate, sheet: everyRoleSheet("claude-opus-5") },
  Codex: { command: commandIn(hooksOf(".codex-plugin/plugin.json")), sheetDir: ".codex", roots: ["CLAUDE_PLUGIN_ROOT"], mandate, sheet: everyRoleSheet("gpt-5.5") },
  // Copilot puts its notes inside the mandate, before the closing tag, so only
  // the part above the tag is in every text. The sheet cases name too few roles
  // to be a valid Copilot sheet.
  "GitHub Copilot": {
    command: commandIn(hooksOf(".github/plugin/plugin.json")),
    sheetDir: ".copilot",
    roots: ["CLAUDE_PLUGIN_ROOT", "COPILOT_PLUGIN_ROOT"],
    path: ["additionalContext"],
    mandate: mandate.split(close)[0],
    text({ off, roles, problem }) {
      const [saved] = under("copilot-sheet", roles, "\n\n");
      if (off) return saved ? `${saved}\n` : "";
      const notes = saved ? [saved] : [...(problem ? [`sheet invalid: ${problem}`] : []), note("copilot-setup")];
      return mandate.replace(close, () => `\n${[note("copilot"), ...notes].join("\n\n")}\n${close}`);
    },
    reads: (_, got) => ({ problem: got.match(/^sheet invalid: (.+)$/m)?.[1] }),
    sheet: copilotSheet,
    roles: copilotSheet.trim().split("\n"),
  },
  // MiniMax Code runs Claude Code's hooks file. Its hooks get a fixed set of
  // variables without MINIMAX_DATA_DIR, so the sheet stays in ~/.minimax.
  "MiniMax Code": {
    command: commandIn("hooks/hooks.json"),
    sheetDir: ".minimax",
    roots: ["CLAUDE_PLUGIN_ROOT", "MINIMAX_PLUGIN_ROOT"],
    mandate: read("hooks/session-start-minimax.md"),
    sheet: everyRoleSheet("minimax-m3"),
  },
  // The sheet cases' only role lines, `bug-fix: configured-model` and one
  // holding a NUL, are no accepted Antigravity Model value, so the hook ignores bug-fix.
  Antigravity: {
    command: JSON.parse(read("hooks.json"))["pstack-routing"].SessionStart[0].command,
    inPlugin: true,
    sheetDir: ".gemini/config",
    roots: [],
    path: ["injectSteps", "0", "systemMessage", "systemMessage"],
    empty: "{}\n",
    mandate: note("agy"),
    text: (facts) => blocks("agy", facts).join("\n\n"),
    reads: (sheet) => ({ ignored: holds(sheet, /^bug-fix: /m) ? ["bug-fix"] : [] }),
    sheet: "bug-fix: pro\ninterrogate reviewers: inherit, pro\n",
    roles: ["bug-fix: pro", "interrogate reviewers: inherit, pro"],
  },
  // Muse spawns the argv the generator stamps into its manifest. The sheet
  // cases' only usable Muse line is `bug-fix: configured-model`.
  Muse: {
    command: MUSE_HOOKS.find((hook) => hook.id === "session-start").command,
    inPlugin: true,
    sheetDir: ".config/muse",
    roots: ["MUSE_PLUGIN_ROOT"],
    mandate: note("muse"),
    text: (facts) => blocks("muse", facts).map((block) => `${block}\n`).join("\n"),
    reads: (sheet) => ({ roles: holds(sheet, /^bug-fix: configured-model\r?$/m) ? ["bug-fix: configured-model"] : [] }),
    sheet: "bug-fix: muse-wonder-1.0\n",
    roles: ["bug-fix: muse-wonder-1.0"],
  },
  // The installer writes this command into pigo's config.json with PLUGIN_ROOT
  // replaced by a path. pigo sets no variable for the root, so TEST_ROOT only
  // stands in for that path.
  pigo: {
    command: JSON.parse(read("hooks/pigo-hooks.json")).hooks.UserPromptSubmit[0].hooks[0].command.replace("'PLUGIN_ROOT", `"$TEST_ROOT"'`),
    sheetDir: ".config/pigo",
    roots: ["TEST_ROOT"],
    path: ["additionalContext"],
    mandate: mandate.trimEnd(),
    sheet: everyRoleSheet("claude-opus-5"),
  },
  Vibe: {
    command: Bun.TOML.parse(read("vibe/ai.mistral.vibe/hooks.toml")).hooks[0].command,
    inPlugin: true,
    sheetDir: ".vibe",
    roots: ["CLAUDE_PLUGIN_ROOT", "PLUGIN_ROOT"],
    path: ["hook_specific_output", "additional_context"],
    mandate: mandate.trimEnd(),
    sheet: everyRoleSheet("mistral-medium"),
  },
};

// The parts of the plugin a session hook reads, copied to `root`.
export function pluginCopy(root) {
  for (const part of ["hooks", "models.json", "skills/setup-pstack/scripts"]) cpSync(join(pluginRoot, part), join(root, part), { recursive: true });
  return root;
}

// Start `runtime`'s hook the way the runtime does, with `sheet` as its
// pstack-models.md, null for none. `sheetDir` and `cwd` are relative to `home`,
// and `env` adds variables, as a function of the sheet's folder if it needs it.
// Any other option replaces that field of the runtime's entry.
export function runHook(runtime, { sheet = null, sessionHook, env, home = scratch("pstack-hook-"), plugin = pluginRoot, cwd, ...change } = {}) {
  const { command, sheetDir, roots, inPlugin } = { ...COMMAND_HOOKS[runtime], ...change };
  const sheetRoot = resolve(home, sheetDir);
  if (sheet !== null) {
    mkdirSync(sheetRoot, { recursive: true });
    writeSheet(join(sheetRoot, "pstack-models.md"), sheet);
  }
  const [program, ...args] = Array.isArray(command) ? command : ["sh", "-c", command];
  const r = spawnSync(program, args, {
    cwd: cwd === undefined ? (inPlugin ? plugin : undefined) : resolve(home, cwd),
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ...(process.platform === "win32" ? { USERPROFILE: home } : {}),
      PSTACK_SESSION_HOOK: sessionHook,
      ...Object.fromEntries(roots.map((name) => [name, plugin])),
      ...(typeof env === "function" ? env(sheetRoot) : env),
    },
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

// The text a hook's result injects. A hook that prints JSON prints nothing
// beside the keys on `path`, and prints `empty`, never an empty text, to inject
// nothing.
export function textOf(runtime, { status, out, err }) {
  expect({ status, err }).toEqual({ status: 0, err: "" });
  const { path, empty = "" } = COMMAND_HOOKS[runtime];
  if (out === empty) return "";
  if (!path) return out;
  const text = path.reduce((at, key) => {
    expect(Object.keys(at)).toEqual([key]);
    return at[key];
  }, JSON.parse(out));
  expect(text).not.toBe("");
  return text;
}

// The text `runtime`'s hook should inject when the session hook is `off`, the
// sheet gives it these `roles` lines, it names these roles as `ignored`, and it
// reports this `problem` with the sheet.
export function expectedText(runtime, { off = false, roles = [], ignored = [], problem } = {}) {
  const { mandate, text } = COMMAND_HOOKS[runtime];
  if (text) return text({ off, roles, ignored, problem });
  return off ? "" : mandate;
}

// `got` is the text injected for one of sheetCases, or for no sheet.
export function expectInjected(runtime, got, sheet, off) {
  expect(got).toBe(expectedText(runtime, { off, ...COMMAND_HOOKS[runtime].reads?.(sheet, got) }));
}

// What sessionHookOffCases takes for `runtime`, with `start` running its hook.
export function offCase(runtime, start = (options) => runHook(runtime, options)) {
  const { mandate, sheet, roles } = COMMAND_HOOKS[runtime];
  const kept = expectedText(runtime, { off: true, roles }).split("\n").filter(Boolean);
  return { run: (sheet) => textOf(runtime, start({ sheet })), mandate: mandate.trimEnd(), sheet, roles: kept };
}
