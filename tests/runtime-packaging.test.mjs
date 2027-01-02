// Runtime packaging contracts: manifests and hook commands.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGY_HOOKS, validateAgyManifest } from "../tools/harnesses/agy.mjs";
import { validateCodexMarketplace } from "../tools/harnesses/codex.mjs";
import { validateCopilotManifest } from "../tools/harnesses/copilot.mjs";
import { MUSE_HOOKS, validateMuseManifest } from "../tools/harnesses/muse.mjs";
import { validatePiPackage } from "../tools/harnesses/pi.mjs";
import { validateHooks } from "../tools/hook-schema.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("validateCodexMarketplace", () => {
  const manifest = (plugins) => JSON.stringify({ plugins });
  test("needs one entry whose name matches and whose path exists", () => {
    const ok = { name: "pstack", source: { path: "./plugins/pstack" } };
    expect(() =>
      validateCodexMarketplace(manifest([ok]), { expectedName: "pstack", pathExists: () => true }),
    ).not.toThrow();
    expect(() => validateCodexMarketplace(manifest([]), { expectedName: "pstack", pathExists: () => true })).toThrow(
      "expected 1 plugin entry, found 0",
    );
    expect(() =>
      validateCodexMarketplace(manifest([{ ...ok, name: "other" }]), { expectedName: "pstack", pathExists: () => true }),
    ).toThrow('plugin name "other" != Codex manifest name "pstack"');
    expect(() => validateCodexMarketplace(manifest([ok]), { expectedName: "pstack", pathExists: () => false })).toThrow(
      "does not resolve to a directory",
    );
  });
});

describe("validateCopilotManifest", () => {
  const claude = { name: "pstack" };
  const ok = { name: "pstack", hooks: "hooks/copilot-hooks.json" };
  test("needs the Claude Code name and a hooks file that exists", () => {
    const pathExists = (rel) => rel === "plugins/pstack/hooks/copilot-hooks.json";
    expect(() => validateCopilotManifest(ok, { claude, pathExists })).not.toThrow();
    expect(() => validateCopilotManifest({ ...ok, name: "other" }, { claude, pathExists })).toThrow(
      'name "other" != Claude Code manifest name "pstack"',
    );
    expect(() => validateCopilotManifest({ ...ok, hooks: "hooks/nope.json" }, { claude, pathExists })).toThrow(
      'hooks "hooks/nope.json" is not a file in the plugin',
    );
    expect(() => validateCopilotManifest({ name: "pstack" }, { claude, pathExists })).toThrow("is not a file in the plugin");
  });
});

