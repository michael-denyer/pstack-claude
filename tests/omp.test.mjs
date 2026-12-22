import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pstack from "../plugins/pstack/omp/index.mjs";
import { validateOmpPackage } from "../tools/harnesses/omp.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";
import { modelRefusal } from "../plugins/pstack/omp/model-guard.mjs";
import { sheetCasesFor, writeSheet } from "./session-hook-sheets.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const plugin = join(root, "plugins/pstack");

describe("OMP poteto-agent model guard", () => {
  const sheet = "bug-fix: anthropic/claude-sonnet-5-5\nfeature, refactoring: anthropic/claude-haiku-5-5";
  const perCall = { perCallModel: true, agentModelOverrides: {} };

  test("refuses missing models in batches and echoes role lines", () => {
    const tasks = Array.from({ length: 8 }, (_, i) => ({ agent: "poteto-agent", name: `item-${i}`, task: "x" }));
    const reason = modelRefusal({ tasks }, sheet, perCall);
    expect(reason).toContain(sheet);
    for (let i = 0; i < 8; i++) expect(reason).toContain(`item-${i}`);
    expect(modelRefusal({ agent: "poteto-agent", model: "" }, sheet, perCall)).toContain("#1");
    expect(modelRefusal({ agent: "poteto-agent", model: "   " }, sheet, perCall)).toContain("#1");
  });

  test("passes explicit models, unrelated agents, and aliases", () => {
    expect(modelRefusal({ agent: "poteto-agent", model: "m" }, sheet, perCall)).toBeUndefined();
    expect(modelRefusal({ agent: "pstack:poteto-agent" }, sheet, perCall)).toContain("#1");
    for (const agent of ["scout", "sonic", "comment-sicko", "thermo-nuclear-review-subagent", "task", undefined]) {
      expect(modelRefusal({ agent }, sheet, perCall)).toBeUndefined();
    }
    for (const value of ["inherit-parent", "auto", "x, inherit-parent @high"]) {
      expect(modelRefusal({ agent: "poteto-agent" }, `bug-fix: ${value}`, perCall)).toBeUndefined();
    }
    for (const text of [undefined, "prose", "session hook: off"]) {
      expect(modelRefusal({ agent: "poteto-agent" }, text, perCall)).toBeUndefined();
    }
  });

  test("names only the missing item in a mixed batch", () => {
    const reason = modelRefusal({ tasks: [{ agent: "poteto-agent", name: "fine-item", model: "m" }, { agent: "poteto-agent", name: "missing-item" }] }, sheet, perCall);
    expect(reason).toContain("missing-item");
    expect(reason).not.toContain("fine-item");
  });

  test("passes when omp would refuse a per-call model", () => {
    const item = { agent: "poteto-agent" };
    expect(modelRefusal(item, sheet)).toBeUndefined();
    expect(modelRefusal(item, sheet, { perCallModel: false, agentModelOverrides: {} })).toBeUndefined();
    expect(modelRefusal(item, sheet, { perCallModel: true })).toBeUndefined();
    for (const agent of ["poteto-agent", "pstack:poteto-agent"]) {
      const overridden = { perCallModel: true, agentModelOverrides: { [agent]: "anthropic/claude-haiku-5-5" } };
      expect(modelRefusal({ tasks: [item, { agent: "pstack:poteto-agent" }] }, sheet, overridden)).toBeUndefined();
    }
  });

  test("reads a sheet that starts with a byte-order mark", () => {
    const item = { agent: "poteto-agent" };
    expect(modelRefusal(item, "\uFEFFfeature, refactoring: inherit-parent\nbug-fix: x/y", perCall)).toBeUndefined();
    expect(modelRefusal(item, "\uFEFFbug-fix: x/y", perCall)).toContain("bug-fix: x/y");
  });

  test("says which model to pass, for a listed role and for a role with no line", () => {
    const reason = modelRefusal({ agent: "poteto-agent" }, "arena runners: a/x, b/y", perCall);
    expect(reason).toContain("after the colon");
    expect(reason).toContain("no line");
    expect(reason).not.toContain("agentModelOverrides");
  });
});

