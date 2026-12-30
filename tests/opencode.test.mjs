import { describe, test, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import plugin from "../plugins/pstack/opencode/index.js";
import { fileURLToPath } from "node:url";
import { noteSkills } from "../tools/generate.mjs";
import { openCodeModelNamesSection, validateOpenCodePackage } from "../tools/harnesses/opencode.mjs";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";
import { sheetCasesFor, writeSheet } from "./session-hook-sheets.mjs";
import { scratch } from "./scratch.mjs";

// OpenCode 2.3.2's agent editor: update creates a missing agent as primary, with
// allow-all permissions, then applies the change. opencode.json applies after
// plugins, so the editor a plugin sees holds only built-in and earlier plugins' agents.
function agentEditor(agents) {
  return {
    get: (id) => agents.get(id),
    update: (id, change) => {
      const agent = agents.get(id) ?? { id, name: id, mode: "primary", hidden: false, permissions: [{ action: "*", resource: "*", effect: "allow" }] };
      change(agent);
      agents.set(id, agent);
    },
  };
}

async function setup(skills = new Map(), agents = new Map()) {
  let context;
  await plugin.setup({
    skill: {
      transform: async (apply) => apply({ get: (id) => skills.get(id), add: (skill) => skills.set(skill.id, skill) }),
      list: async () => ({ data: [...skills.values()] }),
    },
    agent: { transform: async (apply) => apply(agentEditor(agents)) },
    session: {
      hook: async (_name, callback) => { context = callback; },
      get: async ({ sessionID }) => sessionID === "child" ? { parentID: "root" } : {},
    },
  });
  return { skills, agents, context };
}

test("registers each bundled agent as a subagent under its Claude Code name", async () => {
  const { agents } = await setup();
  const agentFiles = readdirSync(new URL("../plugins/pstack/agents/", import.meta.url)).filter((name) => name.endsWith(".md"));
  expect([...agents.keys()].sort()).toEqual(agentFiles.map((name) => `pstack:${name.slice(0, -3)}`).sort());
  const agent = agents.get("pstack:poteto-agent");
  expect(agent.mode).toBe("subagent");
  expect(agent.description).toContain("Delegate subagent");
  expect(agent.system).toContain("# Poteto subagent");
  expect(agent.system).not.toMatch(/^---/);
  expect(agent.permissions.at(-1)).toEqual({ action: "question", resource: "*", effect: "deny" });
});

test("keeps an agent another plugin registered under a bundled agent's ID", async () => {
  const mine = { id: "pstack:poteto-agent", mode: "primary", system: "mine" };
  const { agents } = await setup(new Map(), new Map([[mine.id, mine]]));
  expect(agents.get("pstack:poteto-agent")).toEqual({ id: "pstack:poteto-agent", mode: "primary", system: "mine" });
  expect(agents.get("pstack:comment-sicko").mode).toBe("subagent");
});

test("Git package exposes its OpenCode server", async () => {
  expect((await import("pstack/server")).default).toBe(plugin);
});

test("registers every skill directory's whole SKILL.md body, and each noted skill's generated pointer leads to its OpenCode row", async () => {
  const { skills } = await setup();
  const skillsDir = fileURLToPath(new URL("../plugins/pstack/skills/", import.meta.url));
  const skillDirs = readdirSync(skillsDir).filter((name) => existsSync(join(skillsDir, name, "SKILL.md")));
  expect([...skills.keys()].sort()).toEqual(skillDirs.map((name) => `pstack-${name}`).sort());
  const pointed = [...skills.values()].filter((skill) => skill.content.includes(runtime.preamble)).map((skill) => skill.id);
  expect(pointed.sort()).toEqual(noteSkills(runtime, mapping).map((name) => `pstack-${name}`).sort());
  const close = "\n---\n";
  for (const skill of skills.values()) {
    expect(skill.path).toBe(join(skillsDir, skill.id.slice("pstack-".length), "SKILL.md"));
    const text = readFileSync(skill.path, "utf8");
    expect(skill.content).toBe(text.slice(text.indexOf(close) + close.length));
  }
  const link = runtime.preamble.match(/\]\(([^)]+)\)/)[1];
  for (const name of noteSkills(runtime, mapping)) {
    const skill = skills.get(`pstack-${name}`);
    expect(noteSkills(runtime, readFileSync(join(dirname(skill.path), link), "utf8"))).toContain(name);
  }
});

