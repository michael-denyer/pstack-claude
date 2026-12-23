// tools/sync.mjs as a command, run in a fixture port against a fixture upstream.
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { RUNTIMES } from "../tools/runtimes.mjs";
import { tree, useSyncFixtures } from "./sync-fixtures.mjs";

useSyncFixtures();

describe("sync CLI", () => {
  const declareS = (kind) => ({
    "plugins/pstack/skills/s.md": { kind, why: "Fixture fork.", since: "0.9.48", upstream: "not-proposed" },
  });

  function cli({ oldText, newText, localText, forks = {} }) {
    const root = tree({});
    const upstream = join(root, "upstream");
    mkdirSync(join(upstream, "skills"), { recursive: true });
    const git = (...args) => execFileSync("git", ["-C", upstream, ...args], { encoding: "utf8", env: process.env }).trim();
    git("init", "-b", "main");
    const commit = (text) => {
      writeFileSync(join(upstream, "skills/s.md"), text);
      git("add", ".");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "update");
      return git("rev-parse", "HEAD");
    };
    const oldSha = commit(oldText);
    const newSha = commit(newText);

    const port = join(root, "port");
    for (const file of ["sync.mjs", "generate.mjs", "hook-schema.mjs", "markdown.mjs", "models.mjs", "plugin.mjs", "plugin-layout.mjs", "runtimes.mjs", "harnesses", "validate-skills.mjs", "substitutions.json"]) {
      cpSync(join(import.meta.dir, "../tools", file), join(port, "tools", file), { recursive: true });
    }
    cpSync(join(import.meta.dir, "../installer/lib/harnesses.mjs"), join(port, "installer/lib/harnesses.mjs"));
    symlinkSync(join(import.meta.dir, "../node_modules"), join(port, "node_modules"));
    cpSync(join(import.meta.dir, "../plugins/pstack/models.json"), join(port, "plugins/pstack/models.json"));
    mkdirSync(join(port, "plugins/pstack/skills"));
    writeFileSync(join(port, "plugins/pstack/skills/s.md"), localText);
    for (const runtime of RUNTIMES) {
      mkdirSync(join(port, runtime.tools, ".."), { recursive: true });
      writeFileSync(join(port, runtime.tools), `${runtime.notesHeader}\n|-------|----------|\n`);
    }
    for (const { skill } of JSON.parse(readFileSync(join(port, "plugins/pstack/models.json"), "utf8")).roles) {
      mkdirSync(join(port, "plugins/pstack/skills", skill), { recursive: true });
      writeFileSync(join(port, "plugins/pstack/skills", skill, "SKILL.md"), "");
    }
    writeFileSync(
      join(port, "tools/upstream.json"),
      JSON.stringify({
        remote: upstream,
        components: { kit: { upstreamPath: "skills", localPath: "plugins/pstack/skills", sha: oldSha } },
      }),
    );
    writeFileSync(join(port, "tools/forks.json"), JSON.stringify({ kit: forks }));
    const scratch = join(root, "tmp");
    mkdirSync(scratch);
    const runAt = (sha, ...flags) =>
      spawnSync(process.execPath, [join(port, "tools/sync.mjs"), "kit", sha, ...flags], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: scratch },
      });
    const run = (...flags) => runAt(newSha, ...flags);
    const pin = () => JSON.parse(readFileSync(join(port, "tools/upstream.json"), "utf8")).components.kit.sha;
    const local = () => readFileSync(join(port, "plugins/pstack/skills/s.md"), "utf8");
    return { oldSha, newSha, scratch, run, runAt, pin, local, port, upstream };
  }

  test("with PSTACK_UPSTREAM_CLONE, a dry run and --check-rules read that clone, and neither clone the remote nor change the clone", () => {
    const { port, scratch, oldSha, upstream } = cli({ oldText: "one\n", newText: "one\n", localText: "x\n" });
    const upstreamJson = join(port, "tools/upstream.json");
    writeFileSync(upstreamJson, JSON.stringify({ ...JSON.parse(readFileSync(upstreamJson, "utf8")), remote: join(port, "absent") }));
    writeFileSync(
      join(port, "tools/substitutions.json"),
      JSON.stringify({ substitutions: [{ pattern: "one", replacement: "x", rationale: "fixture" }], denylist: [] }),
    );
    const sync = (...args) =>
      spawnSync(process.execPath, [join(port, "tools/sync.mjs"), ...args], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: scratch, PSTACK_UPSTREAM_CLONE: upstream },
      });
    // A developer's clone may hold a worktree entry whose directory is gone,
    // and a sparse checkout. The run must neither prune the one nor inherit the other.
    const git = (...args) => execFileSync("git", ["-C", upstream, ...args], { encoding: "utf8", env: process.env });
    git("worktree", "add", "--detach", join(port, "../moved"));
    rmSync(join(port, "../moved"), { recursive: true, force: true });
    git("sparse-checkout", "set", "--no-cone", "/README");
    const worktrees = git("worktree", "list", "--porcelain");

    const dryRun = sync("kit", oldSha, "--dry-run");
    const rules = sync("--check-rules");

    for (const result of [dryRun, rules]) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain("cloning");
      expect(result.stdout).toStartWith(`reading ${join(port, "absent")} from the clone at ${upstream} ...\n`);
    }
    expect(dryRun.stdout).toContain("dry run; unchanged: 1 files, excluded: 0\n");
    expect(rules.stdout).toContain("ok: each of the 1 substitution rules matches upstream at the pinned SHAs\n");
    expect(git("worktree", "list", "--porcelain")).toBe(worktrees);
    expect(readdirSync(scratch).filter((name) => name.startsWith("pstack-"))).toEqual([]);
  });

  // Upstream force-pushed: no branch or tag reaches the pin, so a clone of the
  // branches lacks it, but the remote still serves the commit by its SHA.
  test("with PSTACK_UPSTREAM_CLONE, a pin the clone lacks is fetched from the remote, and the clone stays without it", () => {
    const { port, scratch, upstream } = cli({ oldText: "one\n", newText: "one\n", localText: "x\n" });
    const root = join(port, "..");
    const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: process.env }).trim();
    const shared = join(root, "shared");
    execFileSync("git", ["clone", "--no-checkout", upstream, shared], { encoding: "utf8", env: process.env });
    git(upstream, "checkout", "-b", "gone");
    writeFileSync(join(upstream, "skills/s.md"), "one\n");
    git(upstream, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "lost");
    const lost = git(upstream, "rev-parse", "HEAD");
    git(upstream, "checkout", "main");
    git(upstream, "branch", "-D", "gone");
    git(upstream, "config", "uploadpack.allowAnySHA1InWant", "true");
    const upstreamJson = join(port, "tools/upstream.json");
    const spec = JSON.parse(readFileSync(upstreamJson, "utf8"));
    spec.components.kit.sha = lost;
    writeFileSync(upstreamJson, JSON.stringify(spec));
    writeFileSync(
      join(port, "tools/substitutions.json"),
      JSON.stringify({ substitutions: [{ pattern: "one", replacement: "x", rationale: "fixture" }], denylist: [] }),
    );
    const sync = (...args) =>
      spawnSync(process.execPath, [join(port, "tools/sync.mjs"), ...args], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: scratch, PSTACK_UPSTREAM_CLONE: shared },
      });

    const dryRun = sync("kit", lost, "--dry-run");
    const rules = sync("--check-rules");

    for (const result of [dryRun, rules]) expect(result.status, result.stderr).toBe(0);
    expect(dryRun.stdout).toContain("dry run; unchanged: 1 files, excluded: 0\n");
    expect(rules.stdout).toContain("ok: each of the 1 substitution rules matches upstream at the pinned SHAs\n");
    expect(spawnSync("git", ["-C", shared, "cat-file", "-e", `${lost}^{commit}`]).status).not.toBe(0);
    expect(readdirSync(scratch).filter((name) => name.startsWith("pstack-"))).toEqual([]);
  });

  test("with PSTACK_UPSTREAM_CLONE, a pin in neither the clone nor the remote fails with a message that names it", () => {
    const { port, scratch, upstream } = cli({ oldText: "one\n", newText: "one\n", localText: "x\n" });
    const missing = "0123456789abcdef0123456789abcdef01234567";
    const upstreamJson = join(port, "tools/upstream.json");
    const spec = JSON.parse(readFileSync(upstreamJson, "utf8"));
    spec.components.kit.sha = missing;
    writeFileSync(upstreamJson, JSON.stringify(spec));

    const result = spawnSync(process.execPath, [join(port, "tools/sync.mjs"), "--check-rules"], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: scratch, PSTACK_UPSTREAM_CLONE: upstream },
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`commit ${missing} is not in the clone at ${upstream}, and ${upstream} did not serve it`);
    expect(readdirSync(scratch).filter((name) => name.startsWith("pstack-"))).toEqual([]);
  });

  test("--check-rules fails on a rule that matches nothing at the pin, and passes once it is gone", () => {
    const { port, scratch } = cli({ oldText: "use the Task tool\n", newText: "use the Task tool\n", localText: "" });
    const rule = (pattern) => ({ pattern, replacement: "x", rationale: "fixture" });
    const check = (...substitutions) => {
      writeFileSync(join(port, "tools/substitutions.json"), JSON.stringify({ substitutions, denylist: [] }));
      return spawnSync(process.execPath, [join(port, "tools/sync.mjs"), "--check-rules"], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: scratch },
      });
    };

    const failing = check(rule("Task tool"), rule("cloud workers"));
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain("FAIL: substitution rules that match no upstream file");
    expect(failing.stderr).toContain("  cloud workers\n");
    expect(failing.stderr).not.toContain("  Task tool\n");

    const passing = check(rule("Task tool"));
    expect(passing.status).toBe(0);
    expect(passing.stdout).toContain("ok: each of the 1 substitution rules matches upstream at the pinned SHAs");
    expect(readdirSync(scratch).filter((name) => name.startsWith("pstack-"))).toEqual([]);
  });

  test("a denylist failure exits 1 and removes its scratch clone", () => {
    const { run, scratch } = cli({ oldText: "one\n", newText: "run control-cli\n", localText: "one\n" });

    const result = run("--dry-run");

    expect(result.stderr).toContain("FAIL: Cursor-isms");
    expect(result.status).toBe(1);
    expect(readdirSync(scratch).filter((name) => name.startsWith("pstack-"))).toEqual([]);
  });

  test("a run with a text conflict writes the markers and advances the pin", () => {
    const { run, pin, local, newSha } = cli({
      oldText: "one\n",
      newText: "two\n",
      localText: "port\n",
      forks: declareS("policy"),
    });

    const result = run();

    expect(result.status).toBe(0);
    expect(pin()).toBe(newSha);
    expect(local()).toBe("<<<<<<< local\nport\n=======\ntwo\n>>>>>>> upstream\n");
  });

  test("a denylist hit leaves the pin and the tree alone", () => {
    const { run, pin, local, oldSha } = cli({ oldText: "one\n", newText: "run control-cli\n", localText: "one\n" });

    const result = run();

    expect(result.status).toBe(1);
    expect(pin()).toBe(oldSha);
    expect(local()).toBe("one\n");
  });

  test("a dry run prints each fork's changed lines with a total, then the port-only files", () => {
    const { run } = cli({ oldText: "one\n", newText: "one\n", localText: "one\nport\n", forks: declareS("policy") });
    const models = JSON.parse(readFileSync(join(import.meta.dir, "../plugins/pstack/models.json"), "utf8"));
    const roleSkills = [...new Set(models.roles.map((r) => r.skill))];

    const result = run("--dry-run");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "\nforked (upstream untouched): 1\n     1 policy plugins/pstack/skills/s.md\n     1 total changed lines\n",
    );
    expect(result.stderr).not.toContain("tools/forks.json");
    const portOnly = [
      ...roleSkills.map((skill) => `${skill}/SKILL.md`),
      ...RUNTIMES.map((runtime) => runtime.tools.replace("plugins/pstack/skills/", "")),
    ];
    expect(result.stdout).toContain(`\nport-only: ${portOnly.length} files\n`);
    for (const rel of portOnly) expect(result.stdout).toContain(`\n  plugins/pstack/skills/${rel}\n`);
  });

  test("a dry run prints mode in place of a count for a mode-only fork", () => {
    const { run, port } = cli({ oldText: "one\n", newText: "one\n", localText: "one\n", forks: declareS("port-feature") });
    chmodSync(join(port, "plugins/pstack/skills/s.md"), 0o755);

    const result = run("--dry-run");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("  mode port-feature plugins/pstack/skills/s.md\n     0 total changed lines\n");
  });

  test("an undeclared fork fails the dry run and the real run naming its path, and nothing is written", () => {
    const { run, pin, local, oldSha } = cli({ oldText: "one\n", newText: "two\n", localText: "port\n" });
    const failure = "FAIL: forks with no entry under kit in tools/forks.json";

    const dryRun = run("--dry-run");
    const actual = run();

    for (const result of [dryRun, actual]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${failure}; declare each or restore upstream's form, then rerun:\n  plugins/pstack/skills/s.md\n`);
    }
    expect(pin()).toBe(oldSha);
    expect(local()).toBe("port\n");
  });

  test("a binary file changed on both sides fails the dry run and the real run naming its path, and nothing is written", () => {
    const [oldText, newText, localText] = [1, 2, 3].map((byte) => Buffer.from([0, byte]));
    const { run, pin, port, oldSha } = cli({ oldText, newText, localText, forks: declareS("policy") });
    const failure =
      "FAIL: binary files changed upstream and in the port cannot carry conflict markers;\n" +
      "replace each with upstream's version or add it to exclude in tools/upstream.json, then rerun:\n" +
      "  plugins/pstack/skills/s.md\n";

    for (const result of [run("--dry-run"), run()]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(failure);
    }
    expect(pin()).toBe(oldSha);
    expect(readFileSync(join(port, "plugins/pstack/skills/s.md"))).toEqual(localText);
  });

  test("a path collision fails the dry run and the real run naming its path, and nothing is written", () => {
    const { run, pin, oldSha, port } = cli({ oldText: "one\n", newText: "two\n", localText: "one\n" });
    const skill = join(port, "plugins/pstack/skills/s.md");
    rmSync(skill);
    mkdirSync(skill);
    writeFileSync(join(skill, "inner.md"), "the port's own\n");
    const failure =
      "FAIL: port paths the tree cannot hold next to upstream's; rename or delete each, then rerun:\n" +
      "  plugins/pstack/skills/s.md (a directory where upstream has a file)\n";

    for (const result of [run("--dry-run"), run()]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(failure);
    }
    expect(pin()).toBe(oldSha);
    expect(readdirSync(skill)).toEqual(["inner.md"]);
  });

  test("a stray argument fails naming it above the usage line, and nothing is written or pinned", () => {
    const { run, pin, local, oldSha } = cli({ oldText: "one\n", newText: "two\n", localText: "one\n" });
    const usage = "usage: bun tools/sync.mjs <kit> <new-sha> [--dry-run]\n";

    for (const [flags, named] of [
      [["--dry"], 'unexpected argument: "--dry"\n'],
      [["--dry-run=1"], 'unexpected argument: "--dry-run=1"\n'],
      [["--dry-run", "extra", ""], 'unexpected argument: "extra"\nunexpected argument: ""\n'],
    ]) {
      const result = run(...flags);

      expect(result.status).toBe(2);
      expect(result.stderr).toContain(named + usage);
    }
    expect(pin()).toBe(oldSha);
    expect(local()).toBe("one\n");
  });

  test("a declaration whose path is no longer forked warns and passes on a sync to a new SHA", () => {
    const { run } = cli({ oldText: "one\n", newText: "one\n", localText: "one\n", forks: declareS("policy") });

    const result = run("--dry-run");

    expect(result.status).toBe(0);
    expect(result.stderr).toContain(
      "warning: tools/forks.json declares plugins/pstack/skills/s.md under kit, but it is no longer forked (unchanged); delete the entry\n",
    );
  });

  test("a declaration whose path is not forked at the pinned SHA fails the dry run and the real run", () => {
    const { runAt, oldSha } = cli({ oldText: "one\n", newText: "one\n", localText: "one\n", forks: declareS("policy") });

    for (const result of [runAt(oldSha, "--dry-run"), runAt(oldSha)]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "FAIL: tools/forks.json declares paths under kit that are not forked at the pinned SHA; delete each entry, then rerun:\n  plugins/pstack/skills/s.md is no longer forked (unchanged)\n",
      );
    }
  });

  test("an upstream file the port lacks fails a run at the pinned SHA naming it, and nothing is written", () => {
    const { runAt, oldSha, port } = cli({ oldText: "one\n", newText: "one\n", localText: "one\n" });
    const skill = join(port, "plugins/pstack/skills/s.md");
    rmSync(skill);
    const failure =
      "FAIL: upstream files the port lacks at the pinned SHA; restore each or add it to exclude in tools/upstream.json, then rerun:\n" +
      "  plugins/pstack/skills/s.md\n";

    for (const result of [runAt(oldSha, "--dry-run"), runAt(oldSha)]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(failure);
    }
    expect(existsSync(skill)).toBe(false);
  });

  test.each([
    ["an abbreviated pin and a full argument", 7, 40],
    ["a full pin and an abbreviated argument", 40, 7],
  ])("the pinned-SHA check resolves both commits, so %s still count as the pin", (_, pinLength, argLength) => {
    const { runAt, oldSha, port } = cli({ oldText: "one\n", newText: "one\n", localText: "one\n", forks: declareS("policy") });
    const upstreamJson = join(port, "tools/upstream.json");
    const upstream = JSON.parse(readFileSync(upstreamJson, "utf8"));
    upstream.components.kit.sha = oldSha.slice(0, pinLength);
    writeFileSync(upstreamJson, JSON.stringify(upstream));

    const result = runAt(oldSha.slice(0, argLength), "--dry-run");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("FAIL: tools/forks.json declares paths under kit that are not forked at the pinned SHA");
  });
});
