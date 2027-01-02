import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadLeadLines, noteSkills } from "../tools/generate.mjs";
import { agyModelNamesSection } from "../tools/harnesses/agy.mjs";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { section } from "../tools/markdown.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const codex = RUNTIMES.find((runtime) => runtime.name === "Codex");
const agy = RUNTIMES.find((runtime) => runtime.name === "Antigravity");
const mapping = readFileSync(join(repoRoot, agy.tools), "utf8");
const models = loadModels();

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

  test("keeps agents off the protected model sheet, allows specific Model enum values, rejects bare tier aliases, and defaults panels to inherit", () => {
    expect(section).toContain("system protection boundary");
    expect(section).toContain("do not read or write it directly");
    expect(section).toContain("omit `Model`");
    expect(section).toContain("specific model display names");
    expect(section).toContain("`Gemini`, `Claude`, `GPT-*`, or `Orchestrator (...)` display names");
    expect(section).toContain("not in `invoke_subagent`'s `Model` enum in this session");
    expect(section).toContain("Never pass the bare tier aliases `pro`, `flash`, or `flash_lite`");
    expect(section).toContain("`pro` selects `gemini-helium-tiered-xhigh`");
    expect(section).toContain("Do not fan out across the bare tier aliases `pro`, `flash`, and `flash_lite`");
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

  // research has no file-writing tool. self has them, so a reviewer sent there
  // is read-only by request alone.
  test("keeps every read-only role on research, whatever else it needs", () => {
    const bullet = (start) => policy.split("\n").find((line) => line.startsWith(start));
    for (const text of [bullet("- `readonly: true`"), bullet("- `pstack:thermo-nuclear-review-subagent`"), noteRow("thermos")]) {
      expect(text).toContain('`TypeName: "research"`');
      expect(text).not.toContain('"self"');
    }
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