test("routes root sessions when the router belongs to the plugin", async () => {
  const oldConfig = process.env.XDG_CONFIG_HOME;
  const dir = scratch("pstack-opencode-");
  process.env.XDG_CONFIG_HOME = dir;
  try {
    const { skills, context } = await setup();
    const skill = skills.get("pstack-poteto-mode");
    expect(skill.content).toContain("# Poteto mode");
    expect(readFileSync(skill.path, "utf8")).toContain(skill.content);
    expect(skills.size).toBeGreaterThan(60);
    const root = { sessionID: "root", system: [] };
    await context(root);
    expect(root.system[0].text).toBe(readFileSync(new URL("../plugins/pstack/hooks/session-start-opencode.md", import.meta.url), "utf8"));
    expect(root.system[0].text).not.toMatch(/pstack:/);
    const child = { sessionID: "child", system: [] };
    await context(child);
    expect(child.system).toEqual([]);
    const arena = skills.get("pstack-arena");
    expect(skills.delete("pstack-arena")).toBe(true);
    const denied = { sessionID: "root", system: [] };
    await context(denied);
    expect(denied.system).toEqual(root.system);
    skills.set(arena.id, arena);

    const how = skills.get("pstack-how");
    skills.set("pstack-how", { id: "pstack-how", path: "/user/skill/SKILL.md", content: "user skill" });
    const shadowed = { sessionID: "root", system: [] };
    await context(shadowed);
    expect(shadowed.system).toEqual(root.system);
    skills.set(how.id, how);
    mkdirSync(join(dir, "opencode"));
    writeFileSync(join(dir, "opencode", "pstack-models.md"), "session hook: off\r\n");
    const disabled = { sessionID: "root", system: [] };
    await context(disabled);
    expect(disabled.system).toEqual([]);
    for (const id of ["pstack-reflect", "pstack-recall"]) expect(skills.get(id).content).toContain(runtime.preamble);
    expect(skill.content).not.toContain("before following this skill");
  } finally {
    if (oldConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldConfig;
  }
});

test("does not route when the router is missing", async () => {
  const { skills, context } = await setup();
  expect(skills.delete("pstack-poteto-mode")).toBe(true);
  const root = { sessionID: "root", system: [] };
  await context(root);
  expect(root.system).toEqual([]);
});

test("preserves a preexisting router from another installation and suppresses routing", async () => {
  const { skills, context } = await setup(new Map([["pstack-poteto-mode", { id: "pstack-poteto-mode", path: "/user/SKILL.md", content: "user skill" }]]));
  const root = { sessionID: "root", system: [] };
  await context(root);
  expect(skills.get("pstack-poteto-mode").content).toBe("user skill");
  expect(root.system).toEqual([]);
});

for (const { name, sheet, off } of sheetCasesFor("OpenCode 2", "plugins/pstack/opencode/index.js", "tests/opencode.test.mjs")) {
  test(`matches the shared hook switch for ${name}`, async () => {
    const dir = scratch("pstack-opencode-sheet-");
    const oldConfig = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = dir;
    try {
      const settings = join(dir, "opencode");
      mkdirSync(settings);
      writeSheet(join(settings, "pstack-models.md"), sheet);
      const { context } = await setup();
      const event = { sessionID: "root", system: [] };
      await context(event);
      expect(event.system.length).toBe(off ? 0 : 1);
    } finally {
      if (oldConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = oldConfig;
    }
  });
}

const root = fileURLToPath(new URL("..", import.meta.url));
const runtime = RUNTIMES.find((row) => row.name === "OpenCode 2");
const mapping = readFileSync(join(root, runtime.tools), "utf8");
const models = loadModels();

describe("OpenCode package", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const pathExists = (path) => existsSync(join(root, path));
  test("validates the native server entry and rejects a missing entry or file", () => {
    expect(() => validateOpenCodePackage(manifest, { pathExists })).not.toThrow();
    expect(() => validateOpenCodePackage({ ...manifest, exports: {} }, { pathExists })).toThrow("./server");
    expect(() => validateOpenCodePackage(manifest, { pathExists: () => false })).toThrow("does not exist");
  });
});

describe("OpenCode model names", () => {
  const section = openCodeModelNamesSection(models);
  test("uses user-requested configured IDs and names all role skills", () => {
    expect(section).toContain("providerID/modelID#variant");
    expect(section).toContain("only when the user explicitly");
    expect(section).toContain("`tools.opencode.models`");
    expect(section).toContain("`opencode_models`");
    expect(section).not.toMatch(/`(?:opus|fable|sonnet|haiku)`/);
    for (const skill of roleSkills(models)) expect(section).toContain(`\`${skill}\``);
  });
  test("matches the generated mapping section", () => expect(mapping).toContain(section));
});

describe("opencode-tools.md", () => {
  test("show-me-your-work requires an active ID and a verified export even when reflect could use context", () => {
    const row = mapping.split("\n").find((line) => line.startsWith("| `show-me-your-work` |")) ?? "";
    expect(row).toContain("`OPENCODE_SESSION_ID` is unset or empty");
    expect(row).toContain("do not export");
    expect(row).toContain("`opencode session export <id> > <file>`");
    expect(row).toContain("`info.id`");
    expect(row).toContain("audit could not read the transcript");
    expect(row).toContain("Attention section still apply");
    expect(row).not.toMatch(/\breflect\b|conversation in context/);
  });

  test("automate-me checks both OpenCode skill roots before mining the update window", () => {
    const row = mapping.split("\n").find((line) => line.startsWith("| `automate-me` |")) ?? "";
    expect(row).toContain("`.opencode/skills/`");
    expect(row).toContain("`${XDG_CONFIG_HOME:-~/.config}/opencode/skills/`");
    expect(row).toContain("[OpenCode history](#opencode-history)");
    expect(mapping).toContain("since the last edit");
  });

  test("reflect exports only the active OpenCode session and uses native skill directories", () => {
    const row = mapping.split("\n").find((line) => line.startsWith("| `reflect` |")) ?? "";
    const missing = [
      "in place of the skill's Claude Code transcript and skill destination instructions",
      "`OPENCODE_SESSION_ID`",
      "Never select by title or recency",
      "`opencode session export <id> > <file>`",
      "`--sanitize`",
      "say the transcript was not found",
      "`.opencode/skills/<skill>/`",
      "`${XDG_CONFIG_HOME:-~/.config}/opencode/skills/<skill>/`",
      "`pstack-<skill>`",
    ].filter((phrase) => !row.includes(phrase));
    expect(missing).toEqual([]);
  });

  test("recall's row sends its transcript search to the OpenCode history section", () => {
    const row = mapping.split("\n").find((line) => line.startsWith("| `recall` |")) ?? "";
    expect(row).toContain("[OpenCode history](#opencode-history) instead of the skill's Claude Code transcript instructions");
    expect(mapping).toContain("\n## OpenCode history\n");
  });

  test("delegation distinguishes fresh children, verified worktree resumes, and idle notifications", () => {
    expect(mapping).not.toContain("`background: true`");
    expect(mapping).toContain("Omit `sessionID` for a fresh child");
    expect(mapping).toContain("`tools.opencode.session.move`");
    expect(mapping).toContain("`opencode_session_move`");
    expect(mapping).toContain("actual working directory and Git HEAD");
    expect(mapping).toContain("not proof that the assignment is complete");
    expect(mapping).toContain("inherited rules can override the agent's rules");
  });
});
