import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadLeadLines, loadModels, noteSkills, section } from "../tools/generate.mjs";
import { agyModelNamesSection, roleSkills, RUNTIMES } from "../tools/runtimes.mjs";
import { mappingCoverage } from "./mapping-coverage.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const codex = RUNTIMES.find((runtime) => runtime.name === "Codex");
const agy = RUNTIMES.find((runtime) => runtime.name === "Antigravity");
const mapping = readFileSync(join(repoRoot, agy.tools), "utf8");
const models = loadModels();

mappingCoverage(agy, [
  ["AskUserQuestion", "`AskUserQuestion`"],
  ["subagent_type", "`subagent_type"],
  ["run_in_background", "`run_in_background: true`"],
  ["TodoWrite", "`TodoWrite`"],
  ["TaskCreate", "`TaskCreate`"],
  ["readonly", "`readonly: true`"],
  ["the `Skill` tool", "the `Skill` tool"],
  ["the `Agent` tool", "the `Agent`/`Task` tool"],
  ["plugin-dev", "`plugin-dev:skill-development`"],
  ["CLAUDE.md", "`CLAUDE.md`"],
  ["pstack:poteto-agent", "`pstack:poteto-agent`"],
  ["general-purpose", "`general-purpose`"],
  ["isolation: \"worktree\"", "`isolation: \"worktree\"`"],
  [".claude/skills", "`.claude/skills/`"],
  ["${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects", "`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`"],
  ["`loop`", "Use the `schedule` tool"],
]);

describe("Antigravity preambles", () => {
  const leads = loadLeadLines();

  test("every skill noted for Codex is also noted for Antigravity", () => {
    const noted = (runtime) => noteSkills(runtime, readFileSync(join(repoRoot, runtime.tools), "utf8"));
    const agyNoted = noted(agy);
    for (const skill of noted(codex)) expect({ skill, noted: agyNoted.includes(skill) }).toEqual({ skill, noted: true });
  });

  test("stamps the Antigravity preamble in each noted skill", () => {
    const stamped = [...leads].filter(([, lines]) => lines.includes(agy.preamble));
    expect(stamped.length).toBeGreaterThan(0);
    for (const [file] of stamped) {
      expect(readFileSync(join(repoRoot, file), "utf8")).toContain(agy.preamble);
    }
  });
});

describe("agy-tools.md Model names", () => {
  const section = agyModelNamesSection(models);

  test("names no Claude alias", () => {
    expect(section).not.toMatch(/`(?:opus|fable|sonnet|haiku)`/);
    expect(section).toContain("`~/.gemini/config/pstack-models.md`");
    for (const skill of roleSkills(models)) expect(section).toContain(`\`${skill}\``);
  });

  test("is the section the mapping file carries", () => {
    expect(mapping).toContain(section);
  });

  test("keeps agents off the protected model sheet and defaults panels to inherit", () => {
    expect(section).toContain("system protection boundary");
    expect(section).toContain("do not read or write it directly");
    expect(section).toContain("omit `Model`");
    expect(section).toContain("Do not fan out across `pro`, `flash`, and `flash_lite`");
  });
});

describe("agy-tools.md task tracking", () => {
  const row = mapping.split("\n").find((line) => line.startsWith("| Track tasks"));

  test("names update_steps and keeps the verbatim checklist beside its short titles", () => {
    expect(row).toContain("`update_steps`");
    expect(row).toContain("`todo.md` checklist");
    expect(row).toContain("with the playbook steps verbatim and each `skip: <reason>` line");
  });
});

describe("agy-tools.md Subagent policy", () => {
  const lines = mapping.split("\n");
  const policy = lines.slice(...section("Subagent policy")(lines)).join("\n");
  const notes = lines.slice(...section("Per-skill notes")(lines));
  const noteRow = (skill) => notes.find((line) => line.startsWith(`| \`${skill}\` |`));

  test("does not claim Antigravity loads the four plugin subagents", () => {
    expect(mapping).not.toContain("the four plugin subagents");
  });

  test("routes every TypeName in agy-tools.md to built-in self or research", () => {
    expect(new Set([...mapping.matchAll(/TypeName:\s*"([^"]+)"/g)].map(([, name]) => name))).toEqual(
      new Set(["self", "research"]),
    );
    expect(mapping).not.toMatch(/TypeName[^|\n]*"(?:pstack:)?(?:poteto-agent|comment-sicko|thermo-nuclear-[^"]+)"/);
  });

  test("maps each pstack subagent role to its portable skill or agent reference", () => {
    expect(policy).toContain("`pstack:poteto-agent`");
    expect(policy).toContain("`pstack:comment-sicko`");
    expect(policy).toContain("`poteto-mode/references/agents/comment-sicko.md`");
    expect(policy).toContain("`pstack:thermo-nuclear-review-subagent`");
    expect(policy).toContain("`thermo-nuclear-review/SKILL.md`");
    expect(policy).toContain("`pstack:thermo-nuclear-code-quality-review-subagent`");
    expect(policy).toContain("`thermo-nuclear-code-quality-review/SKILL.md`");
  });

  test("routes no-comments and thermos per-skill notes through built-in self and research", () => {
    const noComments = noteRow("no-comments");
    expect(noComments).toContain('`TypeName: "self"`');
    expect(noComments).toContain("`poteto-mode/references/agents/comment-sicko.md`");
    expect(noComments).not.toContain('"comment-sicko"');

    const thermos = noteRow("thermos");
    expect(thermos).toContain('`TypeName: "research"`');
    expect(thermos).toContain("`thermo-nuclear-review/SKILL.md`");
    expect(thermos).toContain("`thermo-nuclear-code-quality-review/SKILL.md`");
    expect(thermos).not.toContain('"thermo-nuclear-review-subagent"');
    expect(thermos).not.toContain('"thermo-nuclear-code-quality-review-subagent"');
  });
});