describe("validateAgyManifest", () => {
  const manifest = { name: "pstack", logo: "assets/pstack-icon.png" };
  const options = {
    claude: { name: "pstack" },
    exclude: ["agents", "hooks/hooks.json"],
    read: () => JSON.stringify(AGY_HOOKS),
    statOf: (rel) => [manifest.logo, "hooks/session-start.sh", "hooks/session-start.ps1"].includes(rel) ? { mode: 0o755, isFile: () => true } : null,
  };

  test("checks the native manifest and its routing command", () => {
    expect(() => validateAgyManifest(manifest, options)).not.toThrow();
    expect(() => validateAgyManifest({ ...manifest, name: "other" }, options)).toThrow("!= Claude Code manifest name");
    expect(() => validateAgyManifest({ ...manifest, logo: "missing.png" }, options)).toThrow("missing.png is not a file");
    expect(() => validateAgyManifest(manifest, { ...options, read: () => "{}" })).toThrow("pstack-routing.SessionStart");
    expect(() => validateAgyManifest(manifest, { ...options, exclude: ["hooks/hooks.json"] })).toThrow('must exclude "agents"');
    expect(() => validateAgyManifest(manifest, { ...options, exclude: ["agents"] })).toThrow('must exclude "hooks/hooks.json"');
    expect(() => validateAgyManifest(manifest, { ...options, exclude: ["agents", "hooks/hooks.json", "hooks"] })).toThrow('is excluded by "hooks"');
    expect(() => validateAgyManifest(manifest, { ...options, exclude: ["agents", "hooks/hooks.json", "hooks/session-start.sh"] })).toThrow('is excluded by "hooks/session-start.sh"');
    expect(() => validateAgyManifest(manifest, { ...options, exclude: ["agents", "hooks/hooks.json", "hooks/session-start.ps1"] })).toThrow('is excluded by "hooks/session-start.ps1"');
    for (const bad of ["", "hooks/", "./hooks/hooks.json", "/hooks/hooks.json", "hooks/../hooks/hooks.json", "hooks\\hooks.json"]) {
      expect(() => validateAgyManifest(manifest, { ...options, exclude: ["agents", "hooks/hooks.json", bad] })).toThrow(
        `exclude entry "${bad}" must be a canonical POSIX relative path`,
      );
    }
    for (const logo of ["./assets/pstack-icon.png", "/assets/pstack-icon.png", "assets\\pstack-icon.png", "assets/../assets/pstack-icon.png"]) {
      expect(() => validateAgyManifest({ ...manifest, logo }, options)).toThrow(
        `logo "${logo}" must be a canonical POSIX relative path`,
      );
    }
  });

  test("requires the hook scripts on every host and execute bits on POSIX", () => {
    const plain = { ...options, statOf: () => ({ mode: 0o644, isFile: () => true }) };
    expect(() => validateAgyManifest(manifest, plain)).toThrow("hooks/session-start.sh is not executable");
    expect(() => validateAgyManifest(manifest, { ...plain, checkExecutable: false })).not.toThrow();
    const missingSh = { ...options, statOf: (rel) => rel === manifest.logo || rel === "hooks/session-start.ps1" ? options.statOf(rel) : null };
    expect(() => validateAgyManifest(manifest, { ...missingSh, checkExecutable: false })).toThrow("hooks/session-start.sh is not a file");
    const missingPs1 = { ...options, statOf: (rel) => rel === manifest.logo || rel === "hooks/session-start.sh" ? options.statOf(rel) : null };
    expect(() => validateAgyManifest(manifest, { ...missingPs1, checkExecutable: false })).toThrow("hooks/session-start.ps1 is not a file");
  });
});

describe("validateMuseManifest", () => {
  const claude = { name: "pstack" };
  const ok = {
    name: "pstack",
    schemaVersion: 1,
    compat: { source: "native", manifestDir: ".muse-plugin" },
    capabilities: {
      skills: [{ id: "poteto-mode", path: "skills/poteto-mode/SKILL.md", enabledDefault: true }],
      commands: [],
    },
  };
  const files = new Set(["skills/poteto-mode/SKILL.md", "models.json", ...MUSE_HOOKS.map(({ script }) => script)].map((rel) => `plugins/pstack/${rel}`));
  const pathExists = (rel) => files.has(rel);
  test("needs the Claude Code name, native compat, existing paths, and each hook script", () => {
    expect(() => validateMuseManifest(ok, { claude, pathExists })).not.toThrow();
    expect(() => validateMuseManifest({ ...ok, name: "other" }, { claude, pathExists })).toThrow(
      'name "other" != Claude Code manifest name "pstack"',
    );
    expect(() => validateMuseManifest({ ...ok, schemaVersion: 2 }, { claude, pathExists })).toThrow("is not 1");
    expect(() => validateMuseManifest({ ...ok, compat: { source: "claude", manifestDir: ".claude-plugin" } }, { claude, pathExists })).toThrow(
      "native .muse-plugin manifest",
    );
    const badPath = structuredClone(ok);
    badPath.capabilities.skills[0].path = "skills/nope/SKILL.md";
    expect(() => validateMuseManifest(badPath, { claude, pathExists })).toThrow("is not a file in the plugin");
    const noScript = (rel) => rel !== "plugins/pstack/hooks/session-start.ps1" && pathExists(rel);
    expect(() => validateMuseManifest(ok, { claude, pathExists: noScript })).toThrow(
      '"session-start-windows" runs hooks/session-start.ps1, which is not in the plugin',
    );
    const noModels = (rel) => rel !== "plugins/pstack/models.json" && pathExists(rel);
    expect(() => validateMuseManifest(ok, { claude, pathExists: noModels })).toThrow("reads models.json, which is not in the plugin");
  });

  test("rejects a command whose id duplicates a skill id", () => {
    const dup = structuredClone(ok);
    dup.capabilities.commands = [{ id: "poteto-mode", path: "skills/poteto-mode/SKILL.md" }];
    expect(() => validateMuseManifest(dup, { claude, pathExists })).toThrow("duplicates a skill id");
  });
});

