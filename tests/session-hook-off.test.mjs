// Every runtime with a session hook, asked through sessionHookOffCases what
// `session hook: off` does, against the form its row declares.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import openCode from "../plugins/pstack/opencode/index.js";
import { sessionHookOffIn } from "../tools/runtimes.mjs";
import { fakeCtx, fakePi, withEnv, world } from "./pi/harness.mjs";
import { install } from "../plugins/pstack/pi/index.ts";
import { everyRoleSheet, sessionHookOffCases } from "./session-hook-off.mjs";
import { writeSheet } from "./session-hook-sheets.mjs";
import { COMMAND_HOOKS, expectedText, offCase, pluginRoot } from "./session-hook-commands.mjs";
import { scratch } from "./scratch.mjs";

const TESTS = "tests/session-hook-off.test.mjs";
const mandate = expectedText("Claude Code").trimEnd();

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
  const home = scratch("pstack-hook-off-omp-");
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
}

// OpenCode's plugin reads $XDG_CONFIG_HOME/opencode/pstack-models.md and adds
// its text to a root session's system parts.
async function openCodeSystem(sheet) {
  const dir = scratch("pstack-hook-off-opencode-");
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
}

const modules = {
  Pi: { run: piSections, mandate: mandate.replaceAll("pstack:", ""), sheet: "swarm workers: opus\n", roles: ["swarm workers: opus"] },
  OMP: { run: ompMain, mandate, sheet: everyRoleSheet("claude-opus-5") },
  "OpenCode 2": { run: openCodeSystem, mandate: readFileSync(join(pluginRoot, "hooks/session-start-opencode.md"), "utf8").trimEnd(), sheet: everyRoleSheet("anthropic/claude-opus-5") },
};

const commands = Object.fromEntries(Object.keys(COMMAND_HOOKS).map((runtime) => [runtime, offCase(runtime)]));
const runtimes = { ...commands, ...modules };

describe("session hook: off", () => {
  test("every runtime that names this file has its cases here", () => {
    expect(Object.keys(runtimes).sort()).toEqual(sessionHookOffIn(TESTS).sort());
  });

  for (const [runtime, config] of Object.entries(runtimes)) sessionHookOffCases(runtime, TESTS, config);
});
