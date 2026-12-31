// The advisory SkillEvaluator job reports only the findings a pull request adds,
// and never fails, whatever the scans left behind.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../.github/scripts/skill-evaluator-report.mjs", import.meta.url));
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const finding = (over = {}) => ({
  category: "SECURITY",
  severity: "high",
  check_name: "Tool Misuse (TM1)",
  message: "Tool Misuse: rm -rf",
  file_path: "skills/a/SKILL.md",
  line_number: 3,
  ...over,
});

function run({ base, head }) {
  const root = mkdtempSync(join(tmpdir(), "skill-evaluator-report-"));
  dirs.push(root);
  for (const [name, findings] of Object.entries({ base, head })) {
    mkdirSync(join(root, name));
    if (!findings) continue;
    const text = typeof findings === "string" ? findings : JSON.stringify({ results: [{ findings }] });
    writeFileSync(join(root, name, "skillevaluator-output-1.json"), text);
  }
  const summary = join(root, "summary.md");
  const args = [join(root, "base"), join(root, "head"), "/workspace/pstack", "plugins/pstack"];
  const result = spawnSync("node", [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
  });
  return { status: result.status, stdout: result.stdout, summary: readFileSync(summary, "utf8") };
}

test("a finding the base already has is not reported, even when its line moved", () => {
  const { status, stdout, summary } = run({ base: [finding()], head: [finding({ line_number: 40 })] });
  expect(status).toBe(0);
  expect(stdout).toBe("");
  expect(summary).toContain("No new findings");
});

test("a new finding is annotated at its file and line and listed in the summary", () => {
  const added = finding({ file_path: "skills/b/SKILL.md", line_number: 7 });
  const { status, stdout, summary } = run({ base: [finding()], head: [finding(), added] });
  expect(status).toBe(0);
  expect(stdout).toBe(
    "::warning file=plugins/pstack/skills/b/SKILL.md,line=7,title=SkillEvaluator high::Tool Misuse: rm -rf\n",
  );
  expect(summary).toContain("skills/b/SKILL.md:7");
  expect(summary).not.toContain("skills/a/SKILL.md");
});

test("a path under the scan root is reported as a path in the repository", () => {
  const added = finding({ file_path: "/workspace/pstack/skills/b/SKILL.md", line_number: null });
  const { stdout, summary } = run({ base: [], head: [added] });
  expect(stdout).toContain("file=plugins/pstack/skills/b/SKILL.md,line=1,");
  expect(summary).toContain("`skills/b/SKILL.md`");
});

test("a second occurrence in one file is reported at the added line, not at the one that moved", () => {
  const old = finding({ line_number: 3, line_content: "rm -rf old" });
  const added = finding({ line_number: 2, line_content: "rm -rf added" });
  const { stdout } = run({ base: [old], head: [added, { ...old, line_number: 4 }] });
  expect(stdout.match(/line=\d+/g)).toEqual(["line=2"]);
});

test("a message that differs only in its counts is not new", () => {
  const listing = (chars) => finding({ category: "HARNESS", message: `The 69 skills have ${chars} description chars` });
  const { summary } = run({ base: [listing("13,898")], head: [listing("14,002")] });
  expect(summary).toContain("No new findings");
});

test("new low and info findings are counted but not listed", () => {
  const { stdout, summary } = run({ base: [], head: [finding({ severity: "low" }), finding({ severity: "info" })] });
  expect(stdout).toBe("");
  expect(summary).toContain("2 new low or info findings");
});

test("text from a scanned file cannot start a workflow command or break the table", () => {
  const { stdout, summary } = run({ base: [], head: [finding({ message: "a | b\n::error::injected `x`" })] });
  expect(stdout.trimEnd().split("\n")).toHaveLength(1);
  expect(summary).not.toMatch(/^::error/m);
  expect(summary).toContain("a \\| b");
});

test("a missing or unreadable report says the scan did not finish and still exits 0", () => {
  for (const reports of [{ base: [finding()] }, { head: [finding()] }, { base: [finding()], head: "{" }]) {
    const { status, stdout, summary } = run(reports);
    expect(status).toBe(0);
    expect(stdout).toContain("::warning title=SkillEvaluator::");
    expect(summary).toContain("did not finish");
    expect(summary).not.toContain("No new findings");
  }
});
