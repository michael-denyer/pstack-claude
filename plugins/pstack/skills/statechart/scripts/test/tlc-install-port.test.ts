import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { childEnv } from "../run.ts";

const entry = path.join(import.meta.dirname, "../statechart.ts");
const spec = path.join(import.meta.dirname, "corpus/Counter/Counter.tla");

test(
  "TLC still missing after mise install fails with the lookup's reason",
  {
    skip: process.platform === "win32",
  },
  (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-mise-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const bin = path.join(root, "bin");
    const calls = path.join(root, "calls");
    const out = path.join(root, "out");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "mise"),
      [
        "#!/bin/sh",
        `echo "$1" >> '${calls}'`,
        'test "$1" = install && exit 0',
        'echo "mise ERROR $1: tool not installed" >&2',
        "exit 1",
      ].join("\n"),
      { mode: 0o755 },
    );
    const result = spawnSync(process.execPath, [entry, spec, "--out", out], {
      encoding: "utf8",
      env: childEnv({ PATH: [bin, process.env.PATH].join(path.delimiter) }),
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(
      result.stderr,
      /^Cannot find TLC after mise install: mise ERROR (where|which): tool not installed$/m,
    );
    assert.match(result.stderr, /Or set TLA2TOOLS to the path of tla2tools\.jar/);
    assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n").sort(), [
      "install",
      "where",
      "where",
      "which",
      "which",
    ]);
    assert.equal(fs.existsSync(out), false);
  },
);
