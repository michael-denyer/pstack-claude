import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { withoutNodeModules } from "../installer/lib/bundle.mjs";
import { plan, PORTABLE_ASSETS, problems } from "../tools/generate.mjs";
import { codexModelNamesSection } from "../tools/harnesses/codex.mjs";
import { resolveModels } from "../tools/models.mjs";
import { agentSkills, publicSkills } from "../tools/plugin-layout.mjs";
import { validateProsePaths, validateSkillsTree, walk } from "../tools/validate-skills.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const skillsDir = join(repoRoot, "plugins/pstack/skills");
const requiredPortableFiles = [
  "poteto-mode/references/agents/comment-sicko.md",
  "poteto-mode/references/licenses/LICENSE",
  "poteto-mode/references/licenses/LICENSE-cursor-team-kit",
  "poteto-mode/references/licenses/LICENSE-thermos",
  "poteto-mode/references/licenses/NOTICE.md",
];

describe("shared Agent Skills tree", () => {
  test("public skills include poteto-mode and exclude every principle leaf", () => {
    const names = publicSkills(skillsDir);
    expect(names).toContain("poteto-mode");
    expect(names.some((n) => n.startsWith("principle-"))).toBe(false);
  });

  test("the working tree breaks no cross-file contract", () => {
    expect(problems(repoRoot)).toEqual([]);
  });

  test("prose naming a real plugin file outside the skills tree fails the boundary check", () => {
    const plugin = mkdtempSync(join(tmpdir(), "pstack-prose-paths-"));
    const root = join(plugin, "skills");
    try {
      mkdirSync(join(plugin, "agents"), { recursive: true });
      writeFileSync(join(plugin, "agents/comment-sicko.md"), "# agent\n");
      const skill = join(root, "example");
      mkdirSync(skill, { recursive: true });
      for (const prose of [
        "Read `agents/comment-sicko.md` in full first.",
        "Read `./agents/comment-sicko.md` in full first.",
        "The `agents/comment-sicko.md` file ships only with the plugin.",
        "Open `../../agents/comment-sicko.md`.",
      ]) {
        writeFileSync(join(skill, "SKILL.md"), `# Example\n\n${prose}\n`);
        expect(() => validateProsePaths(root)).toThrow("agents/comment-sicko.md is not installed with the skills tree");
      }
    } finally {
      rmSync(plugin, { recursive: true, force: true });
    }
  });

  test("prose paths that resolve inside the tree or to nothing are left alone", () => {
    const plugin = mkdtempSync(join(tmpdir(), "pstack-prose-allowed-"));
    const root = join(plugin, "skills");
    try {
      mkdirSync(join(plugin, "hooks"), { recursive: true });
      mkdirSync(join(root, "mode/playbooks"), { recursive: true });
      mkdirSync(join(root, "mode/references"), { recursive: true });
      writeFileSync(join(root, "mode/playbooks/babysit.md"), "# playbook\n");
      writeFileSync(
        join(root, "mode/references/triage.md"),
        [
          "# Reference",
          "",
          "Read `../playbooks/babysit.md` first.",
          "Write the log to `/tmp/<slug>-resume.md` and run `/setup-pstack`.",
          "Edit `plugins/pstack/models.json`, then rerun `tools/generate.mjs`.",
          "Cursor keeps rules in `.cursor/rules/`; Claude Code has no `hooks/nope.md`.",
        ].join("\n"),
      );
      expect(() => validateProsePaths(root)).not.toThrow();
    } finally {
      rmSync(plugin, { recursive: true, force: true });
    }
  });

  test("walk returns a sorted listing regardless of directory order", () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-walk-"));
    try {
      for (const name of ["zeta", "alpha", "mid"]) {
        mkdirSync(join(root, name));
        writeFileSync(join(root, name, "SKILL.md"), "# x\n");
      }
      expect(walk(root).map((p) => p.slice(root.length + 1))).toEqual([
        "alpha/SKILL.md",
        "mid/SKILL.md",
        "zeta/SKILL.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an installed node_modules under a skill is not validated", () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-skills-links-"));
    const vendored = join(root, "example/scripts/node_modules/dep");
    mkdirSync(vendored, { recursive: true });
    writeFileSync(join(root, "example/SKILL.md"), "# Example\n");
    writeFileSync(join(vendored, "Readme.md"), "[docs](./docs/missing.md)\nRead `../../../../etc/passwd`.\n");

    try {
      expect(() => validateSkillsTree(root)).not.toThrow();
      expect(() => validateProsePaths(root)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a bare missing markdown target fails the boundary check", () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-skills-links-"));
    const skill = join(root, "example");
    mkdirSync(skill);
    writeFileSync(
      join(skill, "SKILL.md"),
      "[missing](missing.md)\n[external](https://example.com/reference)\n",
    );

    try {
      expect(() => validateSkillsTree(root)).toThrow("example/SKILL.md -> missing.md (missing)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("bare, dotted, and reference-style local links resolve inside the boundary", () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-skills-links-"));
    const skill = join(root, "example");
    const references = join(skill, "references");
    mkdirSync(references, { recursive: true });
    writeFileSync(join(references, "guide.md"), "# Guide\n");
    writeFileSync(
      join(skill, "SKILL.md"),
      [
        "[bare](references/guide.md)",
        "[dotted](./references/guide.md#section)",
        "[reference][guide]",
        "[external](https://example.com/reference)",
        "[guide]: references/guide.md",
        "[^note]: explanatory footnote text is not a link target",
      ].join("\n"),
    );

    try {
      expect(() => validateSkillsTree(root)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // A throwaway skills tree: each key is a path under the root, each value
  // that file's text. Removed after `run` returns or throws.
  function withSkillTree(files, run) {
    const root = mkdtempSync(join(tmpdir(), "pstack-skills-links-"));
    try {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      return run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  test.each([
    ["bare parentheses", "[guide](references/guide(v1).md)", "guide(v1).md"],
    ["nested bare parentheses", "[guide](references/guide(v(1)).md)", "guide(v(1)).md"],
    ["escaped parentheses", String.raw`[guide](references/guide\(v1\).md)`, "guide(v1).md"],
    ["escaped closing parenthesis", String.raw`[guide](references/guide\).md)`, "guide).md"],
    ["bare parentheses and a title", '[guide](references/guide(v1).md "Guide (v1)")', "guide(v1).md"],
    ["a quoted title with an unmatched parenthesis", '[guide](references/guide(v1).md "Guide (v1")', "guide(v1).md"],
    ["a single-quoted title", "[guide](references/guide(v1).md 'Guide )')", "guide(v1).md"],
    ["a parenthesized title", "[guide](references/guide(v1).md (Guide))", "guide(v1).md"],
    ["parentheses", "[guide](<references/guide(v1).md>)", "guide(v1).md"],
    ["spaces and a title", '[guide]( \t<references/guide (v1).md> "Guide (v1)")', "guide (v1).md"],
    ["an unmatched parenthesis", "[guide](<references/guide).md>)", "guide).md"],
    ["query and fragment", "[guide](<references/guide(v1).md?download=1#section>)", "guide(v1).md"],
    ["percent encoding", "[guide](references/guide%28v1%29.md)", "guide(v1).md"],
    ["reference definition", '[guide][ref]\n[ref]: <references/guide(v1).md> "Guide"', "guide(v1).md"],
  ])("local link destinations preserve %s", (_name, markdown, filename) => {
    withSkillTree(
      { "example/SKILL.md": `${markdown}\n`, [`example/references/${filename}`]: "# Guide\n" },
      (root) => expect(() => validateSkillsTree(root)).not.toThrow(),
    );
  });

  test.each([
    ["references/missing(v1).md", "missing"],
    [String.raw`references/missing\).md`, "missing"],
    ["references/missing%GG(v1).md", "invalid URI encoding"],
    ["../../outside(v1).md", "escapes skills tree"],
  ])("invalid bare destinations are checked in full: %s", (target, reason) => {
    withSkillTree({ "example/SKILL.md": `[guide](${target})\n` }, (root) => {
      const decoded = target.replaceAll("\\", "");
      expect(() => validateSkillsTree(root)).toThrow(`example/SKILL.md -> ${decoded} (${reason})`);
    });
  });

  test("a bare-parenthesis link does not hide a later missing link on the same line", () => {
    withSkillTree(
      {
        "example/SKILL.md": '[guide](references/guide(v1).md "Guide (v1)") [missing](missing.md)\n',
        "example/references/guide(v1).md": "# Guide\n",
      },
      (root) => {
        let message = "did not throw";
        try {
          validateSkillsTree(root);
        } catch (error) {
          message = error.message;
        }
        expect(message).toContain("example/SKILL.md -> missing.md (missing)");
        expect(message).not.toContain("references/guide");
      },
    );
  });

  test("a backslash at the end of a line does not carry a link onto the next line", () => {
    withSkillTree({ "example/SKILL.md": "[guide](missing\\\nmore) text\n" }, (root) =>
      expect(() => validateSkillsTree(root)).not.toThrow(),
    );
  });

  test.each([
    ["missing(v1).md", "missing"],
    ["missing (v1).md", "missing"],
    ["missing%GG(v1).md", "invalid URI encoding"],
    ["../../outside(v1).md", "escapes skills tree"],
  ])("an invalid angle-bracket target still fails: %s", (target, reason) => {
    withSkillTree({ "example/SKILL.md": `[guide](<${target}>)\n` }, (root) => {
      expect(() => validateSkillsTree(root)).toThrow(`example/SKILL.md -> ${target} (${reason})`);
    });
  });

  test("an angle-bracket link does not hide a later missing link on the same line", () => {
    withSkillTree(
      {
        "example/SKILL.md": '[guide](<references/guide(v1).md> "Guide") [missing](missing.md)\n',
        "example/references/guide(v1).md": "# Guide\n",
      },
      (root) => {
        let message = "did not throw";
        try {
          validateSkillsTree(root);
        } catch (error) {
          message = error.message;
        }
        expect(message).toContain("example/SKILL.md -> missing.md (missing)");
        expect(message).not.toContain("references/guide");
      },
    );
  });

  test.each([
    '[guide](<references/guide(v1).md> "Guide")',
    '[guide](references/guide(v1).md "Guide")',
    String.raw`[guide](references/guide\(v1\).md)`,
  ])("the link validator CLI checks the complete destination in %s", (link) => {
    const cli = join(repoRoot, "tools/validate-skills.mjs");
    const markdown = `${link} [external](<https://example.com/guide(v1)>)`;
    withSkillTree(
      { "example/SKILL.md": `${markdown}\n`, "example/references/guide(v1).md": "# Guide\n" },
      (root) => {
        const valid = spawnSync("node", [cli, root], { encoding: "utf8" });
        expect(valid.error).toBeUndefined();
        expect(valid.status).toBe(0);
        expect(valid.stderr).toBe("");
        expect(valid.stdout).toContain("ok: local markdown links stay inside");

        writeFileSync(join(root, "example/SKILL.md"), `${markdown} [missing](missing.md)\n`);
        const invalid = spawnSync("node", [cli, root], { encoding: "utf8" });
        expect(invalid.error).toBeUndefined();
        expect(invalid.status).toBe(1);
        expect(invalid.stderr).toContain("example/SKILL.md -> missing.md (missing)");
      },
    );
  });

  test("an escaping markdown target fails the boundary check", () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-skills-links-"));
    const skill = join(root, "example");
    mkdirSync(skill);
    writeFileSync(join(skill, "SKILL.md"), "[escape](../../outside.md)\n");

    try {
      expect(() => validateSkillsTree(root)).toThrow(
        "example/SKILL.md -> ../../outside.md (escapes skills tree)",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a markdown symlink target cannot escape the boundary", () => {
    const parent = mkdtempSync(join(tmpdir(), "pstack-skills-links-"));
    const root = join(parent, "skills");
    const skill = join(root, "example");
    const outside = join(parent, "outside.md");
    mkdirSync(skill, { recursive: true });
    writeFileSync(outside, "outside\n");
    symlinkSync(outside, join(skill, "linked.md"));
    writeFileSync(join(skill, "SKILL.md"), "[escape](linked.md)\n");

    try {
      expect(() => validateSkillsTree(root)).toThrow(
        "example/SKILL.md -> linked.md (escapes skills tree through symlink)",
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("every vendored subagent definition has a skill that tells Codex to read it", () => {
    const prose = walk(skillsDir)
      .filter((file) => file.endsWith(".md"))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const vendored = PORTABLE_ASSETS.map(({ target }) => target).filter((target) => target.includes("/agents/"));
    expect(vendored.length).toBeGreaterThan(0);
    expect(vendored.filter((target) => !prose.includes(target))).toEqual([]);
  });

  test("every required portable asset lives inside the skills tree", () => {
    for (const file of requiredPortableFiles) {
      expect(existsSync(join(skillsDir, file))).toBe(true);
    }
  });

  test("the plan copies each portable asset from its source into a directory it owns", () => {
    const { files, ownedDirs } = plan(repoRoot);
    for (const { source, target } of PORTABLE_ASSETS) {
      expect(files[`plugins/pstack/skills/${target}`]).toBe(readFileSync(join(repoRoot, source), "utf8"));
      expect(ownedDirs).toContain(`plugins/pstack/skills/${dirname(target)}`);
    }
  });

  test("the plan writes Codex no-implicit-invocation metadata for every principle leaf and no other skill", () => {
    const { files } = plan(repoRoot);
    const skills = agentSkills(skillsDir);
    expect(skills.filter(({ name }) => name.startsWith("principle-")).length).toBeGreaterThan(0);
    // Hidden from Codex's skill list, so the Codex mapping must give the path instead.
    const codexTools = readFileSync(join(skillsDir, "poteto-mode/references/codex-tools.md"), "utf8");
    expect(codexTools).toContain("`<poteto-mode-dir>/../principle-<title>/SKILL.md`");
    // Every other skill that names a leaf carries the Codex preamble, so its reader reaches that row.
    const preamble = "On Codex, read the [platform mapping](../poteto-mode/references/codex-tools.md)";
    const unreached = skills
      .map(({ name }) => name)
      .filter((name) => !name.startsWith("principle-") && name !== "poteto-mode")
      .filter((name) =>
        readdirSync(join(skillsDir, name), { recursive: true })
          .filter((file) => file.endsWith(".md"))
          .some((file) => /principle skill|\*\*principle-/.test(readFileSync(join(skillsDir, name, file), "utf8"))),
      )
      .filter((name) => !readFileSync(join(skillsDir, name, "SKILL.md"), "utf8").includes(preamble));
    expect(unreached).toEqual([]);
    for (const { name } of skills) {
      const metadata = files[`plugins/pstack/skills/${name}/agents/openai.yaml`];
      if (name.startsWith("principle-")) {
        expect(Bun.YAML.parse(metadata).policy.allow_implicit_invocation).toBe(false);
      } else {
        expect(metadata).toBeUndefined();
      }
    }
  });

  test.each([
    ["poteto-mode", "check-playbooks.mjs", [], 0, "No project playbooks to check"],
    ["poteto-mode", "codex-session-effort.mjs", [], 1, '"effort":null'],
    ["poteto-mode", "worktree-audit.mjs", [], 1, "not in a git repo"],
    ["reflect", "claude-project-dir.mjs", ["one", "two"], 2, "usage: claude-project-dir.mjs"],
    ["reflect", "find-transcript.mjs", [], 2, "usage: find-transcript.mjs"],
    ["reflect", "index-transcript.mjs", [], 2, "usage: index-transcript.mjs"],
  ])("%s copied without any other skill still runs %s", (skill, script, args, status, message) => {
    const root = mkdtempSync(join(tmpdir(), "pstack-one-skill-"));
    try {
      const installed = join(root, skill);
      cpSync(join(skillsDir, skill), installed, { recursive: true, filter: withoutNodeModules(skillsDir) });
      const result = spawnSync("node", [join(installed, "scripts", script), ...args], {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: root },
        encoding: "utf8",
      });
      expect(result.stdout + result.stderr).toContain(message);
      expect(result.status).toBe(status);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("linked skills keep their own resources and sibling principle leaves", () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-agent-skills-"));
    const installed = join(root, "unrelated-home", ".agents", "skills");
    mkdirSync(installed, { recursive: true });

    try {
      for (const { name } of agentSkills(skillsDir)) {
        symlinkSync(join(skillsDir, name), join(installed, name), "dir");
      }

      const poteto = join(installed, "poteto-mode");
      for (const file of [
        join(poteto, "SKILL.md"),
        join(poteto, "references", "codex-tools.md"),
        join(poteto, "..", "principle-model-the-domain", "SKILL.md"),
      ]) {
        expect(readFileSync(file, "utf8").length).toBeGreaterThan(0);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("agentSkills reads frontmatter as YAML", () => {
  function readSkill(name, text) {
    const root = mkdtempSync(join(tmpdir(), "pstack-frontmatter-"));
    try {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "SKILL.md"), text);
      return agentSkills(root)[0];
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  test("a folded block scalar description is read as its folded value", () => {
    const skill = readSkill("folded", "---\nname: folded\ndescription: >-\n  Use when\n  folding.\n---\n\nbody\n");
    expect(skill.description).toBe("Use when folding.");
  });

  test("the 1024 limit measures the parsed description, not its YAML source", () => {
    const value = "a".repeat(990) + '"'.repeat(30);
    const quoted = readSkill("quoted", `---\nname: quoted\ndescription: ${JSON.stringify(value)}\n---\n`);
    expect(quoted.description).toBe(value);
    expect(() => readSkill("long", `---\nname: long\ndescription: >-\n  ${"a".repeat(1025)}\n---\n`)).toThrow(
      "description exceeds the portable Agent Skills limit of 1024 characters",
    );
  });

  test("a CRLF file yields its name", () => {
    expect(readSkill("crlf", "---\r\nname: crlf\r\ndescription: d\r\n---\r\n\r\nbody\r\n").name).toBe("crlf");
  });

  test("user-invocable: false with a trailing space reads as not user-invocable", () => {
    expect(readSkill("spaced", "---\nname: spaced\ndescription: d\nuser-invocable: false \n---\n").userInvocable).toBe(
      false,
    );
  });
});

describe("Codex model names", () => {
  test("names a worker and a strongest Codex model for the roles that default to each on Claude", () => {
    const raw = JSON.parse(readFileSync(join(repoRoot, "plugins/pstack/models.json"), "utf8"));
    const oneOff = raw.roles.map((r) => (r.role === "swarm workers" ? { ...r, models: ["haiku"] } : r));    const section = codexModelNamesSection(resolveModels({ ...raw, roles: oneOff }));
    const lineWith = (text) => section.split("\n").find((line) => line.includes(text));
    const strongestLine = lineWith("strongest Claude model");
    const workerLine = lineWith("Claude worker model");

    expect(workerLine).not.toContain("swarm workers");

    expect(strongestLine).toContain(`\`${raw.codex.strongest}\``);
    expect(strongestLine).toContain("`strongest judgment`");
    expect(workerLine).toContain(`\`${raw.codex.worker}\``);
    expect(workerLine).toContain("`feature, refactoring`");
    for (const role of ["bug-fix", "perf-issue", "hillclimb", "judgment and prose"]) {
      expect(workerLine).not.toContain(`\`${role}\``);
      expect(strongestLine).not.toContain(`\`${role}\``);
    }
    for (const family of raw.available) expect(section).not.toContain(`\`${family}\``);
  });

  test("diverse-model panels fall back to varied effort when the spawn schema has no model field", () => {
    const raw = JSON.parse(readFileSync(join(repoRoot, "plugins/pstack/models.json"), "utf8"));
    const panelLine = codexModelNamesSection(resolveModels(raw))
      .split("\n")
      .find((line) => line.startsWith("- Diverse-model panels"));
    expect(panelLine).toContain(
      "or `spawn_agent` exposes no `model` field, vary reasoning effort where the schema has `reasoning_effort`",
    );
  });
});
