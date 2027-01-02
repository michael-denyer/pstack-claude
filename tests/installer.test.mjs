// open-pstack installs pstack into the harnesses on PATH using each
// README recipe. The registry is pinned to the README so neither side can
// drift, and the CLI runs end to end against stub harness binaries in a
// throwaway HOME.
import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { stagePlugin, withoutNodeModules } from "../installer/lib/bundle.mjs";
import { which } from "../installer/lib/detect.mjs";
import { execute } from "../installer/lib/steps.mjs";
import { HARNESSES } from "../installer/lib/harnesses.mjs";
import { validateSkillsTree } from "../tools/validate-skills.mjs";
import { scratch } from "./scratch.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = join(repoRoot, "installer/bin/open-pstack.mjs");
const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
const PLUGIN_DIR = "<pluginDir>";
const AGY_PLUGIN_DIR = `${PLUGIN_DIR}-agy`;

// README -> argv lists -----------------------------------------------------

function tokenize(line) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m; (m = re.exec(line)); ) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const mapPluginPath = (t) => {
  if (t === "./plugins/pstack" || t === "$PWD/plugins/pstack") return PLUGIN_DIR;
  if (t === "$stage/pstack") return AGY_PLUGIN_DIR;
  return t;
};

// Fenced commands under each harness's <details> in the README Install section.
function readmeCommands() {
  const install = readme.slice(readme.indexOf("\n## Install"), readme.indexOf("\n### Configure"));
  const sections = {};
  for (const block of install.split("<details>").slice(1)) {
    const name = block.match(/<summary><strong>(.*?)<\/strong>/)[1];
    const lines = [];
    for (const fence of block.matchAll(/```(?:shell|text|bash)\n([\s\S]*?)```/g)) {
      lines.push(...fence[1].split("\n").filter(Boolean));
    }
    sections[name] = lines;
  }
  return sections;
}

const sections = readmeCommands();

const ctx = { home: "/home/u", env: {}, platform: "linux", pluginDir: PLUGIN_DIR };

