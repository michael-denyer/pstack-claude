// Tests the scan step of betterleaks.yml with a stub betterleaks binary.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = Bun.YAML.parse(readFileSync(new URL("../.github/workflows/betterleaks.yml", import.meta.url), "utf8"));
const step = workflow.jobs.betterleaks.steps.find(({ name }) => name === "Scan new commits");
const realGit = Bun.which("git");

let dir;
let repo;
let env;

const git = (...args) => execFileSync(realGit, args, { cwd: repo, env, encoding: "utf8", stdio: "pipe" }).trim();

function commit(path, text) {
  writeFileSync(join(repo, path), text);
  git("add", path);
  git("commit", "-m", path);
  return git("rev-parse", "HEAD");
}

function commandsIn(output) {
  const commands = [];
  let token = null;
  for (const line of output.split(/\r\n|\r|\n/)) {
    const [, name, data] = line.match(/^\s*::([^\s:]+).*?::(.*)/) ?? line.match(/##\[([^\s\]]+)[^\]]*\](.*)/) ?? [];
    if (!name) continue;
    if (token) {
      if (name === token) token = null;
    } else if (name === "stop-commands") token = data;
    else commands.push(name);
  }
  return commands;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pstack-betterleaks-"));
  repo = join(dir, "repo");
  mkdirSync(repo);
  mkdirSync(join(dir, "bin"));
  env = {
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    HOME: dir,
    LANG: "C.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  writeFileSync(
    join(dir, "bin/betterleaks"),
    '#!/bin/bash\nprintf "%s\\n" "$@" > "$SCANNED"\nprintf "%s" "${FAKE_OUTPUT:-}"\nexit "${BETTERLEAKS_STATUS:-0}"\n',
    { mode: 0o755 },
  );
  git("init", "--initial-branch=main");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function scan(base, extra = {}) {
  const scanned = join(dir, "scanned");
  writeFileSync(join(dir, "step.sh"), step.run);
  const { status, stdout, stderr } = spawnSync("bash", ["-e", join(dir, "step.sh")], {
    cwd: repo,
    env: { ...env, BASE_SHA: base, RUNNER_TEMP: dir, SCANNED: scanned, ...extra },
    encoding: "utf8",
  });
  expect(stderr).toBe("");
  const args = existsSync(scanned) ? readFileSync(scanned, "utf8").trim().split("\n") : [];
  return { status, args, output: stdout, commands: commandsIn(stdout) };
}

describe("the betterleaks scan step", () => {
  test("scans the commit range offline with redaction and allow markers disabled", () => {
    const base = commit("a.txt", "one\n");
    commit("b.txt", "two\n");
    const run = scan(base);
    expect(run.status).toBe(0);
    expect(run.args).toEqual([
      "git",
      "--no-banner",
      "--no-color",
      "--redact",
      "--no-allow-signatures",
      "--include",
      "merge-edits",
      "--revision",
      `${base}..HEAD`,
    ]);
    expect(run.args).not.toContain("-v");
    expect(run.args).not.toContain("--validate");
    expect(run.commands).toEqual([]);
  });

  test("omits --revision when the base commit is absent", () => {
    commit("a.txt", "one\n");
    const run = scan("0".repeat(40));
    expect(run.status).toBe(0);
    expect(run.args).not.toContain("--revision");
  });

  test("fails when betterleaks exits non-zero and suppresses workflow commands in output", () => {
    const base = commit("a.txt", "one\n");
    commit("b.txt", "two\n");
    const run = scan(base, {
      BETTERLEAKS_STATUS: "1",
      FAKE_OUTPUT: "::set-env name=FOO::bar\n##[error]spoofed\n",
    });
    expect(run.status).toBe(1);
    expect(run.commands).toEqual([]);
  });
});
