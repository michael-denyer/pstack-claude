import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assertSupportedLean, miseLeanTool, parseLeanToolchain } from "../lean/toolchain.ts";

const entry = path.join(import.meta.dirname, "../statechart.ts");
const corpus = path.join(import.meta.dirname, "lean-corpus/Clean");
const file = path.join(corpus, "Clean.lean");

test("a toolchain tag named after an Object.prototype member is unsupported", () => {
  const version = parseLeanToolchain("leanprover/lean4:valueOf\n");
  assert.equal(version, "valueOf");
  assert.throws(() => assertSupportedLean(version), /Unsupported Lean toolchain valueOf\./);
  assert.equal(miseLeanTool({ version, platform: "darwin_aarch64" }), undefined);
});

test("replay rejects a different qualified theorem with the same final name", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-replay-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  const result = spawnSync(process.execPath, [entry, file, "Other.main", "--out", out], {
    encoding: "utf8",
    env: { ...process.env, STATECHART_LEAN_REPLAY: corpus },
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /do not match requested/);
  assert.equal(fs.existsSync(out), false);
});

for (const source of ["PATH", "LEAN_SYSROOT"]) {
  test(`${source} checks Lake's Lean version in a filtered environment`, {
    skip: process.platform === "win32",
  }, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "statechart-lake-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const bin = path.join(root, "bin");
    const out = path.join(root, "out");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "lean"), "#!/bin/sh\necho 'Lean (version 4.34.1, Release)'\n", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "lake"), [
      "#!/bin/sh",
      "if test -n \"$PSTACK_TEST_UNRELATED\"; then echo unexpected-environment >&2; exit 1; fi",
      "echo 'Lake version 5.0.0-src (Lean version 4.20.0)'",
    ].join("\n"), { mode: 0o755 });
    const result = spawnSync(process.execPath, [entry, file, "Clean.main", "--out", out], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: [bin, process.env.PATH].join(path.delimiter),
        LEAN_SYSROOT: source === "LEAN_SYSROOT" ? root : "",
        PSTACK_TEST_UNRELATED: "present-in-parent",
        STATECHART_LEAN_REPLAY: "",
        STATECHART_LEAN_EXTRACT_CMD: "",
      },
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /lake must report Lean v4\.34\.1.*Lean version 4\.20\.0/);
    assert.equal(fs.existsSync(out), false);
  });
}