describe("registry matches the README recipes", () => {
  const withBin = HARNESSES.filter((h) => h.bin && !["minimax", "kimi", "vibe", "agy", "freehand", "pigo"].includes(h.id));
  for (const harness of withBin) {
    test(`${harness.id} runs the README commands`, () => {
      // Claude Code's README uses the in-session /plugin form of the same commands.
      const readmeArgv = sections[harness.name]
        .map((line) => tokenize(line.replace(/^\/plugin /, "claude plugin ")))
        .filter(([bin, , sub]) => bin === harness.bin && !["check", "update"].includes(sub))
        .map((argv) => argv.map(mapPluginPath));
      const registryArgv = harness
        .steps(ctx)
        .filter((s) => s.kind === "run")
        .map((s) => s.argv);
      expect(registryArgv.length).toBeGreaterThan(0);
      expect(registryArgv).toEqual(readmeArgv);
    });
  }

  test("agy stages a copy without agents and Claude hooks before installing, and README delegates to open-pstack", () => {
    const agy = HARNESSES.find((h) => h.id === "agy");
    expect(agy.layout).toEqual({ exclude: ["agents", "hooks/hooks.json"] });
    expect(agy.steps(ctx)).toEqual([
      { kind: "stage", from: PLUGIN_DIR, to: AGY_PLUGIN_DIR, exclude: ["agents", "hooks/hooks.json"] },
      { kind: "run", argv: ["agy", "plugin", "install", AGY_PLUGIN_DIR] },
    ]);
    const agyLines = sections["Antigravity (agy)"];
    expect(agyLines).toContain("npx open-pstack --only agy");
    expect(agyLines).toContain("node installer/bin/open-pstack.mjs --only agy");
  });

  test("kimi prints the README in-session commands", () => {
    const kimi = HARNESSES.find((h) => h.id === "kimi");
    const [step] = kimi.steps(ctx);
    expect(step.kind).toBe("manual");
    const slash = sections["Kimi Code CLI"].filter((l) => l.startsWith("/"));
    expect(slash.length).toBe(2);
    expect(step.lines.filter((l) => l.startsWith("/"))).toEqual(slash);
  });

  test("minimax copies the plugin where the README does", () => {
    const minimax = HARNESSES.find((h) => h.id === "minimax");
    const copy = readme.match(/cp -R plugins\/pstack "\$\{MINIMAX_DATA_DIR:-\$HOME\/\.minimax\}\/plugins\/pstack"/);
    expect(copy).not.toBeNull();
    const [step] = minimax.steps({ ...ctx, env: {} });
    expect(step).toEqual({ kind: "copy", from: PLUGIN_DIR, to: join("/home/u", ".minimax", "plugins", "pstack") });
    const [moved] = minimax.steps({ ...ctx, env: { MINIMAX_DATA_DIR: "/data" } });
    expect(moved.to).toBe(join("/data", "plugins", "pstack"));
  });

  test("vibe stages the plugin and overlays the native build, and README delegates to open-pstack", () => {
    const vibe = HARNESSES.find((h) => h.id === "vibe");
    expect(vibe.layout).toEqual({
      add: [
        { from: "vibe/plugin.json", to: "plugin.json" },
        { from: "vibe/ai.mistral.vibe", to: "ai.mistral.vibe" },
      ],
    });
    const vibeLines = sections.Vibe;
    expect(vibeLines).toContain("npx open-pstack --only vibe");
    expect(vibeLines).toContain("node installer/bin/open-pstack.mjs --only vibe");
    const [step] = vibe.steps({ ...ctx, env: {} });
    expect(step).toEqual({
      kind: "stage",
      from: PLUGIN_DIR,
      to: join("/home/u", ".vibe", "plugins", "pstack"),
      add: [
        { from: "vibe/plugin.json", to: "plugin.json" },
        { from: "vibe/ai.mistral.vibe", to: "ai.mistral.vibe" },
      ],
    });
  });

  test("vibe follows an absolute VIBE_HOME and ignores a relative one", () => {
    const vibe = HARNESSES.find((h) => h.id === "vibe");
    const [moved] = vibe.steps({ ...ctx, env: { VIBE_HOME: "/data/vibe" } });
    expect(moved.to).toBe(join("/data/vibe", "plugins", "pstack"));
    const [relative] = vibe.steps({ ...ctx, env: { VIBE_HOME: "vibe-home" } });
    expect(relative.to).toBe(join("/home/u", ".vibe", "plugins", "pstack"));
  });

  test("Freehand links user skills and its README delegates to open-pstack", () => {
    const freehand = HARNESSES.find((h) => h.id === "freehand");
    expect(sections.Freehand).toContain("npx open-pstack --only freehand");
    expect(sections.Freehand).toContain("node installer/bin/open-pstack.mjs --only freehand");
    expect(freehand.steps(ctx)).toEqual([
      { kind: "link-skills", from: join(PLUGIN_DIR, "skills"), to: resolve(ctx.home, ".freehand", "skills") },
    ]);
  });

  test("pigo links user skills, installs its plugin and routing hook, and its README delegates to open-pstack", () => {
    const pigo = HARNESSES.find((h) => h.id === "pigo");
    expect(sections.pigo).toContain("npx open-pstack --only pigo");
    expect(sections.pigo).toContain("node installer/bin/open-pstack.mjs --only pigo");
    const steps = (env = {}) => pigo.steps({ ...ctx, env });
    const plugins = join("/home/u", ".pigo", "plugins");
    expect(steps()).toEqual([
      { kind: "link-skills", from: join(PLUGIN_DIR, "skills"), to: join("/home/u", ".agents", "skills") },
      {
        kind: "pigo-plugin",
        from: join(PLUGIN_DIR, "pigo", "plugin.mjs"),
        to: join(plugins, "pstack.mjs"),
        config: join(plugins, "pstack.json"),
        skillsDir: join("/home/u", ".agents", "skills"),
      },
      { kind: "pigo-hook", from: join(PLUGIN_DIR, "hooks", "pigo-hooks.json"), to: join("/home/u", ".pigo", "config.json"), pluginDir: PLUGIN_DIR },
    ]);
    const [links, plugin, hook] = steps({ PIGO_SKILLS_DIR: "/data/pigo skills", PIGO_HOME: "/data/pigo home" });
    expect(links).toEqual({ kind: "link-skills", from: join(PLUGIN_DIR, "skills"), to: "/data/pigo skills" });
    expect([plugin.to, plugin.skillsDir]).toEqual([join("/data/pigo home", "plugins", "pstack.mjs"), "/data/pigo skills"]);
    expect(hook.to).toBe(join("/data/pigo home", "config.json"));
  });

  test("pigo's only step on Windows is one that fails and says why", () => {
    const [step, ...rest] = HARNESSES.find((h) => h.id === "pigo").steps({ ...ctx, platform: "win32" });
    expect(rest).toEqual([]);
    expect(execute(step, ctx)).toEqual({ ok: false, detail: expect.stringContaining("does not support pigo on Windows") });
  });

  // pigo expands no ~ and resolves a relative value against the folder it starts in.
  test.each(["~/pigo", "~", "pigo"])("pigo's PIGO_SKILLS_DIR and PIGO_HOME are ignored with a warning when set to %s", (value) => {
    const pigo = HARNESSES.find((h) => h.id === "pigo");
    const [links, plugin, hook] = pigo.steps({ ...ctx, env: { PIGO_SKILLS_DIR: value, PIGO_HOME: value } });
    expect(links.to).toBe(join("/home/u", ".agents", "skills"));
    expect(plugin.to).toBe(join("/home/u", ".pigo", "plugins", "pstack.mjs"));
    expect(hook.to).toBe(join("/home/u", ".pigo", "config.json"));
    expect(links.warning).toContain(`PIGO_SKILLS_DIR "${value}"`);
    expect(links.warning).toContain(`PIGO_HOME "${value}"`);
  });

  test("skills links each skill dir into ~/.agents/skills", () => {
    expect(readme).toContain("mkdir -p ~/.agents/skills");
    const skills = HARNESSES.find((h) => h.id === "skills");
    expect(skills.bin).toBeNull();
    expect(skills.steps({ ...ctx, pluginDir: "/p" })).toEqual([
      { kind: "link-skills", from: join("/p", "skills"), to: join("/home/u", ".agents", "skills") },
    ]);
  });

  test("every harness with a binary has a README section", () => {
    for (const h of HARNESSES.filter((h) => h.bin)) expect(sections[h.name]).toBeDefined();
  });
});

// CLI end to end -----------------------------------------------------------

const onWindows = process.platform === "win32";
// The Windows CI runner stalls now and then. In ci.yml runs 47249450249 to
// 47350891114, the --yes test passed in 6.8 to 21.1 s and twice hit the old 30 s
// limit, and tests that start no harness stub slowed in the same jobs (#663).
// Five tests start stubs, so if all of them hang, 5 x 90 s still ends inside the
// job's 10-minute timeout, with bun's summary printed.
const run = (name, fn) => test(name, fn, onWindows ? 90000 : 30000);

describe("detection", () => {
  test("on win32 a .cmd shim wins over the extensionless sh shim", () => {
    const dir = scratch("open-pstack-which-");
    writeFileSync(join(dir, "claude"), "#!/bin/sh\n");
    writeFileSync(join(dir, "claude.cmd"), "@echo off\n");
    const env = { PATH: dir, PATHEXT: ".exe;.cmd" };
    expect(which("claude", { env, platform: "win32" })).toBe(join(dir, "claude.cmd"));
  });
});

function nodePath() {
  const name = onWindows ? "node.exe" : "node";
  for (const dir of (process.env.PATH ?? process.env.Path ?? "").split(delimiter)) {
    if (existsSync(join(dir, name))) return join(dir, name);
  }
  throw new Error("node not on PATH");
}

