import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { failureDetail, invariantViolated, parseMatrix, resolveReachBase, runPassed, verifyFindingOutput } from "../tools/check-tla.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("parseMatrix splits each constant at its first =", () => {
  const { runs } = parseMatrix('spec S.tla\nrun r | Name="a=b" N=2\n');
  expect(runs[0].constants).toEqual([
    ["Name", '"a=b"'],
    ["N", "2"],
  ]);
});

test("parseMatrix rejects a constant without a name or a value", () => {
  expect(() => parseMatrix("spec S.tla\nrun r | N\n")).toThrow("Malformed constant");
  expect(() => parseMatrix("spec S.tla\nrun r | =2\n")).toThrow("Malformed constant");
  expect(() => parseMatrix("spec S.tla\nrun r | N=\n")).toThrow("Malformed constant");
});

test("runPassed fails a run whose output overflowed, even when its exit status came back 0", () => {
  // On Linux a child can exit 0 before Bun kills it for passing maxBuffer.
  const error = { code: "ENOBUFS", message: "spawnSync java ENOBUFS" };
  expect(runPassed({ expectFail: false }, { status: 0, stdout: "", stderr: "", error })).toBe(false);
  expect(runPassed({ expectFail: false }, { status: 0, stdout: "", stderr: "" })).toBe(true);
  const finding = { expectFail: true, invariants: ["Inv"], properties: [] };
  const violated = { status: 12, stdout: "Error: Invariant Inv is violated.\n", stderr: "" };
  expect(runPassed(finding, { ...violated, error })).toBe(false);
  expect(runPassed(finding, violated)).toBe(true);
});

test("failureDetail keeps TLC's Error line when a long trace follows it", () => {
  const stdout = `Error: Invariant NoRearmByCutRun is violated.\n${"/\\ slot = 0\n".repeat(400)}`;
  const detail = failureDetail({ stdout, stderr: "" });
  expect(detail).toContain("Error: Invariant NoRearmByCutRun is violated.");
  expect(detail.length).toBeLessThan(3200);
});

test("check-tla names the missing java binary instead of crashing", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-check-tla-java-"));
  try {
    writeFileSync(join(dir, "S.tla"), "---- MODULE S ----\n====\n");
    writeFileSync(join(dir, "S.matrix"), "spec S.tla\nrun base | N=1\n");
    const res = spawnSync(process.execPath, [join(repoRoot, "tools", "check-tla.mjs"), join(dir, "S.matrix")], {
      encoding: "utf8",
      env: { ...process.env, JAVA: join(dir, "no-such-java"), TLA2TOOLS: join(dir, "S.tla") },
    });
    expect(res.status).toBe(2);
    expect(res.stdout).toBe("");
    const lines = res.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith(`Could not run ${join(dir, "no-such-java")}: `);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check-tla runs a relative JAVA from the caller's directory, not the scratch dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-check-tla-relative-"));
  try {
    writeFileSync(join(dir, "S.tla"), "---- MODULE S ----\n====\n");
    writeFileSync(join(dir, "S.matrix"), "spec S.tla\nrun base | N=1\n");
    writeFileSync(join(dir, "fake-java"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const res = spawnSync(process.execPath, [join(repoRoot, "tools", "check-tla.mjs"), "S.matrix"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, JAVA: "./fake-java", TLA2TOOLS: "S.tla" },
    });
    expect(res.stdout).toContain("PASS [pass] base (exit 0)");
    expect(res.status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check-tla fails a run that outgrows the output buffer and goes on to the next", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-check-tla-loud-"));
  try {
    writeFileSync(join(dir, "S.tla"), "---- MODULE S ----\n====\n");
    writeFileSync(join(dir, "S.matrix"), "spec S.tla\nrun first | N=1\nrun second | N=2\n");
    const loud = join(dir, "loud-java");
    writeFileSync(loud, "#!/bin/sh\nhead -c 1200000 /dev/zero | tr '\\0' x\n", { mode: 0o755 });
    const res = spawnSync(process.execPath, [join(repoRoot, "tools", "check-tla.mjs"), join(dir, "S.matrix")], {
      encoding: "utf8",
      env: { ...process.env, JAVA: loud, TLA2TOOLS: join(dir, "S.tla") },
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("FAIL [pass] first");
    expect(res.stdout).toContain("FAIL [pass] second");
    expect(res.stderr).toContain("ENOBUFS");
    expect(res.stderr).toContain("2 TLA+ check(s) failed");
    expect(res.stderr).not.toContain("Could not run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseMatrix parses tla/PiScheduler.matrix and every reach target resolves uniquely", () => {
  const { runs, reaches } = parseMatrix(readFileSync(join(repoRoot, "tla", "PiScheduler.matrix"), "utf8"));
  expect(runs.length).toBe(15);
  expect(reaches.length).toBe(11);
  for (const reach of reaches) {
    expect(() => resolveReachBase(reach, runs)).not.toThrow();
  }
});

test("parseMatrix rejects an empty or comment-only matrix", () => {
  expect(() => parseMatrix("# comment only\n\n")).toThrow("no runs");
});

test("parseMatrix rejects a finding run with multiple checks", () => {
  const bad = "spec S.tla\ncheck INVARIANTS A B\nrun finding two | X=1\n";
  expect(() => parseMatrix(bad)).toThrow("exactly one invariant or property");
});

test("resolveReachBase rejects ambiguous and missing reach targets", () => {
  const runs = [
    { spec: "S.tla", section: 1, label: "strict w=2 l=1" },
    { spec: "S.tla", section: 1, label: "strict w=2 l=2" },
  ];
  expect(() => resolveReachBase({ spec: "S.tla", section: 1, pred: "P", target: "strict w=2" }, runs)).toThrow("Ambiguous");
  expect(() => resolveReachBase({ spec: "S.tla", section: 1, pred: "P", target: "missing" }, runs)).toThrow("No run matching");
});

test("verifyFindingOutput requires the named invariant to be violated, not an unrelated one", () => {
  const run = { invariants: ["NoRearmByCutRun"], properties: [] };
  expect(verifyFindingOutput(run, { status: 12, stdout: "Error: Invariant NoRearmByCutRun is violated.\n", stderr: "" })).toBe(true);
  expect(verifyFindingOutput(run, { status: 12, stdout: "Error: Invariant TypeOK is violated.\n", stderr: "" })).toBe(false);
  expect(verifyFindingOutput(run, { status: 13, stdout: "Error: Temporal properties were violated.\n", stderr: "" })).toBe(false);
});

test("invariantViolated counts a violation in the initial state, as TLC words it", () => {
  const output = "Error: Invariant Not_AtZero is violated by the initial state:\nx = 0\n";
  expect(invariantViolated(12, output, "Not_AtZero")).toBe(true);
  expect(invariantViolated(12, "Error: Invariant Not_AtOne is violated.\n", "Not_AtOne")).toBe(true);
  expect(invariantViolated(12, output, "Not_AtOne")).toBe(false);
  expect(invariantViolated(11, output, "Not_AtZero")).toBe(false);
  const run = { invariants: ["TypeOK"], properties: [] };
  expect(verifyFindingOutput(run, { status: 12, stdout: "Error: Invariant TypeOK is violated by the initial state:\n", stderr: "" })).toBe(true);
});
