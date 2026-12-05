// Every runtime with a session hook, asked through sessionHookOffCases what
// `session hook: off` does, against the form its row declares. The Windows
// commands are asked in session-hook-windows.test.mjs.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import openCode from "../plugins/pstack/opencode/index.js";
import { MUSE_HOOKS, sessionHookOffIn } from "../tools/runtimes.mjs";
import { fakeCtx, fakePi, pluginRoot, withEnv, world } from "./pi/harness.mjs";
import { install } from "../plugins/pstack/pi/index.ts";
import { sessionHookOffCases } from "./session-hook-off.mjs";
import { writeSheet } from "./session-hook-sheets.mjs";

const TESTS = "tests/session-hook-off.test.mjs";
const read = (file) => readFileSync(join(pluginRoot, file), "utf8");
const mandate = read("hooks/session-start-context.md").trimEnd();
const sessionStart = (hooksFile) => JSON.parse(read(hooksFile)).hooks.SessionStart[0].hooks[0].command;

// Run a session-start.sh command as its runtime starts it, under a fresh HOME
// with `sheet` in `sheetDir`, and return its stdout.
function runSh({ command, sheetDir, env = {} }, sheet) {
  const home = mkdtempSync(join(tmpdir(), "pstack-hook-off-"));
  try {
    if (sheet !== null) {
      mkdirSync(join(home, sheetDir), { recursive: true });
      writeSheet(join(home, sheetDir, "pstack-models.md"), sheet);
    }
    const r = spawnSync("sh", ["-c", command], { cwd: pluginRoot, env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, ...env }, encoding: "utf8" });
    expect({ status: r.status, err: r.stderr }).toEqual({ status: 0, err: "" });
    return r.stdout;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const json = (out, pick) => (out.trim() ? (pick(JSON.parse(out)) ?? "") : "");
const close = "</EXTREMELY_IMPORTANT>";
const models = JSON.parse(read("models.json"));
// A sheet Copilot accepts names every role.
const copilotLines = models.roles.map(({ role, models: tier }) => `${role}: ${tier === "panel" ? "claude-opus-5, gpt-5.5" : "claude-sonnet-5"}`);
const agyHook = JSON.parse(read("hooks.json"))["pstack-routing"].SessionStart[0].command;
const museHook = MUSE_HOOKS.find((hook) => hook.id === "session-start").command.join(" ");
const vibeHook = Bun.TOML.parse(read("vibe/ai.mistral.vibe/hooks.toml")).hooks[0].command;

const shells = {
  "Claude Code": {
    run: (sheet) => runSh({ command: sessionStart("hooks/hooks.json"), sheetDir: ".claude" }, sheet),
    mandate,
    sheet: "bug-fix: claude-opus-5\n",
  },
  Codex: {
    run: (sheet) => runSh({ command: sessionStart(JSON.parse(read(".codex-plugin/plugin.json")).hooks), sheetDir: ".codex" }, sheet),
    mandate,
    sheet: "bug-fix: gpt-5.5\n",
  },
  "GitHub Copilot": {
    run: (sheet) =>
      json(runSh({ command: sessionStart("hooks/copilot-hooks.json"), sheetDir: ".copilot", env: { COPILOT_PLUGIN_ROOT: pluginRoot } }, sheet), (out) => out.additionalContext),
    // Copilot puts its notes inside the mandate, before the closing tag.
    mandate: mandate.slice(0, mandate.indexOf(close)),
    sheet: `${copilotLines.join("\n")}\n`,
    roles: [read("hooks/session-start-copilot-sheet.md").trim(), ...copilotLines],
  },
  Muse: {
    run: (sheet) => runSh({ command: museHook, sheetDir: ".config/muse", env: { CLAUDE_PLUGIN_ROOT: undefined, MUSE_PLUGIN_ROOT: pluginRoot } }, sheet),
    mandate: read("hooks/session-start-muse.md").trimEnd(),
    sheet: "bug-fix: muse-wonder-1.0\n",
    roles: [read("hooks/session-start-muse-sheet.md").trim(), "bug-fix: muse-wonder-1.0"],
  },
  "MiniMax Code": {
    run: (sheet) => runSh({ command: sessionStart("hooks/hooks.json"), sheetDir: ".minimax", env: { MINIMAX_PLUGIN_ROOT: pluginRoot } }, sheet),
    mandate: read("hooks/session-start-minimax.md").trimEnd(),
    sheet: "bug-fix: minimax-m3\n",
  },
  Antigravity: {
    run: (sheet) =>
      json(runSh({ command: agyHook, sheetDir: ".gemini/config", env: { CLAUDE_PLUGIN_ROOT: undefined } }, sheet), (out) => out.injectSteps?.[0]?.systemMessage?.systemMessage),
    mandate: read("hooks/session-start-agy.md").trimEnd(),
    sheet: "bug-fix: pro\ninterrogate reviewers: inherit, pro\n",
    roles: [read("hooks/session-start-agy-sheet.md").trimEnd(), "bug-fix: pro", "interrogate reviewers: inherit, pro"],
  },
  Vibe: {
    run: (sheet) => json(runSh({ command: vibeHook, sheetDir: ".vibe", env: { PLUGIN_ROOT: pluginRoot } }, sheet), (out) => out.hook_specific_output?.additional_context),
    mandate,
    sheet: "bug-fix: mistral-medium\n",
  },
};

// Pi's extension sets its system prompt sections on every agent start.
async function piSections(sheet) {
  const w = world({ sheet });
  const pi = fakePi();
  try {
    install(pi.api, w.settings);
    const event = { prompt: "hi", systemPrompt: "", systemPromptOptions: { sections: {} } };
    await pi.emit("before_agent_start", event, fakeCtx({ cwd: w.cwd }));
    return Object.values(event.systemPromptOptions.sections).join("\n\n");
  } finally {
    w.cleanup();
  }
}

// OMP's extension reads ~/.omp/pstack-models.md, so each run gets its own HOME.
function ompMain(sheet) {
  const home = mkdtempSync(join(tmpdir(), "pstack-hook-off-omp-"));
  try {
    if (sheet !== null) {
      mkdirSync(join(home, ".omp"));
      writeSheet(join(home, ".omp", "pstack-models.md"), sheet);
    }
    const script = `import pstack from ${JSON.stringify(new URL("../plugins/pstack/omp/index.mjs", import.meta.url).href)};
      let before; pstack({ on: (name, fn) => { if (name === "before_agent_start") before = fn; } });
      const result = before({ systemPrompt: ["existing instructions"] }, { agent: { kind: "main" } });
      console.log(JSON.stringify(result?.systemPrompt.slice(1).join("\\n\\n") ?? ""));`;
    const r = spawnSync(process.execPath, ["-e", script], { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });
    expect({ status: r.status, err: r.stderr }).toEqual({ status: 0, err: "" });
    return JSON.parse(r.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// OpenCode's plugin reads $XDG_CONFIG_HOME/opencode/pstack-models.md and adds
// its text to a root session's system parts.
async function openCodeSystem(sheet) {
  const dir = mkdtempSync(join(tmpdir(), "pstack-hook-off-opencode-"));
  try {
    if (sheet !== null) {
      mkdirSync(join(dir, "opencode"));
      writeSheet(join(dir, "opencode", "pstack-models.md"), sheet);
    }
    return await withEnv({ XDG_CONFIG_HOME: dir }, async () => {
      const skills = new Map();
      let context;
      await openCode.setup({
        skill: {
          transform: async (apply) => apply({ get: (id) => skills.get(id), add: (skill) => skills.set(skill.id, skill) }),
          list: async () => ({ data: [...skills.values()] }),
        },
        agent: { transform: async (apply) => apply({ get: () => undefined, update: (id, change) => change({ id, name: id, mode: "primary", hidden: false, permissions: [] }) }) },
        session: {
          hook: async (_name, callback) => {
            context = callback;
          },
          get: async () => ({}),
        },
      });
      const event = { sessionID: "root", system: [] };
      await context(event);
      return event.system.map((part) => part.text).join("\n\n");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const modules = {
  Pi: { run: piSections, mandate: mandate.replaceAll("pstack:", ""), sheet: "swarm workers: opus\n", roles: ["swarm workers: opus"] },
  OMP: { run: ompMain, mandate, sheet: "bug-fix: claude-opus-5\n" },
  "OpenCode 2": { run: openCodeSystem, mandate: read("hooks/session-start-opencode.md").trimEnd(), sheet: "bug-fix: anthropic/claude-opus-5\n" },
};

const runtimes = { ...shells, ...modules };

describe("session hook: off", () => {
  test("every runtime that names this file has its cases here", () => {
    expect(Object.keys(runtimes).sort()).toEqual(sessionHookOffIn(TESTS).sort());
  });

  for (const [runtime, config] of Object.entries(runtimes)) sessionHookOffCases(runtime, TESTS, config);
});