// The environment a user's shell gives the CLI. On Windows, homedir() reads
// USERPROFILE, and a .cmd shim launches through ComSpec, which needs SystemRoot.
function userEnv(home, extra) {
  const windows = onWindows
    ? { USERPROFILE: home, ComSpec: process.env.ComSpec, SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT }
    : {};
  return { HOME: home, ...windows, ...extra };
}

// Each stub records its argv as one JSON line and exits with its code. On
// Windows it is a .cmd shim, as npm installs, so the CLI launches it through cmd.exe.
// npm's shims forward %*; muse's stub reads "%~1" "%~2" "%~3" instead, as a
// launcher that names its arguments does, and gets the staged path that way.
function writeStubs(root, bin, log, exitCodes) {
  const logger = join(root, "log-call.mjs");
  writeFileSync(
    logger,
    `import { appendFileSync } from "node:fs";\n` +
      `const [code, ...argv] = process.argv.slice(2);\n` +
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");\n` +
      `process.exit(Number(code));\n`,
  );
  const node = nodePath();
  for (const name of ["claude", "codex", "pi", "copilot", "muse", "omp", "kimi", "grok", "mcode", "opencode", "agy", "vibe", "freehand", "pigo"]) {
    const code = exitCodes[name] ?? 0;
    if (onWindows) {
      const forward = name === "muse" ? `"%~1" "%~2" "%~3"` : "%*";
      writeFileSync(join(bin, `${name}.cmd`), `@"${node}" "${logger}" ${code} ${name} ${forward}\r\n@exit /b %ERRORLEVEL%\r\n`);
    } else {
      writeFileSync(join(bin, name), `#!/bin/sh\nexec "${node}" "${logger}" ${code} ${name} "$@"\n`, { mode: 0o755 });
    }
  }
}

