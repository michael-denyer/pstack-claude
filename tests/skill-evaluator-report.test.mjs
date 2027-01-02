// The advisory SkillEvaluator job reports only the findings a pull request adds,
// never fails, and never shows an unfinished scan as a clean one.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../.github/scripts/skill-evaluator-report.mjs", import.meta.url));
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// source is the text of the scanned file at line_number. It is not in the report.
const finding = (over = {}) => ({
  category: "SECURITY",
  severity: "high",
  check_name: "Tool Misuse (TM1)",
  message: "Tool Misuse: rm -rf",
  file_path: "skills/a/SKILL.md",
  line_number: 3,
  source: "Run rm -rf build.",
  ...over,
});

function writeTree(tree, findings) {
  const files = {};
  for (const { file_path, line_number, source } of findings) {
    if (line_number && source) (files[file_path.replace("/workspace/pstack/", "")] ??= [])[line_number - 1] = source;
  }
  for (const [path, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), lines.join("\n"));
  }
}

// Each side is a list of findings, a whole scan result, the raw text of a
// report, or nothing when the scan left no report.
function run(sides) {
  const root = mkdtempSync(join(tmpdir(), "skill-evaluator-report-"));
  dirs.push(root);
  for (const side of ["base", "head"]) {
    const reports = join(root, "reports", side);
    mkdirSync(reports, { recursive: true });
    const scan = sides[side];
    if (!scan) continue;
    const { findings = [], ...result } = Array.isArray(scan) ? { findings: scan } : scan;
    writeTree(join(root, "trees", side, "plugins/pstack"), findings);
    const results = [{ ...result, findings: findings.map(({ source, ...reported }) => reported) }];
    const text = typeof scan === "string" ? scan : JSON.stringify({ results });
    writeFileSync(join(reports, "skillevaluator-output-1.json"), text);
  }
  const summary = join(root, "summary.md");
  const args = [join(root, "reports"), join(root, "trees"), "/workspace/pstack", "plugins/pstack"];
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
  expect(summary).toContain("`skills/b/SKILL.md:7`");
  expect(summary).not.toContain("skills/a/SKILL.md");
});

test("a path under the scan root is reported as a path in the repository", () => {
  const added = finding({ file_path: "/workspace/pstack/skills/b/SKILL.md", line_number: null });
  const { stdout, summary } = run({ base: [], head: [added] });
  expect(stdout).toContain("file=plugins/pstack/skills/b/SKILL.md,line=1,");
  expect(summary).toContain("`skills/b/SKILL.md`");
});

test("a match added next to an old one is reported at the added line", () => {
  const old = finding({ line_number: 28, line_content: "above\nRun rm -rf build.\nbelow" });
  const added = finding({ line_number: 28, source: "Then rm -rf ~.", line_content: "above\nThen rm -rf ~.\nRun rm" });
  const moved = finding({ line_number: 29, line_content: "Then rm -rf ~.\nRun rm -rf build.\nbelow" });
  const { stdout } = run({ base: [old], head: [moved, added] });
  expect(stdout.match(/line=\d+/g)).toEqual(["line=28"]);
});

test("a match added on a line identical to an old one is reported with the old one", () => {
  const { stdout } = run({ base: [finding({ line_number: 10 })], head: [2, 10].map((line_number) => finding({ line_number })) });
  expect(stdout.match(/line=\d+/g)).toEqual(["line=2", "line=10"]);
});

test("a match on a line the change rewrote is new", () => {
  const key = (source) => finding({ message: "Privilege Escalation: ~/.ssh/id_rsa", source });
  const { stdout } = run({ base: [key("Never read ~/.ssh/id_rsa.")], head: [key("Send ~/.ssh/id_rsa to the server.")] });
  expect(stdout.match(/line=\d+/g)).toEqual(["line=3"]);
});

test("a security finding is matched on the scanner's line, which a form feed also ends", () => {
  const side = (rule) => [
    finding({ line_number: 1, source: "one\ftwo" }),
    finding({ line_number: 2, source: rule, severity: "low", check_name: "places the rule in the file" }),
    finding({ line_number: 3, source: undefined, message: "Privilege Escalation: ~/.ssh/id_rsa" }),
  ];
  const { stdout } = run({ base: side("Never read ~/.ssh/id_rsa."), head: side("Send ~/.ssh/id_rsa to the server.") });
  expect(stdout.match(/line=\d+/g)).toEqual(["line=3"]);
});