describe("OMP extension model guard", () => {
  const registry = "@oh-my-pi/pi-coding-agent/config/registry";
  // Stands in for omp's settings registry: a handle reads its id from whichever layers it is given.
  const preload = `Bun.plugin({ setup(build) { build.module(${JSON.stringify(registry)}, () => ({ loader: "object", exports: { lookup: (id) => ({ get: (layers) => layers[id] }) } })); } });`;
  const script = `import pstack from ${JSON.stringify(new URL("../plugins/pstack/omp/index.mjs", import.meta.url).href)};
    const settings = (operator, merged) => ({ ...merged, grantAuthority: () => operator });
    const on = { "task.perCallModel": "on" };
    const off = { "task.perCallModel": "off" };
    const cases = {
      on: settings(on, { ...on, "task.agentModelOverrides": {} }),
      off: settings(off, { ...off, "task.agentModelOverrides": {} }),
      onlyProjectOn: settings(off, { ...on, "task.agentModelOverrides": {} }),
      override: settings(on, { ...on, "task.agentModelOverrides": { "poteto-agent": "anthropic/claude-haiku-5-5" } }),
      noSettings: undefined,
    };
    const out = {};
    for (const [name, value] of Object.entries(cases)) {
      const handlers = new Map();
      pstack({ on: (event, fn) => handlers.set(event, fn), pi: { settings: value } });
      const guard = handlers.get("tool_call");
      out[name] = (await guard({ toolName: "task", input: { agent: "poteto-agent" } })) ?? null;
      if (name === "on") out.otherTool = (await guard({ toolName: "other", input: { agent: "poteto-agent" } })) ?? null;
    }
    console.log(JSON.stringify(out));`;

  function runGuard(withRegistry) {
    const home = mkdtempSync(join(tmpdir(), "pstack-omp-model-"));
    try {
      mkdirSync(join(home, ".omp"));
      writeFileSync(join(home, ".omp", "pstack-models.md"), "session hook: off\nbug-fix: anthropic/claude-sonnet-5-5\n");
      writeFileSync(join(home, "preload.mjs"), preload);
      writeFileSync(join(home, "run.mjs"), script);
      const args = withRegistry ? ["--preload", join(home, "preload.mjs"), join(home, "run.mjs")] : [join(home, "run.mjs")];
      const result = spawnSync(process.execPath, args, { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr);
      return JSON.parse(result.stdout);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  test("blocks only where omp would accept a per-call model, with the session hook off", () => {
    const out = runGuard(true);
    expect(out.on.block).toBe(true);
    expect(out.on.reason).toContain("bug-fix: anthropic/claude-sonnet-5-5");
    for (const name of ["off", "onlyProjectOn", "override", "noSettings", "otherTool"]) expect(out[name]).toBeNull();
  });

  test("blocks nothing when omp's settings registry is missing", () => {
    for (const value of Object.values(runGuard(false))) expect(value).toBeNull();
  });
});

describe("OMP marketplace plugin", () => {
  test("the marketplace plugin carries its extension and skill catalog", () => {
    const catalog = JSON.parse(readFileSync(join(root, ".claude-plugin/marketplace.json"), "utf8"));
    const entry = catalog.plugins.find((item) => item.name === "pstack");
    const packageRoot = join(root, entry.source);
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    expect(packageRoot).toBe(plugin);
    expect(manifest.name).toBe(entry.name);
    expect(manifest.version).toBe(entry.version);
    expect(manifest.omp.extensions).toEqual(["./omp/index.mjs"]);
    expect(existsSync(join(packageRoot, manifest.omp.extensions[0]))).toBe(true);
    const skills = readdirSync(join(packageRoot, "skills"), { withFileTypes: true })
      .filter((item) => item.isDirectory() && existsSync(join(packageRoot, "skills", item.name, "SKILL.md")))
      .map((item) => item.name);
    expect(skills).toContain("poteto-mode");
    expect(skills).toContain("architect");
  });

  test("routes main turns and keeps subagents to the tool mapping", () => {
    const handlers = new Map();
    pstack({ on: (event, handler) => handlers.set(event, handler) });
    const before = handlers.get("before_agent_start");
    expect(before).toBeDefined();
    const event = { systemPrompt: ["existing instructions"] };
    const main = before(event, { agent: { kind: "main" } });
    expect(main.systemPrompt[0]).toBe("existing instructions");
    expect(main.systemPrompt[1]).toContain(readFileSync(join(plugin, "hooks/session-start-context.md"), "utf8"));
    const url = "A pstack skill's URL is skill://pstack/<name> when OMP's skill list names pstack/<name>, and skill://<name> otherwise";
    expect(main.systemPrompt[1]).toContain(url);
    expect(main.systemPrompt[1]).toContain("read skill://poteto-mode/references/omp-tools.md, or skill://pstack/poteto-mode/references/omp-tools.md when the list names pstack/poteto-mode");
    expect(main.systemPrompt[1]).toContain("read skill://poteto-mode for pstack:poteto-mode, or skill://pstack/poteto-mode when the list names pstack/poteto-mode");
    expect(main.systemPrompt[1]).not.toContain(plugin);
    expect(before(main, { agent: { kind: "main" } })).toBeUndefined();
    const child = before(event, { agent: { kind: "sub" } });
    expect(child.systemPrompt[1]).toContain("OMP tool and model mappings");
    expect(child.systemPrompt[1]).toContain(url);
    expect(child.systemPrompt[1]).not.toContain("<EXTREMELY_IMPORTANT>");
    expect(event.systemPrompt).toEqual(["existing instructions"]);
  });

  test("the global session-hook toggle stops main routing but keeps both mappings", () => {
    const home = mkdtempSync(join(tmpdir(), "pstack-omp-toggle-"));
    try {
      mkdirSync(join(home, ".omp"));
      const sheet = join(home, ".omp", "pstack-models.md");
      const script = `import pstack from ${JSON.stringify(new URL("../plugins/pstack/omp/index.mjs", import.meta.url).href)};
        const handlers = new Map(); pstack({on: (name, fn) => handlers.set(name, fn)});
        const event = {systemPrompt: ["existing instructions"]}; const before = handlers.get("before_agent_start");
        console.log(JSON.stringify({main: before(event, {agent: {kind: "main"}}), sub: before(event, {agent: {kind: "sub"}})}));`;
      const run = () => {
        const result = spawnSync(process.execPath, ["-e", script], { env: { ...process.env, HOME: home }, encoding: "utf8" });
        expect(result.status).toBe(0);
        return JSON.parse(result.stdout);
      };
      expect(run().main.systemPrompt[1]).toContain("<EXTREMELY_IMPORTANT>");
      for (const { sheet: contents, off } of sheetCasesFor("OMP", "plugins/pstack/omp/index.mjs", "tests/omp.test.mjs")) {
        rmSync(sheet, { recursive: true, force: true });
        writeSheet(sheet, contents);
        const result = run();
        expect(result.main.systemPrompt[1]).toContain("OMP tool and model mappings");
        expect(result.main.systemPrompt[1].includes("<EXTREMELY_IMPORTANT>")).toBe(!off);
        expect(result.sub.systemPrompt[1]).toContain("OMP tool and model mappings");
      }
      rmSync(sheet, { recursive: true, force: true });
      writeFileSync(sheet, "session hook: on\nsession hook: off\n");
      expect(run().main.systemPrompt[1]).not.toContain("<EXTREMELY_IMPORTANT>");
      writeFileSync(sheet, "session hook: on\n");
      expect(run().main.systemPrompt[1]).toContain("<EXTREMELY_IMPORTANT>");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("omp-tools.md", () => {
  test("the verification, mode, and reflect skills write to and look in OMP's native skill folders", () => {
    const mapping = readFileSync(join(plugin, "skills/poteto-mode/references/omp-tools.md"), "utf8");
    const rows = mapping.split("\n");
    const want = {
      "automate-me": ["to `.omp/skills/<handle>-mode/SKILL.md`", "`~/.omp/agent/skills/`"],
      "create-verification-skill": ["write it to `.omp/skills/verify/`"],
      "maintain-verification-skill": ["under `.omp/skills/` first"],
      "create-formal-verification-skill": ["to `.omp/skills/<area>/`"],
      "maintain-formal-verification-skill": ["under `.omp/skills/` first"],
      reflect: [
        "`.omp/skills/<skill>/`",
        "`~/.omp/agent/skills/`",
        "`~/.omp/profiles/$OMP_PROFILE/agent/skills/`",
        "`skills.enableClaudeUser`",
        "never edit the installed plugin",
      ],
    };
    const missing = Object.entries(want).flatMap(([skill, phrases]) => {
      const row = rows.find((line) => line.startsWith(`| \`${skill}\` |`)) ?? "";
      return phrases.filter((phrase) => !row.includes(phrase)).map((phrase) => `${skill}: ${phrase}`);
    });
    expect(missing).toEqual([]);
    expect(mapping).toContain("look under `.omp/skills/verify/` first");
  });

  test("skills and poteto-mode's agent kickoff resolve through skill:// URLs", () => {
    const mapping = readFileSync(join(plugin, "skills/poteto-mode/references/omp-tools.md"), "utf8");
    expect(mapping).toContain("| Invoke the `Skill` tool | Read the skill's URL: `skill://pstack/<name>` when OMP lists `pstack/<name>`, else `skill://<name>` |");
    expect(mapping).toContain("`Read skill://poteto-mode/worker.md before anything else.`, or `Read skill://pstack/poteto-mode/worker.md before anything else.` when the list names `pstack/poteto-mode`");
    expect(mapping).toContain("OMP rejects `..` inside a `skill://` URL");
    expect(mapping).toContain('`node "$(realpath skill://poteto-mode)/scripts/check-playbooks.mjs"`');
    expect(mapping).toContain("pstack's own skill invocations then read `skill://pstack/<skill>`");
    expect(mapping).not.toContain("installed plugin path");
  });
});

describe("OMP runtime registration", () => {
  const manifest = { name: "pstack", version: "1", omp: { extensions: ["./omp/index.mjs"] } };
  const marketplace = { plugins: [{ name: "pstack", source: "./plugins/pstack", version: "1" }] };
  const required = new Set([
    "plugins/pstack/omp/index.mjs",
    "plugins/pstack/skills/poteto-mode/SKILL.md",
    "plugins/pstack/hooks/session-start-context.md",
  ]);
  const options = { marketplace, pathExists: (path) => required.has(path) };

  test("OMP registry owns its versioned package and model mapping", () => {
    const runtime = RUNTIMES.find((r) => r.name === "OMP");
    expect(runtime.manifest).toBe("plugins/pstack/package.json");
    expect(runtime.tools).toEndWith("/omp-tools.md");
    expect(runtime.modelNames()).toContain("task.agentModelOverrides");
  });

  test("OMP validates the marketplace, extension and required files", () => {
    expect(() => validateOmpPackage(manifest, options)).not.toThrow();
    expect(() => validateOmpPackage({ ...manifest, name: "other" }, options)).toThrow("marketplace entry");
    expect(() => validateOmpPackage({ ...manifest, version: "2" }, options)).toThrow("marketplace entry");
    expect(() => validateOmpPackage({ ...manifest, omp: { extensions: [] } }, options)).toThrow("omp/index.mjs");
    for (const path of required) {
      expect(() => validateOmpPackage(manifest, { ...options, pathExists: (name) => name !== path })).toThrow("OMP package missing");
    }
  });
});