// The data dir name holds a space, &, ^, and a %NAME% pair naming a variable
// the CLI passes on (SystemRoot, on Windows), so a staged path reaches a .cmd
// shim unchanged only if each argument is escaped for cmd.exe. The stubs sit in
// a directory with a space and &, as a home like C:\Users\Jane Doe can put them.
function sandbox(exitCodes = {}, extraEnv = {}) {
  const root = realpathSync(scratch("open-pstack-"));
  const home = join(root, "home");
  const xdg = join(root, "x d&g^%SystemRoot%");
  const minimax = join(root, "minimax");
  const bin = join(root, "b in&");
  const log = join(root, "calls.log");
  for (const dir of [home, xdg, bin]) mkdirSync(dir);
  writeFileSync(log, "");
  writeStubs(root, bin, log, exitCodes);
  const env = userEnv(home, {
    PATH: [bin, dirname(nodePath())].join(delimiter),
    XDG_DATA_HOME: xdg,
    MINIMAX_DATA_DIR: minimax,
    ...extraEnv,
  });
  const open = (...args) => {
    const r = spawnSync(nodePath(), [cli, ...args], { env, encoding: "utf8", input: "" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const argvs = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const calls = () => argvs().map((argv) => argv.join(" "));
  return { root, home, xdg, minimax, env, open, argvs, calls, staged: join(xdg, "open-pstack", "pstack") };
}

describe("open-pstack CLI", () => {
  run("--yes installs into every detected harness", () => {
    const s = sandbox();
    const r = s.open("--yes");
    expect(r.code).toBe(0);
    const repo = "michael-denyer/pstack-claude";
    expect(s.calls()).toEqual([
      `claude plugin marketplace add ${repo}`,
      "claude plugin install pstack@pstack-claude",
      `codex plugin marketplace add ${repo}`,
      "codex plugin add pstack@pstack-claude",
      `pi install git:github.com/${repo}`,
      `copilot plugin marketplace add ${repo}`,
      "copilot plugin install pstack@pstack-claude",
      `muse plugins install ${s.staged}`,
      "muse plugins approve pstack",
      `omp plugin marketplace add ${repo}`,
      "omp plugin install --scope user pstack@pstack-claude",
      `grok plugin install ${s.staged} --trust`,
      "grok plugin enable pstack",
      `opencode plugin add github:${repo}#main`,
      `agy plugin install ${s.staged}-agy`,
    ]);
    expect(r.out).toContain("kimi");
    expect(existsSync(join(s.staged, ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(s.staged, "agents", "poteto-agent.md"))).toBe(true);
    expect(existsSync(join(s.minimax, "plugins", "pstack", ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(s.minimax, "plugins", "pstack", "agents", "poteto-agent.md"))).toBe(true);
    expect(existsSync(join(s.home, ".vibe", "plugins", "pstack", ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(s.home, ".vibe", "plugins", "pstack", "plugin.json"))).toBe(true);
    expect(existsSync(join(s.home, ".vibe", "plugins", "pstack", "ai.mistral.vibe", "hooks.toml"))).toBe(true);
    expect(realpathSync(join(s.home, ".freehand", "skills", "poteto-mode"))).toBe(
      realpathSync(join(s.staged, "skills", "poteto-mode")),
    );
    expect(existsSync(join(`${s.staged}-agy`, "agents"))).toBe(false);
    expect(existsSync(join(`${s.staged}-agy`, "hooks", "hooks.json"))).toBe(false);
    expect(existsSync(join(`${s.staged}-agy`, ".antigravity-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(`${s.staged}-agy`, "hooks.json"))).toBe(true);
    expect(existsSync(join(`${s.staged}-agy`, "hooks", "session-start.sh"))).toBe(true);
    expect(
      existsSync(join(`${s.staged}-agy`, "skills", "principle-laziness-protocol", "agents", "openai.yaml")),
    ).toBe(true);
    // pigo reads the skills folder Codex and OpenCode also read, so it waits to be picked.
    expect(existsSync(join(s.home, ".agents"))).toBe(false);
    expect(existsSync(join(s.home, ".pigo"))).toBe(false);
    expect(s.open("--list").out).toMatch(/\[x\] pigo +pigo \(pick it by id or number: .*Codex and OpenCode/);
  });

  run("a harness gets the staged path as one argument, unchanged", () => {
    const s = sandbox();
    const r = s.open("--only", "muse");
    expect(r.code).toBe(0);
    expect(s.argvs()).toEqual([
      ["muse", "plugins", "install", s.staged],
      ["muse", "plugins", "approve", "pstack"],
    ]);
  });

  run("--only freehand honors FREEHAND_HOME and keeps an existing skill on reinstall", () => {
    const s = sandbox();
    const freehandHome = join(s.root, "custom freehand");
    const skills = join(freehandHome, "skills");
    const personal = join(skills, "bro", "SKILL.md");
    mkdirSync(dirname(personal), { recursive: true });
    writeFileSync(personal, "personal skill");
    const install = () => spawnSync(nodePath(), [cli, "--only", "freehand"], {
      cwd: s.root,
      env: { ...s.env, FREEHAND_HOME: "custom freehand" },
      encoding: "utf8",
    });
    expect(install().status).toBe(0);
    const second = install();
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/freehand\s+skipped/);
    expect(readFileSync(personal, "utf8")).toBe("personal skill");
    expect(realpathSync(join(skills, "poteto-mode"))).toBe(realpathSync(join(s.staged, "skills", "poteto-mode")));
    expect(existsSync(join(s.home, ".freehand"))).toBe(false);
    expect(s.calls()).toEqual([]);
  });

  // The installer refuses pigo on Windows.
  const pigoRun = onWindows ? test.skip : run;

  pigoRun("--only pigo honors PIGO_SKILLS_DIR and keeps an existing skill on reinstall", () => {
    const skills = join(realpathSync(scratch("pigo-skills-")), "pigo skills");
    const s = sandbox({}, { PIGO_SKILLS_DIR: skills });
    const personal = join(skills, "bro", "SKILL.md");
    mkdirSync(dirname(personal), { recursive: true });
    writeFileSync(personal, "personal skill");
    expect(s.open("--only", "pigo").code).toBe(0);
    const second = s.open("--only", "pigo");
    expect(second.code).toBe(0);
    expect(second.out).toMatch(/pigo\s+skipped/);
    expect(readFileSync(personal, "utf8")).toBe("personal skill");
    expect(realpathSync(join(skills, "poteto-mode"))).toBe(realpathSync(join(s.staged, "skills", "poteto-mode")));
    expect(existsSync(join(s.home, ".agents"))).toBe(false);
    const plugin = join(s.home, ".pigo", "plugins", "pstack.mjs");
    expect(readFileSync(plugin, "utf8")).toBe(readFileSync(join(s.staged, "pigo", "plugin.mjs"), "utf8"));
    expect(statSync(plugin).mode & 0o111).not.toBe(0);
    expect(JSON.parse(readFileSync(join(s.home, ".pigo", "plugins", "pstack.json"), "utf8"))).toEqual({ skillsDir: skills });
    expect(s.calls()).toEqual([]);
  });

  const pigoHook = (s) => `sh '${s.staged}/hooks/session-start.sh' pigo || exit 1`;
  const pigoConfig = (s, text) => {
    const path = join(s.home, ".pigo", "config.json");
    if (text !== undefined) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    return path;
  };

  pigoRun("--only pigo creates a private config.json that holds only its routing hook", () => {
    const s = sandbox();
    expect(s.open("--only", "pigo").code).toBe(0);
    const config = pigoConfig(s);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: pigoHook(s) }] }] },
    });
    expect(statSync(config).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(config)).sort()).toEqual(["config.json", "plugins"]);
  });

  pigoRun("--only pigo keeps the user's config.json settings, link, and mode, and replaces only its own hook", () => {
    const s = sandbox();
    const mine = { hooks: [{ command: "echo keep" }] };
    const stale = { hooks: [{ type: "command", command: "sh '/old/hooks/session-start.sh' pigo || exit 1" }] };
    const config = pigoConfig(s, "");
    const target = join(s.root, "dotfiles.json");
    writeFileSync(target, JSON.stringify({ model: "m", hooks: { SessionStart: [stale], PreToolUse: [mine], UserPromptSubmit: [{ hooks: [...mine.hooks, ...stale.hooks] }, stale] } }), { mode: 0o640 });
    rmSync(config);
    symlinkSync(target, config);
    expect(s.open("--only", "pigo").code).toBe(0);
    const once = readFileSync(config, "utf8");
    expect(JSON.parse(once)).toEqual({
      model: "m",
      hooks: { PreToolUse: [mine], UserPromptSubmit: [mine, { hooks: [{ type: "command", command: pigoHook(s) }] }] },
    });
    expect(realpathSync(config)).toBe(target);
    expect(statSync(target).mode & 0o777).toBe(0o640);
    expect(s.open("--only", "pigo").code).toBe(0);
    expect(readFileSync(config, "utf8")).toBe(once);
  });

  pigoRun("--only pigo fails and keeps a config.json that links to a missing file", () => {
    const s = sandbox();
    const config = pigoConfig(s, "");
    rmSync(config);
    symlinkSync(join(s.root, "missing.json"), config);
    const r = s.open("--only", "pigo");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${config} is a link to a missing file`);
    expect(lstatSync(config).isSymbolicLink()).toBe(true);
  });

  pigoRun("--only pigo fails and leaves a config.json it cannot merge into unchanged", () => {
    const s = sandbox();
    for (const text of ['{"apiKey": "SECRET",}', "[]", '{"hooks": []}', '{"hooks": {"UserPromptSubmit": {}}}']) {
      const config = pigoConfig(s, text);
      const r = s.open("--only", "pigo");
      expect(r.code).toBe(1);
      expect(r.out).toContain(`${config} was left unchanged`);
      expect(r.out + r.err).not.toContain("SECRET");
      expect(readFileSync(config, "utf8")).toBe(text);
    }
  });

  run("--only skills links every skill into ~/.agents/skills", () => {
    const s = sandbox();
    const r = s.open("--only", "skills");
    expect(r.code).toBe(0);
    const skills = readdirSync(join(s.staged, "skills"));
    expect(skills).toContain("poteto-mode");
    for (const skill of skills) {
      expect(realpathSync(join(s.home, ".agents", "skills", skill))).toBe(
        realpathSync(join(s.staged, "skills", skill)),
      );
    }
  });

  run("a rerun converges to the same state", () => {
    const s = sandbox();
    const everything = ["--only", "claude,muse,minimax,agy,skills"];
    s.open(...everything);
    const before = readdirSync(join(s.home, ".agents", "skills")).sort();
    const r = s.open(...everything);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(readdirSync(join(s.home, ".agents", "skills")).sort()).toEqual(before);
    expect(readdirSync(join(s.xdg, "open-pstack")).sort()).toEqual(["pstack", "pstack-agy"]);
    expect(existsSync(join(`${s.staged}-agy`, "agents"))).toBe(false);
    expect(existsSync(join(`${s.staged}-agy`, "hooks", "hooks.json"))).toBe(false);
    expect(existsSync(join(`${s.staged}-agy`, "hooks.json"))).toBe(true);
    expect(existsSync(join(`${s.staged}-agy`, "hooks", "session-start.sh"))).toBe(true);
    expect(existsSync(join(s.staged, "skills", "poteto-mode", "SKILL.md"))).toBe(true);
    expect(r.out).toMatch(/minimax\s+skipped/);
    expect(r.out).toMatch(/skills\s+skipped/);
  });

  run("one failing harness does not stop the others and sets exit 1", () => {
    const s = sandbox({ claude: 3 });
    const r = s.open("--yes");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/claude\s+failed \(exit 3\)/);
    expect(s.calls()).not.toContain("claude plugin install pstack@pstack-claude");
    expect(s.calls()).toContain("pi install git:github.com/michael-denyer/pstack-claude");
    expect(existsSync(join(s.minimax, "plugins", "pstack", ".claude-plugin", "plugin.json"))).toBe(true);
  });

  run("--only installs just the named harnesses", () => {
    const s = sandbox();
    const r = s.open("--only", "pi");
    expect(r.code).toBe(0);
    expect(s.calls()).toEqual(["pi install git:github.com/michael-denyer/pstack-claude"]);
    expect(existsSync(s.staged)).toBe(false);
  });

  run("--dry-run prints the steps and writes nothing", () => {
    const s = sandbox();
    const r = s.open("--yes", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("claude plugin install pstack@pstack-claude");
    expect(r.out).toContain(`muse plugins install ${s.staged}`);
    expect(s.calls()).toEqual([]);
    expect(readdirSync(s.home)).toEqual([]);
    expect(readdirSync(s.xdg)).toEqual([]);
    expect(existsSync(s.minimax)).toBe(false);
  });

  run("no terminal and no flags exits 2 with usage", () => {
    const s = sandbox();
    const r = s.open();
    expect(r.code).toBe(2);
    expect(r.err).toContain("Usage: open-pstack");
    expect(s.calls()).toEqual([]);
  });

  run("an empty --only= exits 2", () => {
    const s = sandbox();
    const r = s.open("--only=");
    expect(r.code).toBe(2);
    expect(r.err).toContain("--only needs a comma list of ids");
    expect(s.calls()).toEqual([]);
  });

  run("a comma-only or whitespace --only value exits 2", () => {
    for (const value of [",,,", "   "]) {
      const s = sandbox();
      const r = s.open("--only", value);
      expect(r.code).toBe(2);
      expect(r.err).toContain("--only needs a comma list of ids");
      expect(s.calls()).toEqual([]);
    }
  });

  run("staging replaces a broken symlink at the destination", () => {
    const s = sandbox();
    mkdirSync(dirname(s.staged), { recursive: true });
    symlinkSync(join(s.root, "missing-target"), s.staged);
    const r = s.open("--only", "skills");
    expect(r.code).toBe(0);
    expect(existsSync(join(s.staged, "skills", "poteto-mode", "SKILL.md"))).toBe(true);
    expect(readdirSync(dirname(s.staged))).toEqual(["pstack"]);
  });

  test.skipIf(onWindows)("MiniMax retries an interrupted copy and preserves the finished installation", () => {
    const s = sandbox();
    const source = join(s.root, "source");
    mkdirSync(source);
    const entry = join(source, "example");
    expect(spawnSync("mkfifo", [entry]).status).toBe(0);
    const [step] = HARNESSES.find((h) => h.id === "minimax").steps({ pluginDir: source, home: s.home, env: { MINIMAX_DATA_DIR: s.minimax } });
    const destination = step.to;
    expect(execute(step, {}).ok).toBe(false);
    expect(readdirSync(dirname(destination))).toEqual([]);

    rmSync(entry);
    writeFileSync(entry, "complete");
    expect(execute(step, {})).toEqual({ ok: true });
    expect(readFileSync(join(destination, "example"), "utf8")).toBe("complete");
    writeFileSync(join(destination, "example"), "user edit");
    expect(execute(step, {})).toMatchObject({ ok: true, skipped: true });
    expect(readFileSync(join(destination, "example"), "utf8")).toBe("user edit");
  });

  run("--only vibe installs under VIBE_HOME when the CLI is given one", () => {
    const vibeHome = scratch("open-pstack-vibe-home-");
    const s = sandbox({}, { VIBE_HOME: vibeHome });
    const r = s.open("--only", "vibe");
    expect(r.code).toBe(0);
    expect(existsSync(join(vibeHome, "plugins", "pstack", "plugin.json"))).toBe(true);
    expect(existsSync(join(s.home, ".vibe"))).toBe(false);
  });

  // Vibe expands a leading ~ in VIBE_HOME and resolves any other relative value
  // against its own working directory, which the installer cannot know, so it
  // installs under ~/.vibe and says so.
  run("--only vibe expands ~ in VIBE_HOME and warns when it ignores a relative one", () => {
    const absolute = join(tmpdir(), "vibe-home");
    for (const [value, home, warned] of [
      ["relative/vibe", ".vibe", true],
      ["~/vibe", "vibe", false],
      ["~/.vibe", ".vibe", false],
      ["", ".vibe", false],
      [absolute, null, false],
    ]) {
      const s = sandbox({}, { VIBE_HOME: value });
      const r = s.open("--only", "vibe", "--dry-run");
      expect(r.code).toBe(0);
      expect(r.out).toContain(`-> ${join(home === null ? absolute : join(s.home, home), "plugins", "pstack")}\n`);
      expect(r.out.includes("warning:")).toBe(warned);
      if (warned) expect(r.out).toContain(`warning: VIBE_HOME "${value}" is not an absolute path`);
    }
  });

  // A run whose renames both failed keeps the old copy in its staging folder,
  // since that copy is the only one left, so a failed run removes nothing. A
  // run still copying keeps its folder, and so does another destination.
  run("a successful staging run removes only the staging folders earlier runs of the same destination left", () => {
    const s = sandbox();
    const source = join(s.root, "source");
    mkdirSync(source);
    writeFileSync(join(source, "plugin.json"), "{}");
    const parent = join(s.root, "plugins");
    const dest = join(parent, "pstack");
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    const live = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
    try {
      const kept = join(parent, `.pstack-stage-${dead}-pstack-kept01`, "old");
      const stays = [`.pstack-stage-${live.pid}-pstack-live01`, `.pstack-stage-${dead}-pstack-agy-other1`, "other-plugin"];
      for (const dir of [kept, join(parent, ".pstack-stage-legacy", "new"), ...stays.map((name) => join(parent, name, "new"))]) {
        mkdirSync(dir, { recursive: true });
      }
      const step = { kind: "stage", from: source, to: dest };
      expect(execute({ ...step, from: join(s.root, "missing") }, {}).ok).toBe(false);
      expect(existsSync(kept)).toBe(true);
      expect(execute(step, {})).toEqual({ ok: true });
      expect(readdirSync(parent).sort()).toEqual([...stays, "pstack"].sort());
    } finally {
      live.kill();
    }
  });

  // A staging folder that cannot be removed must not fail the install.
  test.skipIf(onWindows || process.getuid?.() === 0)("a staging folder it cannot remove is reported and the install goes on", () => {
    const vibeHome = scratch("open-pstack-locked-vibe-");
    const s = sandbox({}, { VIBE_HOME: vibeHome });
    const locked = [join(s.xdg, "open-pstack"), join(vibeHome, "plugins")].map((parent) => join(parent, ".pstack-stage-locked", "new"));
    for (const dir of locked) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "plugin.json"), "{}");
      chmodSync(dir, 0o555);
    }
    try {
      const r = s.open("--only", "vibe");
      expect(r.code).toBe(0);
      for (const dir of locked) expect(r.out).toContain(`could not remove ${dirname(dir)}`);
      expect(existsSync(join(vibeHome, "plugins", "pstack", "plugin.json"))).toBe(true);
    } finally {
      for (const dir of locked) chmodSync(dir, 0o755);
    }
  });

  // Vibe loads every directory in its plugins folder and drops all plugins that
  // share a name, so a copy left by an interrupted run must not look like one.
  test.skipIf(onWindows)("a killed staging run leaves nothing that holds a manifest, and the next run removes it", () => {
    const s = sandbox();
    const source = join(s.root, "source");
    mkdirSync(join(source, ".claude-plugin"), { recursive: true });
    writeFileSync(join(source, ".claude-plugin", "plugin.json"), "{}");
    writeFileSync(join(source, "plugin.json"), "{}");
    const dest = join(s.root, "plugins", "pstack");
    // The add list yields once, so the kill lands after the whole tree is copied.
    const script = `
      import { stagePlugin } from ${JSON.stringify(join(repoRoot, "installer/lib/bundle.mjs"))};
      const add = { *[Symbol.iterator]() { yield { from: "plugin.json", to: "native.json" }; process.kill(process.pid, "SIGKILL"); } };
      stagePlugin(${JSON.stringify(source)}, ${JSON.stringify(dest)}, { add });
    `;
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(r.signal).toBe("SIGKILL");
    const parent = dirname(dest);
    const leftovers = readdirSync(parent);
    expect(leftovers.length).toBeGreaterThan(0);
    for (const entry of leftovers) {
      expect(existsSync(join(parent, entry, "plugin.json"))).toBe(false);
      expect(existsSync(join(parent, entry, ".claude-plugin"))).toBe(false);
    }
    expect(execute({ kind: "stage", from: source, to: dest }, {})).toEqual({ ok: true });
    expect(readdirSync(parent)).toEqual(["pstack"]);
  });

  run("a staging failure exits 1 and leaves no partial copy", () => {
    const s = sandbox();
    writeFileSync(join(s.xdg, "open-pstack"), "a file where the data dir should be");
    const r = s.open("--only", "skills");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Could not stage the plugin");
    expect(existsSync(join(s.home, ".agents"))).toBe(false);
  });

  run("an unknown harness id exits 2", () => {
    const r = sandbox().open("--only", "nope");
    expect(r.code).toBe(2);
    expect(r.err).toContain("unknown harness id: nope");
  });

  run("stages the plugin when installed under node_modules", () => {
    const s = sandbox();
    const pkg = join(s.root, "node_modules", "open-pstack");
    mkdirSync(pkg, { recursive: true });
    for (const name of ["bin", "lib", "package.json"]) {
      cpSync(join(repoRoot, "installer", name), join(pkg, name), { recursive: true });
    }
    cpSync(join(repoRoot, "plugins/pstack"), join(pkg, "plugin"), {
      recursive: true,
      filter: (src) => !src.split(sep).includes("node_modules"),
    });
    const r = spawnSync(nodePath(), [join(pkg, "bin/open-pstack.mjs"), "--only", "skills"], {
      env: userEnv(s.home, { PATH: dirname(nodePath()), XDG_DATA_HOME: s.xdg }),
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(existsSync(join(s.staged, "skills", "poteto-mode", "SKILL.md"))).toBe(true);
    expect(realpathSync(join(s.home, ".agents", "skills", "poteto-mode"))).toBe(
      realpathSync(join(s.staged, "skills", "poteto-mode")),
    );
  });

  // Homebrew builds from the GitHub tag tarball, which keeps git's file mode;
  // npm sets the bit itself, so only this catches a 644 bin.
  test("the bin is committed executable", () => {
    const r = spawnSync("git", ["-C", repoRoot, "ls-files", "-s", "installer/bin/open-pstack.mjs"], {
      encoding: "utf8",
    });
    expect(r.stdout.split(" ")[0]).toBe("100755");
  });

  // npm pack runs prepack, which stages the plugin and the repository's notices
  // into installer/. A relative link in a shipped Markdown file must land on a
  // file the tarball carries, so NOTICE.md's links to other repository files
  // point at the release's tag instead. The same test executes the packed CLI
  // against throwaway homes for Vibe and Antigravity and checks the final
  // installed artifacts directly. It packs a copy of the repository, because
  // other test files read this checkout while it runs.
  test("the npm tarball resolves every Markdown link and installs Vibe and Antigravity end to end", () => {
    const repo = scratch("open-pstack-repo-");
    const installer = join(repo, "installer");
    const tarball = scratch("open-pstack-tarball-");
    const npmCache = scratch("open-pstack-npm-cache-");
    const packed = ["installer/bin", "installer/lib", "installer/scripts", "installer/package.json", "plugins/pstack"];
    const notices = ["LICENSE", "LICENSE-cursor-team-kit", "LICENSE-thermos", "NOTICE.md", "NOTICE-skills.md"];
    for (const path of [...packed, ...notices]) {
      cpSync(join(repoRoot, path), join(repo, path), { recursive: true, filter: withoutNodeModules(repoRoot) });
    }
    const packEnv = { ...process.env, npm_config_cache: npmCache };
    const pack = onWindows
      ? spawnSync("npm pack --dry-run --json --ignore-scripts=false", { cwd: installer, env: packEnv, encoding: "utf8", shell: true })
      : spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts=false"], { cwd: installer, env: packEnv, encoding: "utf8" });
    expect({ status: pack.status, err: pack.status === 0 ? "" : (pack.error?.message ?? pack.stderr) }).toEqual({ status: 0, err: "" });
    const [{ version, files }] = JSON.parse(pack.stdout);
    for (const { path } of files) {
      mkdirSync(dirname(join(tarball, path)), { recursive: true });
      cpSync(join(installer, path), join(tarball, path));
    }
    let problems = null;
    try {
      validateSkillsTree(tarball);
    } catch (error) {
      problems = error.message;
    }
    expect(problems).toBeNull();
    expect(readFileSync(join(tarball, "NOTICE.md"), "utf8")).toContain(
      `](https://github.com/michael-denyer/pstack-claude/blob/v${version}/CHANGES.md)`,
    );
    // Code spans are not links, so the link rewrite leaves them. They name
    // repository paths, including ones outside plugin/, and the staged copy
    // says so on its first line. The repository's own notices stay as written.
    const pathNote = `Backticked paths are repository paths at [this release](https://github.com/michael-denyer/pstack-claude/tree/v${version}). This package holds \`plugins/pstack/\` as \`plugin/\`.`;
    const notice = readFileSync(join(tarball, "NOTICE.md"), "utf8");
    const skillsNotice = readFileSync(join(tarball, "NOTICE-skills.md"), "utf8");
    expect(notice.startsWith(`${pathNote}\n`)).toBe(true);
    expect(skillsNotice.startsWith(`${pathNote}\n`)).toBe(true);
    expect(notice).toContain("`plugins/pstack/.codex-plugin/plugin.json`");
    expect(notice).toContain("`.agents/plugins/marketplace.json`");
    expect(skillsNotice).toContain("`tools/forks.json`");
    expect(readFileSync(join(repo, "NOTICE.md"), "utf8").includes(pathNote)).toBe(false);
    expect(readFileSync(join(repo, "NOTICE-skills.md"), "utf8").includes(pathNote)).toBe(false);

    // Run the actual packed CLI into throwaway homes for Vibe (tilde VIBE_HOME,
    // rerun convergence, relative fallback) and Antigravity (agents excluded).
    const packedCli = join(tarball, "bin", "open-pstack.mjs");
    const runPacked = (extraEnv, ...args) => {
      const s = sandbox({}, extraEnv);
      const r = spawnSync(nodePath(), [packedCli, ...args], {
        env: userEnv(s.home, {
          PATH: [join(s.root, "b in&"), dirname(nodePath())].join(delimiter),
          XDG_DATA_HOME: s.xdg,
          MINIMAX_DATA_DIR: s.minimax,
          ...extraEnv,
        }),
        encoding: "utf8",
        input: "",
      });
      return { s, code: r.status, out: r.stdout, err: r.stderr };
    };

    const expectedAgents = readdirSync(join(repoRoot, "plugins/pstack/agents"))
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.replace(/\.md$/, ".toml"))
      .sort();
    const expectedVibeManifest = readFileSync(join(repoRoot, "plugins/pstack/vibe/plugin.json"), "utf8");

    const vibeTilde = runPacked({ VIBE_HOME: "~/example" }, "--only", "vibe");
    expect({ code: vibeTilde.code, err: vibeTilde.err }).toEqual({ code: 0, err: "" });
    const vibeDest = join(vibeTilde.s.home, "example", "plugins", "pstack");
    expect(readFileSync(join(vibeDest, "plugin.json"), "utf8")).toBe(expectedVibeManifest);
    expect(existsSync(join(vibeDest, "ai.mistral.vibe", "hooks.toml"))).toBe(true);
    expect(readdirSync(join(vibeDest, "ai.mistral.vibe", "agents")).sort()).toEqual(expectedAgents);
    expect(existsSync(join(vibeDest, "skills", "poteto-mode", "SKILL.md"))).toBe(true);
    expect(existsSync(join(vibeDest, "hooks", "session-start.sh"))).toBe(true);
    expect(existsSync(join(vibeDest, "hooks", "session-start.ps1"))).toBe(true);
    // Rerun converges without nesting pstack/pstack.
    const vibeRerun = spawnSync(nodePath(), [packedCli, "--only", "vibe"], {
      env: userEnv(vibeTilde.s.home, {
        PATH: [join(vibeTilde.s.root, "b in&"), dirname(nodePath())].join(delimiter),
        XDG_DATA_HOME: vibeTilde.s.xdg,
        VIBE_HOME: "~/example",
      }),
      encoding: "utf8",
      input: "",
    });
    expect({ code: vibeRerun.status, err: vibeRerun.stderr }).toEqual({ code: 0, err: "" });
    expect(existsSync(join(vibeDest, "pstack"))).toBe(false);
    expect(readFileSync(join(vibeDest, "plugin.json"), "utf8")).toBe(expectedVibeManifest);

    const vibeRelative = runPacked({ VIBE_HOME: "relative/vibe" }, "--only", "vibe");
    expect({ code: vibeRelative.code, err: vibeRelative.err }).toEqual({ code: 0, err: "" });
    expect(vibeRelative.out).toContain('warning: VIBE_HOME "relative/vibe" is not an absolute path');
    expect(existsSync(join(vibeRelative.s.home, ".vibe", "plugins", "pstack", "plugin.json"))).toBe(true);
    expect(existsSync(join(vibeRelative.s.home, "relative"))).toBe(false);

    const agyPacked = runPacked({}, "--only", "agy");
    expect({ code: agyPacked.code, err: agyPacked.err }).toEqual({ code: 0, err: "" });
    const agyDest = `${agyPacked.s.staged}-agy`;
    expect(agyPacked.s.argvs()).toEqual([["agy", "plugin", "install", agyDest]]);
    expect(existsSync(join(agyDest, "agents"))).toBe(false);
    expect(existsSync(join(agyDest, "hooks", "hooks.json"))).toBe(false);
    expect(existsSync(join(agyDest, ".antigravity-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(agyDest, "hooks.json"))).toBe(true);
    expect(existsSync(join(agyDest, "hooks", "session-start.sh"))).toBe(true);
    expect(existsSync(join(agyDest, "skills", "principle-laziness-protocol", "agents", "openai.yaml"))).toBe(true);
  }, 60000);

  test("stagePlugin excludes relative paths while preserving root hooks.json, sibling hook scripts, and nested same-name dirs", () => {
    const root = scratch("open-pstack-stage-exclude-");
    const source = join(root, "source");
    const dest = join(root, "dest");
    for (const rel of [
      "agents/poteto-agent.md",
      "hooks.json",
      "hooks/hooks.json",
      "hooks/session-start.sh",
      "skills/example/agents/openai.yaml",
    ]) {
      const file = join(source, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${rel}\n`);
    }
    expect(stagePlugin(source, dest, { exclude: ["agents", "hooks/hooks.json"] })).toEqual([]);
    expect(existsSync(join(dest, "agents"))).toBe(false);
    expect(existsSync(join(dest, "hooks", "hooks.json"))).toBe(false);
    expect(existsSync(join(dest, "hooks.json"))).toBe(true);
    expect(existsSync(join(dest, "hooks", "session-start.sh"))).toBe(true);
    expect(existsSync(join(dest, "skills", "example", "agents", "openai.yaml"))).toBe(true);
  });

  test("stagePlugin rejects non-canonical exclude entries and add targets that collide with exclude", () => {
    const root = scratch("open-pstack-stage-invalid-");
    const source = join(root, "source");
    const dest = join(root, "dest");
    mkdirSync(join(source, "hooks"), { recursive: true });
    writeFileSync(join(source, "hooks", "hooks.json"), "{}\n");
    for (const bad of ["", "hooks/", "./hooks/hooks.json", "/hooks/hooks.json", "hooks/../hooks/hooks.json", "hooks\\hooks.json"]) {
      expect(() => stagePlugin(source, dest, { exclude: [bad] })).toThrow(bad);
      expect(existsSync(dest)).toBe(false);
    }
    for (const add of [
      [{ from: "hooks/hooks.json", to: "hooks/hooks.json" }],
      [{ from: "hooks", to: "hooks" }],
    ]) {
      expect(() => stagePlugin(source, dest, { exclude: ["hooks/hooks.json"], add })).toThrow("hooks/hooks.json");
      expect(existsSync(dest)).toBe(false);
    }
    expect(() => stagePlugin(source, dest, { exclude: ["hooks"], add: [{ from: "hooks/hooks.json", to: "hooks/hooks.json" }] })).toThrow(
      'add target "hooks/hooks.json" conflicts with excluded path "hooks"',
    );
    expect(existsSync(dest)).toBe(false);
    expect(() => stagePlugin(source, dest, { add: [{ from: "hooks/hooks.json", to: "./hooks/hooks.json" }] })).toThrow(
      'add target "./hooks/hooks.json" must be a canonical POSIX relative path',
    );
    expect(existsSync(dest)).toBe(false);
  });

  test("agy harness stage step stages plugins/pstack without agents or hooks/hooks.json", () => {
    const root = scratch("open-pstack-agy-stage-");
    const pluginDir = join(repoRoot, "plugins", "pstack");
    const [stageStep] = HARNESSES.find((h) => h.id === "agy").steps({ ...ctx, pluginDir });
    const dest = join(root, "pstack-agy");
    expect(execute({ ...stageStep, to: dest }, ctx)).toEqual({ ok: true });
    expect(existsSync(join(dest, "agents"))).toBe(false);
    expect(existsSync(join(dest, "hooks", "hooks.json"))).toBe(false);
    expect(existsSync(join(dest, "hooks.json"))).toBe(true);
    expect(existsSync(join(dest, "hooks", "session-start.sh"))).toBe(true);
    expect(existsSync(join(dest, "skills", "principle-laziness-protocol", "agents", "openai.yaml"))).toBe(true);
  });

  run("--version prints the repo version", () => {
    const version = readFileSync(join(repoRoot, "VERSION"), "utf8").trim();
    expect(sandbox().open("--version").out.trim()).toBe(version);
  });
});
