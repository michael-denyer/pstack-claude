// Unit tests for the slash-command table reader. invariants.test.mjs trips the
// layout rules on fixture trees, and agent-skills.test.mjs reads skills.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { publicSkills, slashCommands } from "../tools/plugin-layout.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("slashCommands", () => {
  const reference = (rows) => `# R\n\n| command | use it when |\n| --- | --- |\n${rows.join("\n")}\n\nafter\n`;

  test("reads names in row order", () => {
    const text = reference(["| `/b` | second thing |", "| `/a` | first thing |"]);
    expect(slashCommands(text, ["a", "b"])).toEqual([{ name: "b" }, { name: "a" }]);
  });

  test("names a skill without a row and a row without a skill", () => {
    expect(() => slashCommands(reference(["| `/a` | x |", "| `/gone` | y |"]), ["a", "new"])).toThrow(
      "row without a skill: gone; skill without a row: new",
    );
  });

  test("rejects a malformed row and a missing table", () => {
    expect(() => slashCommands(reference(["| /a | x |"]), ["a"])).toThrow("row 1 is not");
    expect(() => slashCommands("# R\n\nno table\n", ["a"])).toThrow("table header not found");
  });

  test("the live reference names exactly the public skills, poteto-mode first", () => {
    const text = readFileSync(join(repoRoot, "docs/reference.md"), "utf8");
    const rows = slashCommands(text, publicSkills(join(repoRoot, "plugins/pstack/skills")));
    expect(rows[0].name).toBe("poteto-mode");
  });
});