describe("manifests", () => {
  const json = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), "utf8"));
  const claude = json("plugins/pstack/.claude-plugin/plugin.json");
  const codex = json("plugins/pstack/.codex-plugin/plugin.json");
  const claudeMarketplace = json(".claude-plugin/marketplace.json");
  const codexMarketplace = json(".agents/plugins/marketplace.json");
  const piPackage = json("package.json");
  const copilot = json("plugins/pstack/.github/plugin/plugin.json");
  const muse = json("plugins/pstack/.muse-plugin/plugin.json");
  const kimi = json("kimi.plugin.json");

  test("the plugin and marketplace manifests agree on every fact they repeat", () => {
    const shared = ({ name, author, homepage, repository, license, keywords }) =>
      ({ name, author, homepage, repository, license, keywords });
    expect(Object.values(shared(claude))).not.toContain(undefined);
    expect(shared(codex)).toEqual(shared(claude));
    expect(claudeMarketplace.owner).toEqual(claude.author);
    expect(claudeMarketplace.plugins.map(({ name, source }) => [name, source])).toEqual([[claude.name, "./plugins/pstack"]]);
    expect(shared(piPackage)).toEqual({ ...shared(claude), keywords: ["pi-package", ...claude.keywords] });
    expect(piPackage.version).toBe(claude.version);
    expect({ ...shared(copilot), keywords: claude.keywords }).toEqual(shared(claude));
    expect(copilot.version).toBe(claude.version);
    expect(muse.name).toBe(claude.name);
    expect(muse.version).toBe(claude.version);
    expect(kimi.name).toBe(claude.name);
    expect(kimi.version).toBe(claude.version);
    expect(codexMarketplace.name).toBe(claudeMarketplace.name);
    expect(codexMarketplace.interface.displayName).toBe(codex.interface.displayName);
    expect(codexMarketplace.plugins.map(({ name, source, category }) => [name, source.path, category])).toEqual([
      [codex.name, claudeMarketplace.plugins[0].source, codex.interface.category],
    ]);
  });

  test("the Kimi system prompt carries the routing instruction and the mapping pointer", () => {
    const prompt = readFileSync(join(repoRoot, kimi.systemPromptPath), "utf8");
    expect(prompt).toContain("pstack:poteto-mode");
    expect(prompt).toContain(readFileSync(join(repoRoot, "plugins/pstack/hooks/session-start-context.md"), "utf8").trim());
    expect(prompt).toContain("kimi-tools.md");
  });

  test("every Build's copy of the routing mandate keeps the base mandate's criteria and routing paragraph", () => {
    const hooks = join(repoRoot, "plugins/pstack/hooks");
    const base = "session-start-context.md";
    const lines = readFileSync(join(hooks, base), "utf8").split("\n");
    const shared = lines.slice(lines.findIndex((l) => l.startsWith("- ")), lines.findIndex((l) => l.startsWith("It routes")) + 1).join("\n");
    const copies = readdirSync(hooks).filter(
      (file) => file !== base && file.endsWith(".md") && readFileSync(join(hooks, file), "utf8").includes("when a task meets any of these:"),
    );
    expect(shared.split("\n").length).toBeGreaterThan(3);
    expect(copies.length).toBeGreaterThanOrEqual(5);
    for (const copy of copies) expect({ copy, shared: readFileSync(join(hooks, copy), "utf8").includes(shared) }).toEqual({ copy, shared: true });
  });

  test("Kimi instructions locate the packaged mapping", () => {
    const prompt = readFileSync(join(repoRoot, kimi.systemPromptPath), "utf8");
    for (const instructions of [kimi.skillInstructions, prompt]) {
      const path = instructions.match(/<KIMI_CODE_HOME>\/plugins\/managed\/pstack\/([^`\s]+kimi-tools\.md)/)?.[1];
      expect(path).toBeDefined();
      expect(existsSync(join(repoRoot, path))).toBe(true);
    }
  });
});

// #265: Codex takes a root plugin.json whose $schema is an Agent Plugins one
// ahead of .codex-plugin/plugin.json, and loads no plugin hooks for that
// format (codex-rs plugin_namespace.rs find_plugin_manifest_path and
// loader.rs at rust-v0.162.1). This mirrors that lookup and returns the hook
// events Codex would register.
function codexHookEvents(read) {
  const root = read("plugin.json");
  if (root !== null && JSON.parse(root).$schema?.startsWith("https://agent-plugins.org/schemas/")) return [];
  const { hooks } = JSON.parse(read(".codex-plugin/plugin.json"));
  return Object.keys(JSON.parse(read(hooks)).hooks);
}

describe("Codex hook discovery", () => {
  const pluginRoot = join(repoRoot, "plugins/pstack");
  const shipped = (rel) => (existsSync(join(pluginRoot, rel)) ? readFileSync(join(pluginRoot, rel), "utf8") : null);

  test("Codex registers the shipped SessionStart hook", () => {
    expect(codexHookEvents(shipped)).toContain("SessionStart");
  });

  test("an Agent Plugins manifest at the plugin root hides the hooks, as 0.9.83 did", () => {
    const manifest = JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "pstack" });
    expect(codexHookEvents((rel) => (rel === "plugin.json" ? manifest : shipped(rel)))).toEqual([]);
  });
});

describe("validatePiPackage", () => {
  const ENTRY = "plugins/pstack/pi/index.ts";
  const manifest = (pi, extra = {}) => JSON.stringify({ name: "pstack", keywords: ["pi-package"], ...extra, pi });
  const good = { skills: ["./plugins/pstack/skills"], extensions: [`./${ENTRY}`] };
  const everything = () => true;

  test("accepts the skills tree and the extension entry when both exist", () => {
    expect(() => validatePiPackage(manifest(good), { pathExists: everything })).not.toThrow();
  });

  test("names each listed path that does not exist", () => {
    const pathExists = (rel) => rel !== "plugins/pstack/skill";
    expect(() =>
      validatePiPackage(manifest({ ...good, skills: ["./plugins/pstack/skill"] }), { pathExists }),
    ).toThrow("package.json: pi.skills names ./plugins/pstack/skill, which does not exist");
  });

  test("requires the skills tree and the extension entry", () => {
    expect(() => validatePiPackage(manifest({ ...good, skills: [] }), { pathExists: everything })).toThrow(
      "package.json: pi.skills must list ./plugins/pstack/skills",
    );
    const { extensions, ...skillsOnly } = good;
    expect(() => validatePiPackage(manifest(skillsOnly), { pathExists: everything })).toThrow(
      `package.json: pi.extensions must list ./${ENTRY}`,
    );
  });

  test("requires the pi-package keyword and no runtime dependencies", () => {
    expect(() => validatePiPackage(manifest(good, { keywords: [] }), { pathExists: everything })).toThrow(
      'package.json: keywords must include "pi-package"',
    );
    expect(() => validatePiPackage(manifest(good, { dependencies: { x: "1" } }), { pathExists: everything })).toThrow(
      "package.json: the Pi package has no runtime dependencies",
    );
  });
});

describe("validateHooks", () => {
  const hooks = (command, commandWindows, powershell) =>
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command, commandWindows, powershell }] }] } });
  const exec = { mode: 0o755 };
  const plain = { mode: 0o644 };

  test("accepts an executable script under the plugin root", () => {
    const statOf = (rel) => (rel === "hooks/session-start.sh" ? exec : null);
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"'), { statOf })).not.toThrow();
  });

  test("checks the script, not the runtime argument after it", () => {
    const cmd = hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" codex');
    const statOf = (rel) => (rel === "hooks/session-start.sh" ? exec : null);
    expect(() => validateHooks(cmd, { statOf })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: () => plain })).toThrow("hooks/session-start.sh is not executable");
    expect(() => validateHooks(cmd, { statOf: () => null, file: "hooks/codex-hooks.json" })).toThrow(
      "hooks/codex-hooks.json:\n  SessionStart: hooks/session-start.sh does not exist",
    );
  });

  test("checks references under the runtime's own root variable", () => {
    const statOf = (rel) => (rel === "hooks/session-start.sh" ? exec : null);
    const copilotCmd = hooks('"${COPILOT_PLUGIN_ROOT}/hooks/session-start.sh" copilot');
    expect(() => validateHooks(copilotCmd, { statOf, root: "COPILOT_PLUGIN_ROOT" })).not.toThrow();
    expect(() => validateHooks(copilotCmd, { statOf })).toThrow("command does not reference ${CLAUDE_PLUGIN_ROOT}");
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"'), { statOf, root: "COPILOT_PLUGIN_ROOT" })).toThrow(
      "command does not reference ${COPILOT_PLUGIN_ROOT}",
    );
  });

  test("names a missing or non-executable target", () => {
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/nope"'), { statOf: () => null })).toThrow(
      "SessionStart: hooks/nope does not exist",
    );
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"'), { statOf: () => plain })).toThrow(
      "hooks/session-start.sh is not executable",
    );
  });

  test("a host without POSIX execute bits still checks every hook path", () => {
    const cmd = hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"');
    expect(() => validateHooks(cmd, { statOf: () => plain, checkExecutable: false })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: () => null, checkExecutable: false })).toThrow(
      "SessionStart: hooks/session-start.sh does not exist",
    );
  });

  test("checks the Windows override path without requiring an executable bit for PowerShell", () => {
    const cmd = hooks(
      '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" codex',
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.ps1"',
    );
    const statOf = (rel) => rel.endsWith(".sh") ? exec : plain;
    expect(() => validateHooks(cmd, { statOf })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: (rel) => rel.endsWith(".sh") ? exec : null })).toThrow(
      "SessionStart: hooks/session-start.ps1 does not exist",
    );
  });

  test("checks a Copilot PowerShell override under the runtime's own root variable", () => {
    const root = "COPILOT_PLUGIN_ROOT";
    const sh = '"${COPILOT_PLUGIN_ROOT}/hooks/session-start.sh" copilot';
    const ps = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:COPILOT_PLUGIN_ROOT/hooks/session-start.ps1" copilot';
    const statOf = (rel) => (rel.endsWith(".sh") ? exec : plain);
    expect(() => validateHooks(hooks(sh, undefined, ps), { statOf, root })).not.toThrow();
    expect(() => validateHooks(hooks(sh, undefined, ps), { statOf: (rel) => (rel.endsWith(".sh") ? exec : null), root })).toThrow(
      "SessionStart: hooks/session-start.ps1 does not exist",
    );
    const otherRoot = 'powershell.exe -File "$env:CLAUDE_PLUGIN_ROOT/hooks/session-start.ps1"';
    expect(() => validateHooks(hooks(sh, undefined, otherRoot), { statOf, root })).toThrow("does not reference ${COPILOT_PLUGIN_ROOT}");
  });

  test("accepts exit 0 as the only PowerShell override that names no plugin file", () => {
    const root = "COPILOT_PLUGIN_ROOT";
    const sh = '"${COPILOT_PLUGIN_ROOT}/hooks/pre-tool-use.sh"';
    expect(() => validateHooks(hooks(sh, undefined, "exit 0"), { statOf: () => exec, root })).not.toThrow();
    for (const ps of [
      'powershell.exe -File "$env:COPILOT_PLUGN_ROOT/hooks/session-start.ps1" copilot',
      'powershell.exe -File "${COPILOT_PLUGIN_ROOT}/hooks/missing.ps1" copilot',
      "Write-Output allow",
    ]) {
      expect(() => validateHooks(hooks(sh, undefined, ps), { statOf: () => exec, root })).toThrow("does not reference ${COPILOT_PLUGIN_ROOT}");
    }
  });

  test("names a hook without a command, even when it has a Windows override", () => {
    const windows = 'powershell.exe -File "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.ps1"';
    for (const cmd of [hooks(undefined), hooks(undefined, windows)]) {
      expect(() => validateHooks(cmd, { statOf: () => plain })).toThrow(
        "SessionStart: hook must have required properties command",
      );
    }
  });

  test("faults a Windows override that is not a string and names the file", () => {
    const cmd = hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"', 5);
    expect(() => validateHooks(cmd, { statOf: () => exec, file: "hooks/codex-hooks.json" })).toThrow(
      "hooks/codex-hooks.json:\n  SessionStart: commandWindows must be string",
    );
  });

  test("faults a key no hook type documents, so a misspelt override is not dropped", () => {
    const hook = { type: "command", command: '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"', commandWindow: "x.ps1" };
    const cmd = JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } });
    expect(() => validateHooks(cmd, { statOf: () => exec })).toThrow("SessionStart: unknown key commandWindow");
  });

  test("accepts a prompt hook, which carries a prompt instead of a command", () => {
    const stop = (hook) => JSON.stringify({ hooks: { Stop: [{ hooks: [hook] }] } });
    expect(() => validateHooks(stop({ type: "prompt", prompt: "Review $ARGUMENTS" }), { statOf: () => null })).not.toThrow();
    expect(() => validateHooks(stop({ type: "prompt" }), { statOf: () => null })).toThrow(
      "Stop: hook must have required properties prompt",
    );
    expect(() => validateHooks(stop({ type: "webhook", command: "x" }), { statOf: () => null })).toThrow(
      'Stop: hook type "webhook" is not one of command, http, mcp_tool, prompt, agent',
    );
    expect(() => validateHooks(stop({ type: "constructor" }), { statOf: () => null })).toThrow(
      'Stop: hook type "constructor" is not one of command, http, mcp_tool, prompt, agent',
    );
  });

  test("faults an event whose value is not a list of matcher groups", () => {
    expect(() => validateHooks(JSON.stringify({ hooks: { SessionStart: {} } }), { statOf: () => exec })).toThrow(
      "hooks/hooks.json:\n  hooks.SessionStart must be array",
    );
  });

  test("a file the command reads only has to exist", () => {
    const cmd = hooks('cat "${CLAUDE_PLUGIN_ROOT}/hooks/session-start-context.md"');
    expect(() => validateHooks(cmd, { statOf: () => plain })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: () => null })).toThrow(
      "SessionStart: hooks/session-start-context.md does not exist",
    );
  });

  test("rejects a command that does not go through the plugin root", () => {
    expect(() => validateHooks(hooks("cat /etc/motd"), { statOf: () => exec })).toThrow(
      "does not reference ${CLAUDE_PLUGIN_ROOT}",
    );
  });
});

