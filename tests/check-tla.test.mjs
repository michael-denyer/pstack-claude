import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { registerSchedule, Scheduler } from "../plugins/pstack/pi/schedule.ts";
import { failureDetail, invariantViolated, parseMatrix, resolveReachBase, runPassed, selectChecker, verifyFindingOutput } from "../tools/check-tla.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
// Clears the checker variables a developer's shell may export, then applies the test's own.
const checkerEnv = (extra) => ({ ...process.env, EVERYSTATE: "", JAVA: "", TLA2TOOLS: "", ...extra });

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
      env: checkerEnv({ JAVA: join(dir, "no-such-java"), TLA2TOOLS: join(dir, "S.tla") }),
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
      env: checkerEnv({ JAVA: "./fake-java", TLA2TOOLS: "S.tla" }),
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
      env: checkerEnv({ JAVA: loud, TLA2TOOLS: join(dir, "S.tla") }),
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
  expect(runs.length).toBe(14);
  expect(reaches.length).toBe(14);
  for (const reach of reaches) {
    expect(() => resolveReachBase(reach, runs)).not.toThrow();
  }
});

// What PiScheduler.tla can cite as schedule.ts#name: Scheduler members, and what registerSchedule registers.
function scheduleNames() {
  const names = new Set();
  const scheduler = new Scheduler();
  registerSchedule(
    {
      on: (event) => names.add(event),
      registerTool: (tool) => names.add(tool.name),
      registerCommand: (name) => names.add(`/${name}`),
    },
    scheduler,
    {},
  );
  for (const member of [...Object.keys(scheduler), ...Object.getOwnPropertyNames(Scheduler.prototype)]) {
    names.add(`Scheduler.${member}`);
  }
  return names;
}

test("PiScheduler cites schedule.ts by names that still exist, never by line number", () => {
  const model = ["tla", "matrix", "mutations"]
    .map((extension) => readFileSync(join(repoRoot, "tla", `PiScheduler.${extension}`), "utf8"))
    .join("\n");
  const cited = [...model.matchAll(/schedule\.ts#(\/?\w+(?:\.\w+)?)/g)].map((match) => match[1]);
  expect(cited).not.toEqual([]);
  const names = scheduleNames();
  expect(cited.filter((name) => !names.has(name))).toEqual([]);
  // "schedule.ts:62", and the bare ":67" that can follow it.
  expect(model.match(/^(?:.*(?:\.\w+|[\s(]))?:\d.*$/gm)).toBeNull();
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

test("selectChecker runs everystate with TLC's flags when EVERYSTATE is set, and needs no jar", () => {
  expect(selectChecker({ EVERYSTATE: "everystate" })).toEqual({
    name: "everystate",
    command: "everystate",
    prefix: [],
    versionArgs: ["--version"],
  });
  expect(selectChecker({ EVERYSTATE: "everystate", TLA2TOOLS: "/no/such.jar", JAVA: "java" }).command).toBe("everystate");
  expect(selectChecker({ EVERYSTATE: "./bin/everystate" }).command).toBe(join(process.cwd(), "bin", "everystate"));
});

test("selectChecker falls back to TLC on java, and names both options when neither is set", () => {
  const jar = join(repoRoot, "tla", "PiScheduler.tla");
  expect(selectChecker({ TLA2TOOLS: jar })).toEqual({
    name: "java",
    command: "java",
    prefix: ["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC"],
    versionArgs: ["-version"],
  });
  expect(selectChecker({}).error).toContain("Set EVERYSTATE");
  expect(selectChecker({ TLA2TOOLS: "/no/such.jar" }).error).toContain("TLA2TOOLS");
});

test("check-tla passes TLC's flags straight to everystate and reads its exit codes", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-check-tla-everystate-"));
  try {
    writeFileSync(join(dir, "S.tla"), "---- MODULE S ----\n====\n");
    writeFileSync(
      join(dir, "S.matrix"),
      "spec S.tla\nrun base | N=1\ncheck INVARIANTS Inv\nrun finding broken | N=2\nreach AtTwo | base\n",
    );
    const log = join(dir, "calls.log");
    // Records each call; violates Inv on the finding run and Not_AtTwo on the reach run, as TLC words it.
    const fake = join(dir, "fake-everystate");
    writeFileSync(
      fake,
      `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  *Reach_AtTwo.tla) echo "Error: Invariant Not_AtTwo is violated."; exit 12 ;;
  *-config*) grep -q "N = 2" check.cfg && { echo "Error: Invariant Inv is violated."; exit 12; } ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const res = spawnSync(process.execPath, [join(repoRoot, "tools", "check-tla.mjs"), join(dir, "S.matrix")], {
      encoding: "utf8",
      env: checkerEnv({ EVERYSTATE: fake }),
    });
    expect(res.stderr).toBe("");
    expect(res.stdout).toStartWith("checker: everystate (");
    expect(res.stdout).toContain("PASS [pass] base (exit 0)");
    expect(res.stdout).toContain("PASS [expected-fail] finding broken (exit 12)");
    expect(res.stdout).toContain("PASS [reach] AtTwo (base, exit 12)");
    expect(res.status).toBe(0);
    const calls = readFileSync(log, "utf8").trim().split("\n");
    expect(calls[0]).toBe("--version");
    expect(calls.slice(1)).toHaveLength(3);
    for (const call of calls.slice(1)) {
      expect(call).toMatch(/^-workers auto (-deadlock )?-cleanup -metadir \S+ -config (check|reach)\.cfg \S+\.tla$/);
    }
    for (const call of calls.slice(1)) {
      expect(call.includes("-deadlock")).toBe(call.includes("Reach_"));
    }
    expect(calls.filter((call) => call.includes("Reach_"))).toHaveLength(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check-tla names a missing everystate binary instead of crashing", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-check-tla-no-everystate-"));
  try {
    writeFileSync(join(dir, "S.tla"), "---- MODULE S ----\n====\n");
    writeFileSync(join(dir, "S.matrix"), "spec S.tla\nrun base | N=1\n");
    const res = spawnSync(process.execPath, [join(repoRoot, "tools", "check-tla.mjs"), join(dir, "S.matrix")], {
      encoding: "utf8",
      env: checkerEnv({ EVERYSTATE: join(dir, "no-such-everystate") }),
    });
    expect(res.status).toBe(2);
    expect(res.stderr.trim()).toStartWith(`Could not run ${join(dir, "no-such-everystate")}: `);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyFindingOutput accepts TLC's generic liveness wording and everystate's wording that names the property", () => {
  const run = { invariants: [], properties: ["Live"] };
  expect(verifyFindingOutput(run, { status: 13, stdout: "Error: Temporal property Live was violated.\n", stderr: "" })).toBe(true);
  expect(verifyFindingOutput(run, { status: 13, stdout: "Error: Temporal properties were violated.\n", stderr: "" })).toBe(true);
  expect(verifyFindingOutput(run, { status: 13, stdout: "Error: Temporal property Other was violated.\n", stderr: "" })).toBe(false);
  expect(verifyFindingOutput(run, { status: 12, stdout: "Error: Temporal property Live was violated.\n", stderr: "" })).toBe(false);
});
