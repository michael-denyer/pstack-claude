#!/usr/bin/env bun
// Runs TLC, or everystate with TLC's flags, over tla/PiScheduler.matrix: safety/liveness checks, reachability
// witnesses (each reach predicate must be violated when negated), and expected
// finding runs (labels starting with "finding " must fail on their named check).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "./plugin.mjs";

export function parseMatrix(text) {
  let spec = null;
  let section = 0;
  let invariants = [];
  let properties = [];
  const runs = [];
  const reaches = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("spec ")) {
      spec = line.slice(5).trim();
      section++;
      invariants = [];
      properties = [];
    } else if (line.startsWith("check INVARIANTS ")) {
      invariants.push(...line.slice("check INVARIANTS ".length).trim().split(/\s+/));
    } else if (line.startsWith("check PROPERTIES ")) {
      properties.push(...line.slice("check PROPERTIES ".length).trim().split(/\s+/));
    } else if (line.startsWith("reach ")) {
      const [pred, target] = line.slice(6).split("|").map((s) => s.trim());
      if (!spec || !pred || !target) throw new Error(`Malformed reach directive: ${line}`);
      reaches.push({ spec, section, pred, target });
    } else if (line.startsWith("run ")) {
      const [label, consts] = line.slice(4).split("|").map((s) => s.trim());
      if (!spec || !label || !consts) throw new Error(`Malformed run directive: ${line}`);
      const expectFail = label.startsWith("finding ");
      if (expectFail && invariants.length + properties.length !== 1) {
        throw new Error(`Finding run "${label}" must check exactly one invariant or property`);
      }
      const constants = consts.split(/\s+/).map((token) => {
        const at = token.indexOf("=");
        if (at < 1 || at === token.length - 1) {
          throw new Error(`Malformed constant "${token}" in run "${label}": expected Name=Value`);
        }
        return [token.slice(0, at), token.slice(at + 1)];
      });
      runs.push({
        spec,
        section,
        label,
        constants,
        invariants: [...invariants],
        properties: [...properties],
        expectFail,
      });
    } else {
      throw new Error(`Unrecognized matrix directive: ${line}`);
    }
  }
  if (runs.length === 0) {
    throw new Error("Matrix defines no runs");
  }
  return { runs, reaches };
}

export function resolveReachBase(reach, runs) {
  const sameBlock = runs.filter((r) => r.spec === reach.spec && r.section === reach.section);
  const exact = sameBlock.filter((r) => r.label === reach.target);
  if (exact.length === 1) return exact[0];
  const prefixed = sameBlock.filter((r) => r.label === reach.target || r.label.startsWith(`${reach.target} `));
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) {
    throw new Error(`Ambiguous reach target "${reach.target}" for ${reach.pred}: matched ${prefixed.map((r) => r.label).join(", ")}`);
  }
  throw new Error(`No run matching reach target "${reach.target}" for ${reach.pred}`);
}

// TLC exit 12 with the named invariant broken, after some steps or in an initial state.
export function invariantViolated(status, output, invariant) {
  return (
    status === 12 &&
    (output.includes(`Invariant ${invariant} is violated.`) ||
      output.includes(`Invariant ${invariant} is violated by the initial state:`))
  );
}

export function verifyFindingOutput(run, res) {
  const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (run.invariants.length === 1) {
    return invariantViolated(res.status, output, run.invariants[0]);
  }
  if (run.properties.length === 1) {
    // TLC 1.7.4 names no property; everystate names the one it broke.
    return (
      res.status === 13 &&
      (output.includes("Temporal properties were violated.") ||
        output.includes(`Temporal property ${run.properties[0]} was violated.`))
    );
  }
  return false;
}

// A spawn error (ENOBUFS) fails the run: on Linux the child can still exit 0.
export function runPassed(run, res) {
  if (res.error) return false;
  return run.expectFail ? verifyFindingOutput(run, res) : res.status === 0;
}

