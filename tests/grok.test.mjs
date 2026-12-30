import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateGrokPlugin } from "../tools/harnesses/grok.mjs";
import { agentSkills } from "../tools/plugin-layout.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";

const root = mkdtempSync(join(tmpdir(), "pstack-grok-"));
const plugin = "plugins/pstack";
const file = (path, contents = "") => {
  const full = join(root, plugin, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, contents);
};
const manifest = { name: "pstack", skills: ["./skills", "./grok/skills"] };
const options = {
  pathExists: (path) => existsSync(join(root, path)),
  agentSkills: (path) => agentSkills(join(root, path)),
};
afterAll(() => rmSync(root, { recursive: true, force: true }));

const runtime = RUNTIMES.find((row) => row.name === "Grok Build");
const mapping = readFileSync(new URL(`../${runtime.tools}`, import.meta.url), "utf8");
const note = (skill) => mapping.split("\n").find((line) => line.startsWith(`| \`${skill}\` |`)) ?? "";

test("Grok transcript skills use scoped ACP history and distinguish an audit from reflection", () => {
  for (const skill of ["automate-me", "recall", "reflect", "show-me-your-work"]) {
    expect(note(skill)).toContain("[Grok history](#session-history)");
  }
  expect(mapping).toContain("<encoded-cwd>/<session-id>/updates.jsonl");
  expect(mapping).toContain("printing `GROK_SESSION_ID` with `run_terminal_command`");
  expect(mapping).toContain("`/session-info`");
  expect(mapping).toContain("`session_kind` in `summary.json` starts with `subagent`");
  expect(note("recall")).toContain("read `GROK_SESSION_ID` before fanning out");
  expect(note("recall")).toContain("If it is unset, do not guess which session is current.");
  expect(mapping).toContain("`.cwd`");
  expect(mapping).toContain("`~/.grok/daemon/run/<name>`");
  expect(mapping).toContain("Never guess by title or recency");
  expect(note("reflect")).toContain("conversation in context");
  expect(note("show-me-your-work")).toContain("audit could not read the transcript");
  expect(note("show-me-your-work")).toContain("Attention section still apply");
  expect(note("show-me-your-work")).not.toContain("conversation in context");
});

test("Grok automate-me looks for a mode skill in Grok's own skill folders", () => {
  const row = note("automate-me");
  expect(row).toContain("under `.grok/skills/` and `${GROK_HOME:-~/.grok}/skills/`");
  expect(row).toContain("Skip project `.claude/skills/`");
});

test("Grok reflect needs approval before changing the destination of a private skill", () => {
  const row = note("reflect");
  expect(row).toContain("`${GROK_HOME:-~/.grok}/skills/<skill>/`");
  expect(row).toContain("Resolve symlinks");
  expect(row).toContain("ask for approval before changing destinations");
  expect(row).toContain("`pstack:<skill>`");
});

test("Grok packaging requires both skill trees and valid routing frontmatter", () => {
  file("skills/poteto-mode/SKILL.md");
  file("grok/skills/pstack-routing/SKILL.md", "---\nname: pstack-routing\ndescription: Route tasks\n---\n");
  expect(() => validateGrokPlugin(manifest, options)).not.toThrow();
  expect(() => validateGrokPlugin({ ...manifest, skills: ["./grok/skills"] }, options)).toThrow("both skill directories");
  file("grok/skills/pstack-routing/SKILL.md", "---\nname: wrong\ndescription: Route tasks\n---\n");
  expect(() => validateGrokPlugin(manifest, options)).toThrow("frontmatter name");
  file("grok/skills/pstack-routing/SKILL.md", "---\nname: pstack-routing\n---\n");
  expect(() => validateGrokPlugin(manifest, options)).toThrow("no description");
  rmSync(join(root, plugin, "grok/skills/pstack-routing/SKILL.md"));
  expect(() => validateGrokPlugin(manifest, options)).toThrow("pstack-routing/SKILL.md");
});
