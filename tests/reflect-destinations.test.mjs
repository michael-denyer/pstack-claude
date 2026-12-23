// reflect copies an edited pstack skill to `.claude/skills/<skill>/` or Claude
// Code's personal skills folder, and not every runtime loads those (#496). Each
// row of tools/runtimes.mjs declares the folder its runtime loads a project
// skill from, with the words of its mapping file that state it, or declares the
// folder unknown. These tests read every row. A new runtime gets its case from
// its row, not from an edit here. OMP's fuller reflect row is in omp.test.mjs.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OBLIGED } from "../tools/runtimes.mjs";

const read = (file) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
const docOf = (subject) => subject.reflect.doc ?? subject.tools;
const stated = OBLIGED.filter((subject) => subject.reflect.folder !== undefined);
const unknown = OBLIGED.filter((subject) => subject.reflect.unknown !== undefined);

// The reflect row of a mapping file's Per-skill notes table, or "".
const reflectRow = (subject) => read(subject.tools).split("\n").find((line) => line.startsWith("| `reflect` |")) ?? "";

describe("reflect's copy destinations", () => {
  test("every row states the folder its runtime loads, or declares it unknown", () => {
    expect([...stated, ...unknown].map((subject) => subject.name).sort()).toEqual(OBLIGED.map((subject) => subject.name).sort());
    expect(stated.filter((subject) => unknown.includes(subject))).toEqual([]);
  });

  test.each(stated.map((subject) => [subject.name, subject.reflect.folder, subject]))("%s: the mapping states that %s is loaded", (_, folder, subject) => {
    expect(subject.reflect.stated).toContain(folder);
    expect(read(docOf(subject))).toContain(subject.reflect.stated);
  });

  // A row whose folder is unknown gives the reason, and its mapping file's
  // reflect row, when it has one, names no skills folder. When the mapping
  // gains one, the row must declare it.
  test.each(unknown.map((subject) => [subject.name, subject]))("%s: the folder is unknown, and no reflect row names one", (_, subject) => {
    expect(subject.reflect.unknown.trim()).not.toBe("");
    expect(reflectRow(subject).match(/`[^`]*skills\/[^`]*`/g) ?? []).toEqual([]);
  });

  // The fuller wording of the rows whose mapping gives reflect a row of its
  // own that names a folder: where the copy goes, and what must not be edited.
  const wording = {
    Pi: [
      "never edit the installed package",
      "`$PI_CODING_AGENT_DIR/skills/`",
      "`~/.pi/agent/skills/`",
      "only in a trusted project",
      "it replaces the package's copy",
    ],
    Codex: [
      "never edit the installed plugin under `${CODEX_HOME:-~/.codex}/plugins/cache/`",
      "`${CODEX_HOME:-~/.codex}/skills/<skill>/`",
      "do not copy to or edit through it",
      "`pstack:<skill>`",
    ],
    "DeepSeek Harness": [
      "`${DSH_HOME:-~/.dsh}/skills/<skill>/`",
      "`~/.agents/skills/<skill>` a link into the pstack install",
      "do not copy to or edit through it",
    ],
  };
  test.each(Object.entries(wording))("%s: the reflect row sends the edited copy to a folder the runtime loads", (name, phrases) => {
    const subject = OBLIGED.find((row) => row.name === name);
    const row = reflectRow(subject);
    expect(row).toContain(subject.reflect.folder);
    expect(phrases.filter((phrase) => !row.includes(phrase))).toEqual([]);
  });
});