// TLC's Error lines, then the tail of each stream. A long trace pushes the
// Error line out of the tail, so it is kept on its own.
export function failureDetail(res) {
  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";
  const tails = [stdout.slice(-1500), stderr.slice(-1500)];
  const errors = `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .filter((line) => line.startsWith("Error:") && !tails.some((tail) => tail.includes(line)));
  return [...errors, ...tails, ...(res.error ? [res.error.message] : [])].join("\n");
}

// The checker runs from a scratch dir, so a path is made absolute here; a bare name is looked up on PATH.
function resolveCommand(value) {
  return /[\\/]/.test(value) ? resolve(value) : value;
}

// EVERYSTATE picks everystate, which takes TLC's flags and exit codes (12 safety,
// 13 liveness) with no JVM. CI runs everystate only; TLC on JAVA (default java)
// with TLA2TOOLS is a local fallback.
export function selectChecker(env) {
  if (env.EVERYSTATE) {
    return { name: "everystate", command: resolveCommand(env.EVERYSTATE), prefix: [], versionArgs: ["--version"] };
  }
  const jar = env.TLA2TOOLS ? resolve(env.TLA2TOOLS) : "";
  if (!jar || !existsSync(jar)) {
    return { error: "Set EVERYSTATE to an everystate binary, or TLA2TOOLS to a tla2tools.jar path, before running tools/check-tla.mjs." };
  }
  return {
    name: "java",
    command: resolveCommand(env.JAVA || "java"),
    prefix: ["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC"],
    versionArgs: ["-version"],
  };
}

function runChecker({ checker, moduleFile, cfgFile, cfgBody, scratch, reach = false }) {
  const metaDir = join(scratch, "states");
  rmSync(metaDir, { recursive: true, force: true });
  writeFileSync(join(scratch, cfgFile), cfgBody, "utf8");
  return spawnSync(
    checker.command,
    [
      ...checker.prefix,
      "-workers",
      "auto",
      // A reach run looks for one state; a deadlock found first is not a missing witness.
      ...(reach ? ["-deadlock"] : []),
      "-cleanup",
      "-metadir",
      metaDir,
      "-config",
      cfgFile,
      moduleFile,
    ],
    { cwd: scratch, encoding: "utf8" },
  );
}

if (isMain(import.meta.url)) {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const matrixPath = process.argv[2] ? resolve(process.argv[2]) : join(repo, "tla", "PiScheduler.matrix");
  const checker = selectChecker(process.env);
  if (checker.error) {
    console.error(checker.error);
    process.exit(2);
  }
  // pid 0 means the checker never started. One that starts and then fails, or
  // overflows the output buffer, fails its run below like any other.
  const probe = spawnSync(checker.command, checker.versionArgs, { encoding: "utf8" });
  if (!probe.pid) {
    console.error(`Could not run ${checker.command}: ${probe.error?.message}`);
    process.exit(2);
  }
  // java -version writes to stderr, everystate --version to stdout. The cap keeps
  // a checker that floods its version output from flooding the log.
  const version = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`.trim().split(/\r?\n/)[0].slice(0, 200);
  console.log(`checker: ${checker.name} (${version})`);

  const tlaDir = dirname(matrixPath);
  const { runs, reaches } = parseMatrix(readFileSync(matrixPath, "utf8"));
  const resolvedReaches = reaches.map((reach) => ({ reach, base: resolveReachBase(reach, runs) }));
  const scratch = mkdtempSync(join(tmpdir(), "pstack-tla-check-"));
  let failures = 0;

  try {
    for (const spec of new Set([...runs.map((r) => r.spec), ...reaches.map((r) => r.spec)])) {
      copyFileSync(join(tlaDir, spec), join(scratch, spec));
    }

    for (const run of runs) {
      const lines = ["SPECIFICATION Spec"];
      for (const [k, v] of run.constants) lines.push(`CONSTANT ${k} = ${v}`);
      for (const inv of run.invariants) lines.push(`INVARIANT ${inv}`);
      for (const prop of run.properties) lines.push(`PROPERTY ${prop}`);

      const res = runChecker({
        checker,
        moduleFile: run.spec,
        cfgFile: "check.cfg",
        cfgBody: `${lines.join("\n")}\n`,
        scratch,
      });
      const ok = runPassed(run, res);
      console.log(`${ok ? "PASS" : "FAIL"} [${run.expectFail ? "expected-fail" : "pass"}] ${run.label} (exit ${res.status})`);
      if (!ok) {
        failures++;
        console.error(failureDetail(res));
      }
    }

    for (const { reach, base } of resolvedReaches) {
      const baseMod = reach.spec.replace(/\.tla$/, "");
      const wrapperMod = `Reach_${reach.pred}`;
      const wrapperFile = `${wrapperMod}.tla`;
      writeFileSync(
        join(scratch, wrapperFile),
        `---- MODULE ${wrapperMod} ----\nEXTENDS ${baseMod}\nNot_${reach.pred} == ~(${reach.pred})\n====\n`,
        "utf8",
      );
      const lines = ["SPECIFICATION Spec"];
      for (const [k, v] of base.constants) lines.push(`CONSTANT ${k} = ${v}`);
      lines.push(`INVARIANT Not_${reach.pred}`);
      const res = runChecker({
        checker,
        moduleFile: wrapperFile,
        cfgFile: "reach.cfg",
        cfgBody: `${lines.join("\n")}\n`,
        scratch,
        reach: true,
      });
      // A violation of Not_<pred> proves the reach predicate was reached.
      const ok = !res.error && invariantViolated(res.status, `${res.stdout}\n${res.stderr}`, `Not_${reach.pred}`);
      console.log(`${ok ? "PASS" : "FAIL"} [reach] ${reach.pred} (${reach.target}, exit ${res.status})`);
      if (!ok) {
        failures++;
        console.error(failureDetail(res));
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.error(`${failures} TLA+ check(s) failed`);
    process.exit(1);
  }
  console.log(`ok: ${runs.length} runs and ${reaches.length} reachability witnesses verified`);
}
