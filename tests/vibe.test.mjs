import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { vibeDescription, vibeModelNamesSection } from "../tools/harnesses/vibe.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const runtime = RUNTIMES.find((row) => row.name === "Vibe");

test("Vibe Model names are generated from configured roles and panels", () => {
  const models = loadModels();
  expect(runtime.modelNames).toBe(vibeModelNamesSection);
  const text = runtime.modelNames(models);
  for (const skill of roleSkills(models)) expect(text).toContain(`\`${skill}\``);

  const fixture = runtime.modelNames({
    roles: [
      { skill: "vibe-fixture-worker", tier: "worker" },
      { skill: "vibe-fixture-panel", tier: "panel" },
      { skill: "vibe-fixture-panel", tier: "panel" },
    ],
  });
  expect(fixture).toContain("`vibe-fixture-worker`");
  expect(fixture).toContain("Diverse-model panels (`vibe-fixture-panel`)");
  expect(fixture).not.toContain("`arena`");
  expect(fixture).not.toContain("`architect`");
});

test("Vibe has no per-call model field, so the section names the agent configuration instead", () => {
  const text = runtime.modelNames(loadModels());
  expect(text).toContain("`agents.spawn` has no model field");
  expect(text).toContain("`config_name`");
  expect(text).toContain("`${VIBE_HOME:-~/.vibe}/agents/`");
  expect(text).toContain("`${VIBE_HOME:-~/.vibe}/pstack-models.md`");
});

test("the Vibe manifest describes the port to Vibe, not Claude Code", () => {
  const { description } = JSON.parse(readFileSync(join(repoRoot, "plugins/pstack/vibe/plugin.json"), "utf8"));
  expect(description).toContain("Ported from cursor/plugins/pstack to Vibe.");
  expect(description).not.toContain("Claude Code");
});

test("the Vibe build carries the native manifest, the routing hook, and one document per agent", () => {
  const build = join(repoRoot, "plugins/pstack/vibe");
  const manifest = JSON.parse(readFileSync(join(build, "plugin.json"), "utf8"));
  expect(manifest.name).toBe("pstack");
  expect(manifest.extensions["ai.mistral.vibe"].schemaVersion).toBe(1);

  const hooks = readFileSync(join(build, "ai.mistral.vibe/hooks.toml"), "utf8");
  expect(hooks).toContain('type = "session_start"');
  expect(hooks).toContain("session-start.sh");
  // Vibe's session staging drops the executable bit, so the hook runs the
  // script through sh rather than executing it directly.
  expect(Bun.TOML.parse(hooks).hooks[0].command).toContain(' ; sh "$PLUGIN_ROOT/hooks/session-start.sh" vibe # ');

  const documents = readdirSync(join(build, "ai.mistral.vibe/agents")).sort();
  const agents = readdirSync(join(repoRoot, "plugins/pstack/agents"))
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.replace(/\.md$/, ".toml"))
    .sort();
  expect(documents).toEqual(agents);
});

test("a description over Vibe's 300-character limit is cut at a sentence boundary", () => {
  const first = `${"a".repeat(200)}.`;
  expect(vibeDescription(`${first} ${"b".repeat(200)}.`, "fixture")).toBe(first);
  expect(vibeDescription("short.", "fixture")).toBe("short.");
  expect(() => vibeDescription(`${"c".repeat(301)}.`, "fixture")).toThrow("300-character");
});