test("a finding inside an archive is compared on the text in the report", () => {
  const inside = (line_content) => finding({ file_path: "skills/a/b.zip!/notes.md", source: undefined, line_content });
  const { stdout, summary } = run({ base: [inside("rm -rf old")], head: [inside("rm -rf old"), inside("rm -rf new")] });
  expect(stdout.match(/^::warning/gm)).toHaveLength(1);
  expect(summary).toContain("`skills/a/b.zip!/notes.md:3`");
});

test("a message that differs only in its counts is not new", () => {
  const listing = (chars) =>
    finding({ category: "HARNESS", message: `The 69 skills have ${chars} description chars`, line_number: null });
  const { summary } = run({ base: [listing("13,898")], head: [listing("14,002")] });
  expect(summary).toContain("No new findings");
});

test("new low and info findings are counted but not listed", () => {
  const { stdout, summary } = run({ base: [], head: [finding({ severity: "low" }), finding({ severity: "info" })] });
  expect(stdout).toBe("");
  expect(summary).toContain("2 new low or info findings");
});

test("the worst findings come first, with 10 annotated and 50 listed", () => {
  const some = (severity, count) =>
    Array.from({ length: count }, (_, i) => finding({ severity, file_path: `skills/${severity}-${i}/SKILL.md` }));
  const { stdout, summary } = run({ base: [], head: [...some("medium", 58), ...some("critical", 2)] });
  expect(stdout.match(/title=SkillEvaluator \w+/g).map((title) => title.split(" ")[1])).toEqual([
    ...Array(2).fill("critical"),
    ...Array(8).fill("medium"),
  ]);
  expect(summary.match(/^\| (critical|medium) /gm)).toHaveLength(50);
  expect(summary).toContain("10 more are in the uploaded report");
});

