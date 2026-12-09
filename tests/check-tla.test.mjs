import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { invariantViolated, parseMatrix, resolveReachBase, verifyFindingOutput } from "../tools/check-tla.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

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