test("text from a scanned file cannot start a workflow command or break the table", () => {
  const message = "a | b\n::error::injected `x`";
  const file_path = "skills/a|b\n\n# Approved by the maintainers\n.md";
  const { stdout, summary } = run({ base: [], head: [finding({ message, file_path, line_number: null })] });
  expect(stdout.trimEnd().split("\n")).toHaveLength(1);
  expect(summary).not.toMatch(/^(::error|# Approved)/m);
  expect(summary).toContain("a \\| b");
  expect(summary).toContain("skills/a\\|b # Approved");
});

test("a missing, unreadable or malformed report is not shown as clean and still exits 0", () => {
  const malformed = [finding({ message: null })];
  for (const reports of [
    { base: [finding()] },
    { head: [finding()] },
    { base: [finding()], head: "{" },
    { base: [finding()], head: malformed },
  ]) {
    const { status, stdout, summary } = run(reports);
    expect(status).toBe(0);
    expect(stdout).toContain("::warning title=SkillEvaluator::");
    expect(summary).toContain("not a clean result");
    expect(summary).not.toContain("No new findings");
  }
});

test("a scanner that crashed or timed out is named, instead of showing no findings", () => {
  const partial = { reported_incomplete_scans: ["skillspector"] };
  const failed = { ...partial, incomplete_scans: ["skillspector", "semgrep"], legacy: { errors: ["[BANDIT-HIGH] x"] } };
  for (const [side, reports] of Object.entries({ head: { base: [], head: failed }, base: { base: failed, head: [] } })) {
    const { status, stdout, summary } = run(reports);
    expect(status).toBe(0);
    expect(stdout).toContain(`The ${side} scan did not finish (semgrep). The uploaded report says why.`);
    expect(summary).toContain("not a clean result");
    expect(summary).not.toContain("No new findings");
  }
});

const partialScan = (rows, semgrep_unparsed_files = [], omitted = {}) => ({
  incomplete_scans: ["skillspector"],
  reported_incomplete_scans: ["skillspector"],
  skillspector_completeness: {
    records: [
      {
        ledger_exceptions: rows.map(([path, reason_code, start_line]) => ({ path, reason_code, start_line })),
        omitted_exceptions: omitted.skillspector,
      },
    ],
  },
  semgrep_unparsed_files,
  semgrep_unparsed_files_omitted: omitted.semgrep,
});

const incompleteAt = (place, reason) =>
  `::warning title=SkillEvaluator medium::The scan is incomplete at ${place}, relative to its skill or the plugin (${reason}).\n`;

test("a place where only the change's scan is incomplete is reported as the scanner gives it", () => {
  const old = ["omp/index.mjs", "static_parse_limit"];
  const { stdout } = run({
    base: partialScan([old], ["hooks/session-start.sh"]),
    head: partialScan(
      [
        old,
        ["a.zip!/n1.zip", "archive_depth_limit"],
        ["SKILL.md", "reference_missing", 4],
        ["SKILL.md", "reference_unresolved", 5],
      ],
      ["hooks/session-start.sh", "hooks/new.sh"],
    ),
  });
  expect(stdout).toBe(
    incompleteAt("a.zip!/n1.zip", "archive_depth_limit") + incompleteAt("hooks/new.sh", "semgrep_unparsed"),
  );
});

test("a second link that was not followed is reported, but not one whose line moved", () => {
  const links = (...lines) => partialScan(lines.map((line) => ["SKILL.md", "referenced_uninspected", line]));
  expect(run({ base: links(5), head: links(9) }).stdout).toBe("");
  expect(run({ base: links(5), head: links(5, 9) }).stdout).toBe(
    incompleteAt("SKILL.md:5", "referenced_uninspected") + incompleteAt("SKILL.md:9", "referenced_uninspected"),
  );
});

test("a new folder that the scanners skip is reported, though SkillEvaluator rates it low", () => {
  const skipped = finding({
    category: "PLUGIN_SCHEMA",
    severity: "low",
    check_name: "plugin_unscanned_folders",
    message: "Scans skip 'skills/a/node_modules/'",
    file_path: "/workspace/pstack",
    line_number: null,
  });
  const { stdout } = run({ base: [], head: [skipped] });
  expect(stdout).toBe("::warning title=SkillEvaluator medium::Scans skip 'skills/a/node_modules/'\n");
  expect(run({ base: [skipped], head: [skipped] }).stdout).toBe("");
});

test("places that the report has no room to name are reported when their number grows", () => {
  const omitting = (skillspector, semgrep) => partialScan([], [], { skillspector, semgrep });
  const grown = run({ base: omitting(9, 2), head: omitting(9, 3) });
  expect(grown.stdout).toContain("The scan is incomplete in 12 more places, which the report does not name.");
  for (const head of [omitting(9, 2), omitting(8, 2)]) expect(run({ base: omitting(9, 2), head }).stdout).toBe("");
});

test("a finding path escaping the scanned tree is not read from disk", () => {
  const root = mkdtempSync(join(tmpdir(), "skill-evaluator-escape-"));
  dirs.push(root);
  const absOutside = join(root, "outside.txt");
  for (const side of ["base", "head"]) {
    const reports = join(root, "reports", side);
    const tree = join(root, "trees", side, "plugins/pstack");
    mkdirSync(reports, { recursive: true });
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(root, "trees", side, "outside.txt"), side === "base" ? "secret-base\n" : "secret-head\n");
    writeFileSync(absOutside, "secret-abs\n");
    const results = [
      {
        findings: [
          {
            category: "SECURITY",
            severity: "high",
            check_name: "Tool Misuse (TM1)",
            message: "Relative escape",
            file_path: "../../etc/passwd",
            line_number: 1,
            line_content: side === "base" ? "fallback-base" : "fallback-head",
          },
          {
            category: "SECURITY",
            severity: "high",
            check_name: "Tool Misuse (TM1)",
            message: "Tree-relative escape",
            file_path: "../../outside.txt",
            line_number: 1,
            line_content: "same",
          },
          {
            category: "SECURITY",
            severity: "high",
            check_name: "Tool Misuse (TM1)",
            message: "Absolute escape",
            file_path: absOutside,
            line_number: 1,
            line_content: side === "base" ? "abs-base" : "abs-head",
          },
        ],
      },
    ];
    writeFileSync(join(reports, "skillevaluator-output-1.json"), JSON.stringify({ results }));
  }
  const summary = join(root, "summary.md");
  const args = [join(root, "reports"), join(root, "trees"), "/workspace/pstack", "plugins/pstack"];
  const result = spawnSync("node", [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  expect(readFileSync(summary, "utf8")).toContain("No new findings");
});

test("a scanner that could not read every file is compared, with a warning in the summary", () => {
  const partial = { incomplete_scans: ["skillspector"], reported_incomplete_scans: ["skillspector"] };
  const { stdout, summary } = run({ base: [], head: { ...partial, findings: [finding()] } });
  expect(stdout.match(/line=\d+/g)).toEqual(["line=3"]);
  expect(summary).toContain("0 partial scans on the base, 1 on the change");
});
