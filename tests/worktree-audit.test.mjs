import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

import { candidates } from "../plugins/pstack/skills/reflect/scripts/script-lib.mjs";

import { defaultSettings, PSTACK_STATE_DIR } from "../plugins/pstack/pi/config.ts";
import { audit, classify, defaultTranscriptRoots, duSize, lastChats, pathSpellings, symlinkTargets } from "../plugins/pstack/skills/poteto-mode/scripts/worktree-audit.mjs";
import { removeDuring } from "./remove-during.mjs";
import { scratch } from "./scratch.mjs";

// Every runtime directory at its default under home, whatever this shell has set.
const noEnv = { claudeConfigDir: "", codexHome: "", piAgentDir: "", copilotHome: "" };

const script = join(import.meta.dir, "../plugins/pstack/skills/poteto-mode/scripts/worktree-audit.mjs");
// node's ESM loader takes a file URL, not a drive-lettered path.
const scriptUrl = pathToFileURL(script).href;
const noNode = spawnSync("node", ["--version"]).status !== 0;
// Windows ignores chmod, and root (or any process with CAP_DAC_OVERRIDE) lists
// a directory whatever its mode, so neither can make one unreadable.
const noChmod = (() => {
  if (process.platform === "win32") return true;
  const dir = mkdtempSync(join(tmpdir(), "worktree-audit-chmod-"));
  try {
    chmodSync(dir, 0o000);
    readdirSync(dir);
    return true;
  } catch (error) {
    if (error.code === "EACCES") return false;
    throw error;
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
})();
// The audit keys rows by git's spelling, which is forward-slashed on Windows.
const gitPath = (path) => path.replaceAll(sep, "/");
// Windows denies symlinkSync without the symlink privilege.
const noSymlinks = (() => {
  const dir = mkdtempSync(join(tmpdir(), "worktree-audit-symlink-"));
  try {
    symlinkSync(dir, join(dir, "link"));
    return false;
  } catch (error) {
    if (error.code === "EPERM") return true;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

const known = (value) => ({ known: true, value });
const unknown = { known: false };
const HEAD = "a".repeat(40);

describe("classify", () => {
  const ancestor = {
    trunk: known(true),
    head: known(HEAD),
    age: known(3),
    ancestry: known(true),
    dirty: known({ wip: 0, untracked: 0, ignored: 0 }),
    orphans: known(0),
    remote: known("pushed"),
    pr: known(null),
    recent: known(false),
    locked: known(null),
  };
  const mergedPr = { ...ancestor, ancestry: known(false), pr: known({ number: 8, state: "MERGED", headRefOid: HEAD }) };
  const allUnknown = Object.fromEntries(Object.keys(ancestor).map((name) => [name, unknown]));
  const wip = known({ wip: 1, untracked: 0, ignored: 0 });
  const untracked = known({ wip: 0, untracked: 2, ignored: 0 });
  const ignored = known({ wip: 0, untracked: 0, ignored: 1 });
  const orphans = known(1);
  const openPr = known({ number: 7, state: "OPEN", headRefOid: HEAD });

  test.each([
    ["an ancestor of the trunk", ancestor, "safe"],
    ["untracked files only", { ...ancestor, dirty: untracked }, "hold-untracked"],
    ["tracked and untracked work", { ...ancestor, dirty: known({ wip: 1, untracked: 2, ignored: 0 }) }, "hold-wip"],
    ["ignored files outside build and cache directories", { ...ancestor, dirty: ignored }, "hold-ignored"],
    ["untracked and ignored files", { ...ancestor, dirty: known({ wip: 0, untracked: 2, ignored: 1 }) }, "hold-untracked"],
    ["commits only the HEAD reflog keeps", { ...ancestor, orphans }, "hold-reflog"],
    ["reflog-only commits and ignored files", { ...ancestor, dirty: ignored, orphans }, "hold-reflog"],
    ["reflog-only commits with an open PR and a recent chat", { ...ancestor, orphans, pr: openPr, recent: known(true) }, "hold-reflog"],
    ["a merged PR whose head is the worktree HEAD", mergedPr, "safe"],
    ["commits beyond a merged PR head", { ...mergedPr, head: known("b".repeat(40)) }, "review"],
    ["a closed PR whose head is the worktree HEAD", { ...mergedPr, pr: known({ number: 9, state: "CLOSED", headRefOid: HEAD }) }, "review"],
    ["neither an ancestor nor a merged PR", { ...ancestor, ancestry: known(false) }, "review"],
    ["tracked uncommitted work", { ...ancestor, dirty: wip }, "hold-wip"],
    ["an open PR", { ...ancestor, pr: openPr }, "hold-open-pr"],
    ["a chat within four days", { ...ancestor, recent: known(true) }, "verify-recent-chat"],
    ["a locked worktree", { ...ancestor, locked: known("in use by agent 42") }, "hold-locked"],
    ["a locked worktree with tracked work and an open PR", { ...ancestor, locked: known("locked"), dirty: wip, pr: openPr }, "hold-locked"],
    ["tracked work with an open PR and a recent chat", { ...ancestor, dirty: wip, pr: openPr, recent: known(true) }, "hold-wip"],
    ["untracked files with an open PR and a recent chat", { ...ancestor, dirty: untracked, pr: openPr, recent: known(true) }, "hold-untracked"],
    ["an open PR with a recent chat", { ...ancestor, pr: openPr, recent: known(true) }, "hold-open-pr"],
    ["tracked work while every other fact is unknown", { ...allUnknown, dirty: wip }, "hold-wip"],
    ["untracked files while every other fact is unknown", { ...allUnknown, dirty: untracked }, "hold-untracked"],
    ["ignored files while every other fact is unknown", { ...allUnknown, dirty: ignored }, "hold-ignored"],
    ["reflog-only commits while every other fact is unknown", { ...allUnknown, orphans }, "hold-reflog"],
    ["a locked worktree while every other fact is unknown", { ...allUnknown, locked: known("locked") }, "hold-locked"],
    ["an open PR while every other fact is unknown", { ...allUnknown, pr: openPr }, "hold-open-pr"],
    ["a recent chat while every other fact is unknown", { ...allUnknown, recent: known(true) }, "verify-recent-chat"],
  ])("%s -> %s", (_, facts, bucket) => {
    expect(classify(facts)).toBe(bucket);
  });

  for (const [label, facts] of [["ancestor", ancestor], ["merged PR", mergedPr]]) {
    for (const name of Object.keys(facts)) {
      test(`an unknown ${name} keeps a ${label} out of safe`, () => {
        expect(classify({ ...facts, [name]: unknown })).toBe("review");
      });
    }
  }
});

const locked = [];
afterEach(() => {
  for (const path of locked.splice(0)) chmodSync(path, 0o755);
});

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function commit(worktree, message, content = `${message}\n`) {
  const file = `${message.replaceAll(" ", "-")}.txt`;
  writeFileSync(join(worktree, file), content);
  git("-C", worktree, "add", file);
  git("-C", worktree, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", message);
}

// A seed repo with a bare remote and a clone, so trunk resolution and the fetch run for real.
function createFixture({ trunk = "main", cloneArgs = [] } = {}) {
  // git reports resolved worktree paths; macOS tmpdir() sits behind the /var symlink.
  // Windows git reports long names where realpathSync keeps 8.3 ones like RUNNER~1.
  const root = realpathSync.native(scratch("worktree-audit-test-"));
  const seed = join(root, "seed");
  git("init", `--initial-branch=${trunk}`, seed);
  commit(seed, "base");
  git("-C", seed, "branch", "other");
  const remote = join(root, "remote.git");
  git("clone", "--bare", seed, remote);
  const repo = join(root, "repo");
  git("clone", ...cloneArgs, remote, repo);
  const transcripts = join(root, "transcripts");
  mkdirSync(transcripts);
  return { root, repo, remote, transcripts };
}

function addWorktree(fixture, name, ...args) {
  const path = join(fixture.root, name);
  git("-C", fixture.repo, "worktree", "add", ...(args.length ? args : ["-b", name]), path);
  return gitPath(path);
}

function writeTranscript(fixture, rel, worktree, mtimeSeconds) {
  const path = join(fixture.transcripts, rel);
  mkdirSync(dirname(path), { recursive: true });
  // A Windows session records its cwd with backslashes while git reports forward slashes.
  writeFileSync(path, `${JSON.stringify({ type: "user", cwd: worktree.replaceAll("/", sep) })}\n`);
  if (mtimeSeconds) utimesSync(path, mtimeSeconds, mtimeSeconds);
}

function runAudit(fixture, { prs = [], gh, transcripts = [fixture.transcripts], opencodeApi } = {}) {
  const warnings = [];
  const calls = [];
  const output = audit({
    repo: fixture.repo,
    transcripts,
    opencodeApi,
    warn: (line) => warnings.push(line),
    gh: gh ?? ((args, cwd) => {
      calls.push({ args, cwd });
      return JSON.stringify(prs);
    }),
  });
  const [header, ...lines] = output.trimEnd().split("\n");
  return { header, rows: lines.map((line) => line.split("\t")), warnings, calls };
}

const rowFor = (rows, worktree) => rows.find((row) => row.at(-1) === worktree);
const ymd = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

// node works out a link's target from its text where bun asks the kernel, so the two can disagree on a row.
function rowUnderNode(fixture, worktree) {
  const body = `const { audit } = await import(${JSON.stringify(scriptUrl)});
    process.stdout.write(audit({ repo: ${JSON.stringify(fixture.repo)}, transcripts: [${JSON.stringify(fixture.transcripts)}], gh: () => "[]" }));`;
  const run = spawnSync("node", ["--input-type=module", "-e", body], { encoding: "utf8" });
  expect(run.stderr).toBe("");
  return rowFor(run.stdout.trimEnd().split("\n").map((line) => line.split("\t")), worktree);
}
const head = (worktree) => git("-C", worktree, "rev-parse", "HEAD");

test("counts OpenCode's current Location at or under a worktree in the audited project", () => {
  const fixture = createFixture();
  const original = addWorktree(fixture, "original");
  const assigned = addWorktree(fixture, "assigned");
  const other = addWorktree(fixture, "assigned-other");
  const host = addWorktree(fixture, "host");
  const outer = addWorktree(fixture, "outer");
  const inner = addWorktree(fixture, "outer/inner", "-b", "outer-inner");
  const updated = Date.now();
  const moved = { id: "ses_moved", parentID: "ses_parent", projectID: "project", location: { directory: assigned }, time: { updated } };
  const { rows, warnings } = runAudit(fixture, {
    opencodeApi: (path) => {
      const url = new URL(path, "http://localhost");
      if (url.pathname === "/api/location") return { directory: gitPath(fixture.repo), project: { id: "project" } };
      if (url.searchParams.has("cursor")) return { data: [moved], cursor: { next: null } };
      return {
        data: [
          { ...moved, id: "ses_elsewhere", location: { directory: other }, title: original },
          { ...moved, id: "ses_other_project", projectID: "unrelated", location: { directory: original } },
          { ...moved, id: "ses_nested", location: { directory: `${host}/nested/deeper` } },
          { ...moved, id: "ses_inner", location: { directory: `${inner}/src` } },
          { ...moved, id: "ses_sibling", location: { directory: `${original}-sibling/src` } },
        ],
        cursor: { next: "page+2/=" },
      };
    },
  });
  expect(warnings).toEqual([]);
  expect(rowFor(rows, assigned).slice(6, 8)).toEqual([ymd(updated / 1000), "verify-recent-chat"]);
  expect(rowFor(rows, other).slice(6, 8)).toEqual([ymd(updated / 1000), "verify-recent-chat"]);
  expect(rowFor(rows, host).slice(6, 8)).toEqual([ymd(updated / 1000), "verify-recent-chat"]);
  expect(rowFor(rows, inner).slice(6, 8)).toEqual([ymd(updated / 1000), "verify-recent-chat"]);
  // Removing outer would remove inner's files too. Its bucket is hold-untracked from the nested checkout.
  expect(rowFor(rows, outer)[6]).toBe(ymd(updated / 1000));
  expect(rowFor(rows, original).slice(6, 8)).toEqual(["-", "safe"]);
});

test("distinguishes an empty OpenCode list from unavailable or partial metadata", () => {
  const fixture = createFixture();
  const assigned = addWorktree(fixture, "assigned");
  const quiet = addWorktree(fixture, "quiet");
  const updated = Date.now();
  const run = (page) => runAudit(fixture, {
    opencodeApi: (path) => path.startsWith("/api/location?")
      ? { directory: gitPath(fixture.repo), project: { id: "project" } }
      : page(path),
  });
  const empty = run(() => ({ data: [], cursor: { next: null } }));
  expect(rowFor(empty.rows, quiet).slice(6, 8)).toEqual(["-", "safe"]);
  expect(empty.warnings).toEqual([]);

  const unavailable = run(() => { throw new Error("service unavailable"); });
  expect(rowFor(unavailable.rows, quiet).slice(6, 8)).toEqual(["?", "review"]);
  expect(unavailable.warnings[0]).toContain("OpenCode");

  const partial = run((path) => path.includes("cursor=") ? { data: [] } : {
    data: [{ id: "ses_assigned", projectID: "project", location: { directory: assigned }, time: { updated } }],
    cursor: { next: "next-page" },
  });
  expect(rowFor(partial.rows, quiet).slice(6, 8)).toEqual(["?", "review"]);
  expect(rowFor(partial.rows, assigned).slice(6, 8)).toEqual([ymd(updated / 1000), "verify-recent-chat"]);
  expect(partial.warnings[0]).toContain("OpenCode");
});

test("audits every worktree of a fixture repo end to end", () => {
  const fixture = createFixture();
  const now = Math.floor(Date.now() / 1000);

  const ancestor = addWorktree(fixture, "ancestor");
  const spaced = addWorktree(fixture, "with spaces", "-b", "spaced");
  const detached = addWorktree(fixture, "detached", "--detach");
  const landed = addWorktree(fixture, "landed");
  commit(landed, "landed on trunk");
  git("-C", landed, "push", "origin", "HEAD:main");
  const merged = addWorktree(fixture, "merged");
  commit(merged, "squash merged", "x".repeat(512 * 1024));
  git("-C", merged, "push", "origin", "merged");
  const open = addWorktree(fixture, "open");
  const dirty = addWorktree(fixture, "dirty");
  commit(dirty, "tracked");
  writeFileSync(join(dirty, "tracked.txt"), "changed\n");
  const untracked = addWorktree(fixture, "untracked");
  writeFileSync(join(untracked, "notes.txt"), "untracked\n");
  mkdirSync(join(untracked, "src/feature"), { recursive: true });
  for (const name of ["a.ts", "b.ts"]) writeFileSync(join(untracked, "src/feature", name), "export {};\n");
  const mixed = addWorktree(fixture, "mixed");
  writeFileSync(join(mixed, "base.txt"), "changed\n");
  for (const name of ["a.ts", "b.ts"]) writeFileSync(join(mixed, name), "export {};\n");
  const inUse = addWorktree(fixture, "in-use");
  // git trims spaces, tabs and newlines from a reason, and leaves a form feed.
  git("-C", fixture.repo, "worktree", "lock", "--reason", "in use by agent 42\nuntil its\tPR lands\f", inUse);
  const lockedSilently = addWorktree(fixture, "locked-silently");
  git("-C", fixture.repo, "worktree", "lock", lockedSilently);
  const lockedAway = addWorktree(fixture, "locked-away");
  git("-C", fixture.repo, "worktree", "lock", "--reason", "on a removable drive", lockedAway);
  rmSync(lockedAway, { recursive: true });
  const chatted = addWorktree(fixture, "chatted-long");
  const prefix = addWorktree(fixture, "chatted");
  writeTranscript(fixture, "-proj/session/subagents/workflows/wf_1/agent-a.jsonl", chatted);
  const stale = addWorktree(fixture, "stale");
  const staleAt = now - 10 * 86400;
  writeTranscript(fixture, "-proj/old.jsonl", stale, staleAt);
  const broken = addWorktree(fixture, "broken");
  writeFileSync(join(fixture.repo, ".git/worktrees/broken/index"), "not an index\n");
  const gone = addWorktree(fixture, "gone");
  rmSync(gone, { recursive: true });

  const { header, rows, warnings, calls } = runAudit(fixture, {
    prs: [
      { number: 7, state: "OPEN", headRefName: "open", headRefOid: head(open) },
      { number: 8, state: "MERGED", headRefName: "merged", headRefOid: head(merged) },
    ],
  });

  expect(header).toBe("SIZE\tAGE\tMERGED\tDIRTY\tREMOTE\tPR\tLAST_CHAT\tBUCKET\tLOCKED\tWORKTREE");
  expect(warnings).toEqual([]);
  expect(calls).toHaveLength(1);
  expect(calls[0].args.join(" ")).toContain("--state all");
  expect(rows[0].at(-1)).toBe(merged);
  const today = ymd(now);
  const columns = (worktree) => rowFor(rows, worktree).slice(1);
  expect(columns(ancestor)).toEqual(["0d", "YES", "clean", "no-remote", "-", "-", "safe", "-", ancestor]);
  expect(columns(spaced)).toEqual(["0d", "YES", "clean", "no-remote", "-", "-", "safe", "-", spaced]);
  expect(columns(detached)).toEqual(["0d", "YES", "clean", "detached", "-", "-", "safe", "-", detached]);
  expect(columns(landed)).toEqual(["0d", "YES", "clean", "no-remote", "-", "-", "safe", "-", landed]);
  expect(columns(merged)).toEqual(["0d", "no", "clean", "pushed", "#8/MERGED", "-", "safe", "-", merged]);
  expect(columns(open)).toEqual(["0d", "YES", "clean", "no-remote", "#7/OPEN", "-", "hold-open-pr", "-", open]);
  expect(columns(dirty)).toEqual(["0d", "no", "wip:1", "no-remote", "-", "-", "hold-wip", "-", dirty]);
  expect(columns(untracked)).toEqual(["0d", "YES", "untracked:3", "no-remote", "-", "-", "hold-untracked", "-", untracked]);
  expect(columns(mixed)).toEqual(["0d", "YES", "wip:1,untracked:2", "no-remote", "-", "-", "hold-wip", "-", mixed]);
  expect(columns(inUse)).toEqual(["0d", "YES", "clean", "no-remote", "-", "-", "hold-locked", "in use by agent 42 until its PR lands", inUse]);
  expect(columns(lockedSilently)).toEqual(["0d", "YES", "clean", "no-remote", "-", "-", "hold-locked", "locked", lockedSilently]);
  // git never calls a locked worktree prunable, so its lock outlives its directory.
  expect(columns(lockedAway)).toEqual(["?", "?", "unknown", "unknown", "-", "-", "hold-locked", "on a removable drive", lockedAway]);
  expect(columns(chatted)).toEqual(["0d", "YES", "clean", "no-remote", "-", today, "verify-recent-chat", "-", chatted]);
  expect(columns(prefix)).toEqual(["0d", "YES", "clean", "no-remote", "-", "-", "safe", "-", prefix]);
  expect(columns(stale)).toEqual(["0d", "YES", "clean", "no-remote", "-", ymd(staleAt), "safe", "-", stale]);
  expect(columns(broken)).toEqual(["0d", "YES", "unknown", "no-remote", "-", "-", "review", "-", broken]);
  expect(rowFor(rows, gone)).toEqual(["-", "?", "-", "-", "-", "-", "-", "prunable", "-", gone]);
  expect(rows).toHaveLength(17);
});

test("a status.showUntrackedFiles=no config does not hide untracked files from the audit", () => {
  const fixture = createFixture();
  const hidden = addWorktree(fixture, "hidden");
  writeFileSync(join(hidden, "notes.txt"), "untracked\n");
  git("-C", fixture.repo, "config", "status.showUntrackedFiles", "no");
  expect(git("-C", hidden, "status", "--porcelain")).toBe("");
  const row = rowFor(runAudit(fixture).rows, hidden);
  expect([row[3], row[7]]).toEqual(["untracked:1", "hold-untracked"]);
});

test("an ignored file outside build and cache directories holds the worktree, ignored dependencies do not", () => {
  const fixture = createFixture();
  writeFileSync(join(fixture.repo, ".git/info/exclude"), ".env\nnode_modules/\n");
  const secrets = addWorktree(fixture, "secrets");
  writeFileSync(join(secrets, ".env"), "TOKEN=only-here\n");
  const deps = addWorktree(fixture, "deps");
  for (const dir of ["node_modules/pkg", "packages/app/node_modules/pkg"]) {
    mkdirSync(join(deps, dir), { recursive: true });
    writeFileSync(join(deps, dir, "index.js"), "module.exports = {};\n");
  }
  const { rows } = runAudit(fixture);
  const row = (worktree) => rowFor(rows, worktree);
  expect([row(secrets)[3], row(secrets)[7]]).toEqual(["ignored:1", "hold-ignored"]);
  expect([row(deps)[3], row(deps)[7]]).toEqual(["clean", "safe"]);
});

test("a commit only the worktree's HEAD reflog reaches holds it, a rebased branch's old tip does not", () => {
  const fixture = createFixture();
  const detached = addWorktree(fixture, "detached", "--detach");
  commit(detached, "detached work");
  git("-C", detached, "checkout", "--detach", "origin/main");
  const rebased = addWorktree(fixture, "rebased");
  commit(rebased, "feature");
  const landed = addWorktree(fixture, "landed");
  commit(landed, "trunk moves");
  git("-C", landed, "push", "origin", "HEAD:main");
  git("-C", rebased, "fetch", "origin");
  git("-C", rebased, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "rebase", "origin/main");
  git("-C", rebased, "push", "origin", "HEAD:main");
  git("-C", fixture.repo, "fetch", "origin");
  const { rows } = runAudit(fixture);
  const row = (worktree) => rowFor(rows, worktree);
  expect([row(detached)[2], row(detached)[3], row(detached)[7]]).toEqual(["YES", "reflog:1", "hold-reflog"]);
  expect([row(rebased)[2], row(rebased)[3], row(rebased)[7]]).toEqual(["YES", "clean", "safe"]);
});

test("REMOTE follows external pushes and deletions even when the local tracking ref stays put", () => {
  const fixture = createFixture();
  const topic = addWorktree(fixture, "topic");
  git("-C", topic, "push", "origin", "topic");
  const second = join(fixture.root, "second");
  git("clone", "--branch", "topic", fixture.remote, second);
  commit(second, "from another clone");
  git("-C", second, "push", "origin", "topic");
  expect(rowFor(runAudit(fixture).rows, topic)[4]).toBe("behind1");
  git("-C", second, "push", "origin", "--delete", "topic");
  expect(rowFor(runAudit(fixture).rows, topic)[4]).toBe("no-remote");
});

test("the REMOTE column counts commits on each side of the pushed branch", () => {
  const fixture = createFixture();
  const behind = addWorktree(fixture, "behind");
  commit(behind, "pushed by someone else");
  git("-C", behind, "push", "origin", "behind");
  git("-C", behind, "reset", "--hard", "HEAD~1");
  const diverged = addWorktree(fixture, "diverged");
  commit(diverged, "theirs");
  git("-C", diverged, "push", "origin", "diverged");
  git("-C", diverged, "reset", "--hard", "HEAD~1");
  commit(diverged, "mine");
  const { rows } = runAudit(fixture);
  expect(rowFor(rows, behind)[4]).toBe("behind1");
  expect(rowFor(rows, diverged)[4]).toBe("ahead1,behind1");
});

// Windows caps a path near 260 bytes, so a mebibyte of status output would take thousands of files there.
test.skipIf(process.platform === "win32")("untracked files are counted when git status prints more than a mebibyte", () => {
  const fixture = createFixture();
  const big = addWorktree(fixture, "big");
  const deep = join(big, ...Array(3).fill("d".repeat(200)));
  mkdirSync(deep, { recursive: true });
  for (let index = 0; index < 1800; index += 1) writeFileSync(join(deep, `${index}.txt`), "");
  const status = spawnSync("git", ["-C", big, "status", "--porcelain", "--untracked-files=all"], { maxBuffer: Infinity });
  expect(status.stdout.length).toBeGreaterThan(1024 * 1024);
  const row = rowFor(runAudit(fixture).rows, big);
  expect([row[3], row[7]]).toEqual(["untracked:1800", "hold-untracked"]);
});

test("a diff.ignoreSubmodules=all config does not hide submodule work from the audit", () => {
  const fixture = createFixture();
  const lib = join(fixture.root, "lib");
  git("init", "--initial-branch=main", lib);
  commit(lib, "lib");
  // git refuses to clone a submodule from a local path without this.
  const submodule = (worktree, ...args) => git("-C", worktree, "-c", "protocol.file.allow=always", "submodule", ...args);
  submodule(fixture.repo, "add", lib, "sub");
  commit(fixture.repo, "add submodule");
  git("-C", fixture.repo, "push", "origin", "main");
  const checkout = (name) => {
    const worktree = addWorktree(fixture, name);
    submodule(worktree, "update", "--init");
    return worktree;
  };
  const ignored = checkout("sub-ignored");
  const moduleGitDir = git("-C", join(ignored, "sub"), "rev-parse", "--absolute-git-dir");
  writeFileSync(join(moduleGitDir, "info/exclude"), ".env\nnode_modules/\n");
  writeFileSync(join(ignored, "sub/.env"), "only copy\n");
  mkdirSync(join(ignored, "sub/node_modules"));
  writeFileSync(join(ignored, "sub/node_modules/generated"), "rebuildable\n");
  const edited = checkout("sub-edited");
  writeFileSync(join(edited, "sub/lib.txt"), "edited\n");
  const added = checkout("sub-added");
  writeFileSync(join(added, "sub/new.txt"), "never added\n");
  const committed = checkout("sub-committed");
  commit(join(committed, "sub"), "local only");
  git("-C", fixture.repo, "config", "diff.ignoreSubmodules", "all");

  const { rows } = runAudit(fixture);
  const held = rowFor(rows, ignored);
  expect([held[3], held[7]]).toEqual(["ignored:1", "hold-ignored"]);
  for (const worktree of [edited, added, committed]) {
    expect(git("-C", worktree, "status", "--porcelain")).toBe("");
    const row = rowFor(rows, worktree);
    expect([row[2], row[3], row[7]]).toEqual(["YES", "wip:1", "hold-wip"]);
  }
});

test("a Pi session in a second transcripts root marks the worktree it ran in as a recent chat", () => {
  const fixture = createFixture();
  const piChatted = addWorktree(fixture, "pi-chatted");
  const quiet = addWorktree(fixture, "quiet");
  const sessions = join(fixture.root, "pi-agent/sessions");
  // Pi names the session directory after the cwd with its leading "/" or "C:/" removed.
  const cwdSlug = piChatted.replace(/^[^/]*\//, "").replaceAll("/", "-");
  const session = join(sessions, `--${cwdSlug}--`, "2026-10-01T00-00-00-000Z_s.jsonl");
  mkdirSync(dirname(session), { recursive: true });
  writeFileSync(
    session,
    [
      { type: "session", version: 3, id: "s", timestamp: "2026-10-01T00:00:00.000Z", cwd: piChatted },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-10-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "go" }] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );
  const { rows, warnings } = runAudit(fixture, { transcripts: [fixture.transcripts, sessions] });
  expect(warnings).toEqual([]);
  expect(rowFor(rows, piChatted).slice(6, 8)).toEqual([ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"]);
  expect(rowFor(rows, quiet).slice(6, 8)).toEqual(["-", "safe"]);
});

for (const dir of ["sessions", "archived_sessions"]) {
  test(`a Codex session in ~/.codex/${dir} marks the worktree it ran in as a recent chat`, () => {
    const fixture = createFixture();
    const chatted = addWorktree(fixture, "codex-chatted");
    const session = join(fixture.root, ".codex", dir, "2026/10/05/rollout.jsonl");
    mkdirSync(dirname(session), { recursive: true });
    writeFileSync(session, `${JSON.stringify({ type: "session_meta", payload: { cwd: chatted } })}\n`);
    const transcripts = defaultTranscriptRoots({ ...noEnv, home: fixture.root });
    expect(transcripts).toEqual([join(fixture.root, ".codex", dir)]);
    const { rows, warnings } = runAudit(fixture, { transcripts });
    expect(warnings).toEqual([]);
    expect(rowFor(rows, chatted).slice(6, 8)).toEqual([ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"]);
  });
}

test.skipIf(noChmod)("an inaccessible default transcript root keeps a recently used worktree out of safe", () => {
  const fixture = createFixture();
  const chatted = addWorktree(fixture, "codex-inaccessible");
  mkdirSync(join(fixture.root, ".claude", "projects"), { recursive: true });
  const codex = join(fixture.root, ".codex");
  const session = join(codex, "sessions", "recent.jsonl");
  mkdirSync(dirname(session), { recursive: true });
  writeFileSync(session, `${JSON.stringify({ type: "session_meta", payload: { cwd: chatted } })}\n`);
  chmodSync(codex, 0o000);
  locked.push(codex);

  const transcripts = defaultTranscriptRoots({ ...noEnv, home: fixture.root });
  const { rows, warnings } = runAudit(fixture, { transcripts });
  expect(rowFor(rows, chatted).slice(6, 8)).toEqual(["-", "review"]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(/transcript scan failed.*EACCES/);
});

describe("lastChats matches a path as JSONL spells it, never a sibling's prefix", () => {
  const scan = (path, cwd, spellings = [path]) => {
    const root = realpathSync(scratch("worktree-audit-chats-"));
    mkdirSync(join(root, "2026/10/05"), { recursive: true });
    writeFileSync(join(root, "2026/10/05/rollout.jsonl"), `${JSON.stringify({ cwd })}\n`);
    return lastChats([root], new Map([[path, spellings]])).has(path);
  };

  test.each([
    ["a POSIX path", "/repo/worktree", "/repo/worktree"],
    ["a path with a quote", '/repo/with"quote', '/repo/with"quote'],
    ["a path with a tab", "/repo/with\ttab", "/repo/with\ttab"],
    ["Windows backslashes", String.raw`C:\repo\worktree`, String.raw`C:\repo\worktree`],
    ["Git's forward-slash spelling of a Windows path", "C:/repo/worktree", String.raw`C:\repo\worktree`],
    ["a file under a Windows worktree", "C:/repo/worktree", String.raw`C:\repo\worktree\src\index.ts`],
    ["a UNC checkout", "//server/share/worktree", String.raw`\\server\share\worktree`],
    ["a double-quoted path inside a command", "/repo/worktree", 'cd "/repo/worktree" && ls'],
    ["a single-quoted path inside a command", "/repo/worktree", "cd '/repo/worktree' && ls"],
    ["a path followed by a space", "/repo/worktree", "cd /repo/worktree && ls"],
    ["a path followed by a tab", "/repo/worktree", "ls\t/repo/worktree\tsrc"],
    ["a path followed by a newline", "/repo/worktree", "cd /repo/worktree\nls"],
    ["a quoted Windows path inside a command", "C:/repo/worktree", String.raw`cd "C:\repo\worktree" && dir`],
    ["a path in backticks", "/repo/worktree", "the worktree `/repo/worktree` is done"],
    ["a path followed by a colon", "/repo/worktree", "/repo/worktree:12"],
    ["a path followed by a semicolon", "/repo/worktree", "cd /repo/worktree;ls"],
    ["a path closing a Markdown link", "/repo/worktree", "[wt](/repo/worktree)"],
    ["a path followed by a comma", "/repo/worktree", "removed /repo/worktree, done"],
    ["a path followed by a pipe", "/repo/worktree", "ls /repo/worktree|wc"],
    ["a path followed by an ampersand", "/repo/worktree", "cd /repo/worktree&&ls"],
    ["a path followed by a process substitution", "/repo/worktree", "diff /repo/worktree<(git status)"],
    ["a path followed by a redirect", "/repo/worktree", "ls /repo/worktree>out"],
    ["a Windows path followed by a semicolon", "C:/repo/worktree", String.raw`cd C:\repo\worktree;dir`],
    ["a path ending a sentence", "/repo/worktree", "Two commits in /repo/worktree. Files: x"],
    ["a path ending a line with a period", "/repo/worktree", "removed /repo/worktree.\nnext"],
    ["a path ending the text with a period", "/repo/worktree", "see /repo/worktree."],
    ["a path closing a bracket", "/repo/worktree", "[cmd /repo/worktree]"],
    ["a path closing a shell default", "/repo/worktree", "${WT:-/repo/worktree}"],
    ["a path ending a question", "/repo/worktree", "still using /repo/worktree?"],
    ["a path ending an exclamation", "/repo/worktree", "done with /repo/worktree!"],
    ["a path before a URL query", "/repo/worktree", "open vscode://file/repo/worktree?windowId=1"],
  ])("finds %s", (_, path, cwd) => {
    expect(scan(path, cwd)).toBe(true);
  });

  test("finds a second spelling of the path", () => {
    expect(scan("/repo/worktree", "cd /mnt/worktree && ls", ["/repo/worktree", "/mnt/worktree"])).toBe(true);
  });

  test.each([
    ["/repo/worktree", "/repo/worktree-long/file.ts"],
    ["C:/repo/worktree", String.raw`C:\repo\worktree-long\src\file.ts`],
    ["/repo/worktree", 'cd "/repo/worktree-long" && ls'],
    ["/repo/worktree", "cd /repo/worktree-long && ls"],
    ["/repo/worktree", "cd /repo/worktree.bak"],
    ["/repo/worktree", "/repo/worktree.bak/x"],
    ["/repo/worktree", "/repo/worktree_2 ls"],
    ["C:/repo/worktree", "C:/repo/worktree.bak/x"],
    ["/repo/worktree", "ls /repo/worktree*"],
    ["/repo/worktree", "/repo/worktree$suffix"],
    ["/repo/worktree", "cp /repo/worktree{a,b} ."],
  ])("does not match %s in %s", (path, cwd) => {
    expect(scan(path, cwd)).toBe(false);
  });

  test("finds a Windows worktree in Antigravity's double-JSON-escaped tool_calls[].args without matching sibling prefixes", () => {
    const brain = realpathSync(scratch("worktree-audit-agy-brain-"));
    const log = join(brain, "11111111-2222-3333-4444-555555555555", ".system_generated", "logs", "transcript.jsonl");
    mkdirSync(dirname(log), { recursive: true });
    // Antigravity stores each tool_calls[].args value as a JSON-encoded string inside JSON.
    const entry = {
      role: "assistant",
      tool_calls: [
        { name: "read_file", args: { Path: JSON.stringify(String.raw`C:\work\active-wt\src\app.ts`) } },
      ],
    };
    const serialized = `${JSON.stringify(entry)}\n`;
    expect(serialized).toContain('"Path":"\\"C:\\\\\\\\work\\\\\\\\active-wt\\\\\\\\src\\\\\\\\app.ts\\""');
    writeFileSync(log, serialized);

    const active = lastChats([brain], new Map([
      ["C:/work/active-wt", ["C:/work/active-wt"]],
      [String.raw`C:\work\active-wt`, [String.raw`C:\work\active-wt`]],
      ["C:/work/active-wt-other", ["C:/work/active-wt-other"]],
    ]));
    expect(active.has("C:/work/active-wt")).toBe(true);
    expect(active.has(String.raw`C:\work\active-wt`)).toBe(true);
    expect(active.has("C:/work/active-wt-other")).toBe(false);

    const siblingBrain = realpathSync(scratch("worktree-audit-agy-sibling-"));
    const siblingLog = join(siblingBrain, "66666666-7777-8888-9999-aaaaaaaaaaaa", ".system_generated", "logs", "transcript.jsonl");
    mkdirSync(dirname(siblingLog), { recursive: true });
    const siblingEntry = {
      role: "assistant",
      tool_calls: [
        { name: "read_file", args: { Path: JSON.stringify(String.raw`C:\work\active-wt-other\src\app.ts`) } },
        { name: "read_file", args: { Path: JSON.stringify(String.raw`C:\work\active-wt.bak\src\app.ts`) } },
      ],
    };
    writeFileSync(siblingLog, `${JSON.stringify(siblingEntry)}\n`);

    const sibling = lastChats([siblingBrain], new Map([
      ["C:/work/active-wt", ["C:/work/active-wt"]],
      [String.raw`C:\work\active-wt`, [String.raw`C:\work\active-wt`]],
      ["C:/work/active-wt-other", ["C:/work/active-wt-other"]],
    ]));
    expect(sibling.has("C:/work/active-wt")).toBe(false);
    expect(sibling.has(String.raw`C:\work\active-wt`)).toBe(false);
    expect(sibling.has("C:/work/active-wt-other")).toBe(true);
  });

  test("prefers complete transcript_full.jsonl over truncated transcript.jsonl when both exist, and falls back to transcript.jsonl", () => {
    const brain = realpathSync(scratch("worktree-audit-agy-full-"));
    const pairedDir = join(brain, "conv-paired", ".system_generated", "logs");
    mkdirSync(pairedDir, { recursive: true });
    writeFileSync(join(pairedDir, "transcript.jsonl"), `${JSON.stringify({ cwd: "/work/only-in-compact" })}\n`);
    writeFileSync(join(pairedDir, "transcript_full.jsonl"), `${JSON.stringify({ cwd: "/work/preserved-in-full" })}\n`);

    const compactOnlyDir = join(brain, "conv-compact-only", ".system_generated", "logs");
    mkdirSync(compactOnlyDir, { recursive: true });
    writeFileSync(join(compactOnlyDir, "transcript.jsonl"), `${JSON.stringify({ cwd: "/work/standalone-compact" })}\n`);

    const chats = lastChats([brain], new Map([
      ["/work/only-in-compact", ["/work/only-in-compact"]],
      ["/work/preserved-in-full", ["/work/preserved-in-full"]],
      ["/work/standalone-compact", ["/work/standalone-compact"]],
    ]));
    expect(chats.has("/work/only-in-compact")).toBe(false);
    expect(chats.has("/work/preserved-in-full")).toBe(true);
    expect(chats.has("/work/standalone-compact")).toBe(true);
  });

  test("scans newer transcript.jsonl when sibling transcript_full.jsonl is stale", () => {
    const brain = realpathSync(scratch("worktree-audit-agy-stale-full-"));
    const dir = join(brain, "conv-stale", ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    const full = join(dir, "transcript_full.jsonl");
    const compact = join(dir, "transcript.jsonl");
    writeFileSync(full, `${JSON.stringify({ cwd: "/work/old-wt" })}\n`);
    writeFileSync(compact, `${JSON.stringify({ cwd: "/work/new-wt" })}\n`);
    utimesSync(full, 100, 100);
    utimesSync(compact, 200, 200);

    const chats = lastChats([brain], new Map([
      ["/work/old-wt", ["/work/old-wt"]],
      ["/work/new-wt", ["/work/new-wt"]],
    ]));
    expect([...chats.entries()].sort()).toEqual([
      ["/work/new-wt", 200],
      ["/work/old-wt", 100],
    ]);
  });

  test("scans both transcript.jsonl and transcript_full.jsonl outside .system_generated/logs", () => {
    const root = realpathSync(scratch("worktree-audit-non-agy-"));
    const dir = join(root, "plain-logs");
    mkdirSync(dir, { recursive: true });
    const full = join(dir, "transcript_full.jsonl");
    const compact = join(dir, "transcript.jsonl");
    writeFileSync(full, `${JSON.stringify({ cwd: "/work/main-wt" })}\n`);
    writeFileSync(compact, `${JSON.stringify({ cwd: "/work/other-wt" })}\n`);
    utimesSync(full, 300, 300);
    utimesSync(compact, 200, 200);

    const chats = lastChats([root], new Map([
      ["/work/main-wt", ["/work/main-wt"]],
      ["/work/other-wt", ["/work/other-wt"]],
    ]));
    expect([...chats.entries()].sort()).toEqual([
      ["/work/main-wt", 300],
      ["/work/other-wt", 200],
    ]);
  });

  test.skipIf(noNode)("scans transcript.jsonl when sibling transcript_full.jsonl vanishes after listing (skipped without node)", () => {
    const brain = realpathSync(scratch("worktree-audit-agy-toctou-"));
    const dir = join(brain, "conv-toctou", ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    const full = join(dir, "transcript_full.jsonl");
    const compact = join(dir, "transcript.jsonl");
    writeFileSync(full, `${JSON.stringify({ cwd: "/work/only-in-full" })}\n`);
    writeFileSync(compact, `${JSON.stringify({ cwd: "/work/kept-in-compact" })}\n`);
    utimesSync(full, 300, 300);
    utimesSync(compact, 200, 200);

    const body = `const { lastChats } = await import(${JSON.stringify(scriptUrl)});
      console.log(JSON.stringify([...lastChats([${JSON.stringify(brain)}], new Map([
        ["/work/only-in-full", ["/work/only-in-full"]],
        ["/work/kept-in-compact", ["/work/kept-in-compact"]],
      ]))]));`;
    const run = removeDuring("statSync", full, [full], body);
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual([["/work/kept-in-compact", 200]]);
  });
});

describe("pathSpellings", () => {
  test("a worktree whose directory is gone keeps git's spelling", () => {
    const root = realpathSync(scratch("worktree-audit-gone-"));
    expect(pathSpellings(join(root, "missing/worktree"))).toEqual([join(root, "missing/worktree")]);
  });

  describe.skipIf(noSymlinks)("a worktree under a symlinked ancestor", () => {
    const layout = () => {
      const root = realpathSync(scratch("worktree-audit-links-"));
      mkdirSync(join(root, "real/worktree"), { recursive: true });
      symlinkSync(join(root, "real"), join(root, "link"));
      return root;
    };

    test("git's resolved spelling gains the spelling through the symlink", () => {
      const root = layout();
      expect(pathSpellings(join(root, "real/worktree"))).toContain(join(root, "link/worktree"));
    });

    test("the symlink spelling gains the resolved spelling", () => {
      const root = layout();
      expect(pathSpellings(join(root, "link/worktree"))).toContain(join(root, "real/worktree"));
    });

    test("a dangling or looping link in an ancestor is not a spelling and not a failure", () => {
      const root = layout();
      const before = pathSpellings(join(root, "real/worktree"));
      symlinkSync(join(root, "missing"), join(root, "dangling"));
      symlinkSync(join(root, "loop"), join(root, "loop"));
      expect(pathSpellings(join(root, "real/worktree"))).toEqual(before);
    });

    test.skipIf(noChmod)("a link whose route this user cannot search is a failure, because it may land on the worktree", () => {
      const root = layout();
      mkdirSync(join(root, "sealed"));
      symlinkSync(`${root}/sealed/../real`, join(root, "alias"));
      chmodSync(join(root, "sealed"), 0o000);
      locked.push(join(root, "sealed"));
      expect(() => pathSpellings(join(root, "real/worktree"))).toThrow(/EACCES.*alias/);
    });

    // bun opens a link's target to name it, which macOS refuses here as it does for its autofs /home.
    test.skipIf(noChmod)("a link to a directory this user cannot list is not a failure", () => {
      const root = layout();
      const before = pathSpellings(join(root, "real/worktree"));
      mkdirSync(join(root, "elsewhere"));
      symlinkSync(join(root, "elsewhere"), join(root, "other"));
      chmodSync(join(root, "elsewhere"), 0o311);
      locked.push(join(root, "elsewhere"));
      expect(pathSpellings(join(root, "real/worktree"))).toEqual(before);
    });

    // Stands in for a filesystem: each listed path reports the given device and inode.
    const reporting = (ids) => (path, options) => {
      if (!ids[path]) return statSync(path, options);
      const [dev, ino] = ids[path];
      return options?.bigint ? { dev, ino } : { dev: Number(dev), ino: Number(ino) };
    };
    const spell = (path, stat) => pathSpellings(path, (dir) => symlinkTargets(dir, stat), stat);

    test("a link that shares its identity with two directories on the path is a spelling of both", () => {
      const root = layout();
      const worktree = join(root, "real/worktree");
      mkdirSync(join(root, "elsewhere"));
      symlinkSync(join(root, "elsewhere"), join(root, "other"));
      const shared = [1n, 7n];
      const spellings = spell(worktree, reporting({ [join(root, "real")]: shared, [worktree]: shared, [join(root, "other")]: shared }));
      expect(spellings).toContain(join(root, "other/worktree"));
      expect(spellings).toContain(join(root, "other"));
    });

    test("a symlink reached through another symlink composes with it", () => {
      const root = layout();
      mkdirSync(join(root, "real/deep/worktree"), { recursive: true });
      symlinkSync(join(root, "real/deep"), join(root, "real/inner"));
      expect(pathSpellings(join(root, "real/deep/worktree"))).toContain(join(root, "link/inner/worktree"));
    });

    test("a link back to its own ancestor spells the worktree once through it", () => {
      const root = layout();
      symlinkSync(root, join(root, "real/up"));
      expect(pathSpellings(join(root, "real/worktree"))).toContain(join(root, "real/up/real/worktree"));
    });

    test("the spellings do not match a sibling in the chat scan", () => {
      const root = layout();
      const worktree = join(root, "real/worktree");
      mkdirSync(join(root, "chats"));
      writeFileSync(join(root, "chats/a.jsonl"), `${JSON.stringify({ cwd: join(root, "link/worktree-long/file.ts") })}\n`);
      expect(lastChats([join(root, "chats")], new Map([[worktree, pathSpellings(worktree)]])).has(worktree)).toBe(false);
    });

    test("the audit holds a worktree whose only chat named it through the symlink", () => {
      const fixture = createFixture();
      const worktree = addWorktree(fixture, "real/worktree");
      symlinkSync(join(fixture.root, "real"), join(fixture.root, "link"));
      writeTranscript(fixture, "-proj/session.jsonl", join(fixture.root, "link/worktree"));
      const { rows, warnings } = runAudit(fixture);
      expect(warnings).toEqual([]);
      expect(rowFor(rows, worktree).slice(6, 8)).toEqual([ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"]);
    });

    test("the audit holds a worktree whose only chat named it through two composed symlinks", () => {
      const fixture = createFixture();
      const worktree = addWorktree(fixture, "real/deep/worktree");
      symlinkSync(join(fixture.root, "real"), join(fixture.root, "link"));
      symlinkSync(join(fixture.root, "real/deep"), join(fixture.root, "real/inner"));
      writeTranscript(fixture, "-proj/session.jsonl", join(fixture.root, "link/inner/worktree"));
      const { rows, warnings } = runAudit(fixture);
      expect(warnings).toEqual([]);
      expect(rowFor(rows, worktree).slice(6, 8)).toEqual([ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"]);
    });

    const heldUnderBunAndNode = (link) => {
      const fixture = createFixture();
      const worktree = addWorktree(fixture, "real/worktree");
      link(fixture.root);
      writeTranscript(fixture, "-proj/session.jsonl", join(fixture.root, "alias/worktree"));
      const held = [ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"];
      expect(rowFor(runAudit(fixture).rows, worktree).slice(6, 8)).toEqual(held);
      expect(rowUnderNode(fixture, worktree).slice(6, 8)).toEqual(held);
    };

    test.skipIf(noNode)("node holds a worktree whose only chat named it through a symlink, as bun does", () => {
      heldUnderBunAndNode((root) => symlinkSync(join(root, "real"), join(root, "alias")));
    });

    // node resolves `..` in a link's target before the links in it. Windows has no such route.
    test.skipIf(noNode || process.platform === "win32")("node holds a worktree whose only chat named it through a link that climbs out of another link", () => {
      heldUnderBunAndNode((root) => {
        symlinkSync(join(root, "real/worktree"), join(root, "hop"));
        symlinkSync(`${root}/hop/..`, join(root, "alias"));
      });
    });

    // node keeps a route through a firmlink as written.
    test.skipIf(noNode || process.platform !== "darwin")("node holds a worktree whose only chat named it through a link over macOS's data volume", () => {
      heldUnderBunAndNode((root) => symlinkSync(`/System/Volumes/Data${join(root, "real")}`, join(root, "alias")));
    });
  });
});

describe("default transcripts roots", () => {
  const home = "/home/u";
  const claude = "/home/u/.claude/projects";
  // These paths are POSIX literals, which path.join spells with backslashes on Windows.
  const roots = ({ exists, ...options }) =>
    defaultTranscriptRoots({ ...noEnv, ...options, home, stat: (path) => exists(gitPath(path)) ? {} : undefined }).map(gitPath);

  test("every runtime directory that exists, Pi's under PI_CODING_AGENT_DIR when set", () => {
    const present = new Set([claude, "/home/u/.codex/sessions", "/pi/sessions", "/pi/pstack", "/home/u/.pi/agent/sessions"]);
    const exists = (path) => present.has(path);
    expect(roots({ piAgentDir: "/pi", exists })).toEqual([
      claude,
      "/home/u/.codex/sessions",
      "/pi/sessions",
      "/pi/pstack",
    ]);
    expect(roots({ exists })).toEqual([claude, "/home/u/.codex/sessions", "/home/u/.pi/agent/sessions"]);
  });

  test("Codex's sessions and archived_sessions, under CODEX_HOME when set", () => {
    const present = new Set(["/home/u/.codex/sessions", "/home/u/.codex/archived_sessions", "/cx/sessions", "/cx/archived_sessions"]);
    const exists = (path) => present.has(path);
    expect(roots({ exists })).toEqual(["/home/u/.codex/sessions", "/home/u/.codex/archived_sessions"]);
    expect(roots({ codexHome: "/cx", exists })).toEqual(["/cx/sessions", "/cx/archived_sessions"]);
  });

  test("Claude Code's projects under CLAUDE_CONFIG_DIR when set", () => {
    const exists = (path) => path === claude || path === "/cc/projects";
    expect(roots({ claudeConfigDir: "/cc", exists })).toEqual(["/cc/projects"]);
  });

  test("Copilot's session-state, under COPILOT_HOME when set", () => {
    const present = new Set([claude, "/cp/session-state", "/home/u/.copilot/session-state"]);
    const exists = (path) => present.has(path);
    expect(roots({ copilotHome: "/cp", exists })).toEqual([claude, "/cp/session-state"]);
    expect(roots({ exists })).toEqual([claude, "/home/u/.copilot/session-state"]);
  });

  test("Antigravity's brain directories under ~/.gemini, or geminiDir when set", () => {
    const present = new Set([
      claude,
      "/home/u/.gemini/antigravity/brain",
      "/home/u/.gemini/antigravity-cli/brain",
      "/home/u/.gemini/antigravity-ide/brain",
      "/custom-gemini/antigravity/brain",
      "/custom-gemini/antigravity-cli/brain",
      "/custom-gemini/antigravity-ide/brain",
    ]);
    const exists = (path) => present.has(path);
    expect(roots({ exists })).toEqual([
      claude,
      "/home/u/.gemini/antigravity/brain",
      "/home/u/.gemini/antigravity-cli/brain",
      "/home/u/.gemini/antigravity-ide/brain",
    ]);
    expect(roots({ geminiDir: "/custom-gemini", exists })).toEqual([
      claude,
      "/custom-gemini/antigravity/brain",
      "/custom-gemini/antigravity-cli/brain",
      "/custom-gemini/antigravity-ide/brain",
    ]);
  });

  test("Claude Code's directory when no runtime directory exists, so the audit warns about it", () => {
    expect(roots({ exists: () => false })).toEqual([claude]);
  });

  test.each(["EACCES", "EPERM", "EIO", "ELOOP"])("a %s while discovering a root retains it for the audit", (code) => {
    const inaccessible = join(home, ".codex", "sessions");
    const found = defaultTranscriptRoots({ ...noEnv, home, stat: (path) => {
      if (path === inaccessible) throw Object.assign(new Error("cannot inspect root"), { code });
      return gitPath(path) === claude ? {} : undefined;
    } });
    expect(found.map(gitPath)).toEqual([claude, gitPath(inaccessible)]);
  });

  test.each(["ENOENT", "ENOTDIR"])("a %s while discovering a root omits it", (code) => {
    expect(defaultTranscriptRoots({ ...noEnv, home, stat: (path) => {
      if (gitPath(path) === claude) return {};
      throw Object.assign(new Error("root is absent"), { code });
    } }).map(gitPath)).toEqual([claude]);
  });

  test.each([
    ["PI_CODING_AGENT_DIR", "/pi"],
    ["the default agent directory", ""],
  ])("the Pi roots are where the extension keeps sessions and agent state under %s", (_, piAgentDir) => {
    const { agentDir } = defaultSettings(() => 0, piAgentDir);
    const roots = defaultTranscriptRoots({ ...noEnv, piAgentDir, home: homedir(), stat: () => ({}) });
    expect(roots).toEqual(expect.arrayContaining([join(agentDir, "sessions"), join(agentDir, PSTACK_STATE_DIR)]));
  });
});

test.skipIf(noNode)("a transcript removed after it was listed drops out of the chat scan (skipped without node)", () => {
  const dir = realpathSync(scratch("worktree-audit-test-"));
  const chat = (name, mtimeSeconds) => {
    const path = join(dir, name);
    writeFileSync(path, `${JSON.stringify({ cwd: "/x/wt" })}\n`);
    utimesSync(path, mtimeSeconds, mtimeSeconds);
    return path;
  };
  chat("kept.jsonl", 100);
  const removed = chat("removed.jsonl", 200);
  // Removed once candidates() has stat-ed it, so only lastChats' own read sees it gone.
  const body = `const { lastChats } = await import(${JSON.stringify(scriptUrl)});
    console.log(JSON.stringify([...lastChats([${JSON.stringify(dir)}], new Map([["/x/wt", ["/x/wt"]]]))]));`;
  const run = removeDuring("statSync", removed, [removed], body);
  expect(run.stderr).toBe("");
  expect(JSON.parse(run.stdout)).toEqual([["/x/wt", 100]]);
});

test.skipIf(noNode)("a session resumed during the scan keeps its active worktree out of safe", () => {
  const fixture = createFixture();
  const worktree = addWorktree(fixture, "resumed");
  const old = Math.floor(Date.now() / 1000) - 10 * 86400;
  writeTranscript(fixture, "resumed.jsonl", worktree, old);
  const session = join(fixture.transcripts, "resumed.jsonl");
  const body = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const stat = fs.statSync;
    let resumed = false;
    fs.statSync = (path, ...args) => {
      const result = stat(path, ...args);
      if (path === ${JSON.stringify(session)} && !resumed) {
        resumed = true;
        fs.appendFileSync(path, JSON.stringify({ cwd: ${JSON.stringify(worktree)}, message: "resume" }) + "\\n");
      }
      return result;
    };
    syncBuiltinESMExports();
    const { audit } = await import(${JSON.stringify(scriptUrl)});
    console.log(audit({ repo: ${JSON.stringify(fixture.repo)}, transcripts: [${JSON.stringify(fixture.transcripts)}], gh: () => "[]" }));
  `;
  const run = spawnSync("node", ["--input-type=module", "-e", body], { encoding: "utf8" });
  expect(run.status).toBe(0);
  expect(run.stderr).toBe("");
  const row = run.stdout.trim().split("\n")[1].split("\t");
  expect(row.slice(6, 8)).toEqual([ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"]);
});

describe("a discovery failure keeps an ancestor out of safe", () => {
  const failures = [
    ["the trunk fetch", (fixture) => {
      git("-C", fixture.repo, "remote", "set-url", "origin", join(fixture.root, "missing.git"));
      return {};
    }, /could not fetch origin\/main/],
    ["gh", () => ({ gh: () => { throw new Error("gh: not logged in"); } }), /gh pr list failed.*not logged in/],
    ["gh output that is not JSON", () => ({ gh: () => "rate limited" }), /gh pr list failed/],
    ["gh output that is not a list", () => ({ gh: () => "{}" }), /gh pr list failed/],
    ["a missing transcripts directory", (fixture) => ({ transcripts: [fixture.transcripts, join(fixture.root, "absent")] }), /^warn: \S+[\\/]absent not found; LAST_CHAT column will be empty$/],
  ];
  const chmodFailures = [
    ["an unreadable transcripts directory", (fixture) => {
      const project = join(fixture.transcripts, "-proj");
      mkdirSync(project);
      chmodSync(project, 0o000);
      locked.push(project);
      return {};
    }, /transcript scan failed/],
    ["a transcripts directory with an inaccessible parent", (fixture) => {
      const project = join(fixture.transcripts, "-proj");
      mkdirSync(project);
      chmodSync(fixture.transcripts, 0o000);
      locked.push(fixture.transcripts);
      return { transcripts: [project] };
    }, /transcript scan failed.*EACCES/],
    // Execute-only: git still reaches the worktree, but its symlinks cannot be listed.
    ["a worktree ancestor that cannot be listed", (fixture) => {
      chmodSync(fixture.root, 0o111);
      locked.push(fixture.root);
      return {};
    }, /^warn: could not resolve the spellings of \S+\/ancestor; LAST_CHAT column will be empty: EACCES/],
    ["a link to the worktree whose route can no longer be searched", (fixture) => {
      mkdirSync(join(fixture.root, "sealed"));
      symlinkSync(`${fixture.root}/sealed/../ancestor`, join(fixture.root, "alias"));
      chmodSync(join(fixture.root, "sealed"), 0o000);
      locked.push(join(fixture.root, "sealed"));
      return {};
    }, /^warn: could not resolve the spellings of \S+\/ancestor; LAST_CHAT column will be empty: EACCES.*alias/],
  ];

  const keepsAncestorOutOfSafe = (_, inject, warning) => {
    const fixture = createFixture();
    const ancestor = addWorktree(fixture, "ancestor");
    const { rows, warnings } = runAudit(fixture, inject(fixture));
    const row = rowFor(rows, ancestor);
    expect(row[2]).toBe("YES");
    expect(row[7]).toBe("review");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(warning);
  };
  test.each(failures)("%s", keepsAncestorOutOfSafe);
  test.skipIf(noChmod).each(chmodFailures)("%s", keepsAncestorOutOfSafe);

  test("every missing transcripts directory is named", () => {
    const fixture = createFixture();
    const absent = ["absent-a", "absent-b"].map((name) => join(fixture.root, name));
    const { warnings } = runAudit(fixture, { transcripts: [absent[0], fixture.transcripts, absent[1]] });
    expect(warnings).toEqual(absent.map((root) => `warn: ${root} not found; LAST_CHAT column will be empty`));
  });
});

describe("the trunk comes from the remote", () => {
  const assertAncestorSafe = (fixture) => {
    const ancestor = addWorktree(fixture, "ancestor");
    const { rows, warnings } = runAudit(fixture);
    expect(warnings).toEqual([]);
    const row = rowFor(rows, ancestor);
    expect([row[2], row[7]]).toEqual(["YES", "safe"]);
  };

  for (const cachedHead of [true, false]) {
    test(`a non-main trunk with cached HEAD ${cachedHead}`, () => {
      const fixture = createFixture({ trunk: "release" });
      if (!cachedHead) git("-C", fixture.repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      assertAncestorSafe(fixture);
    });
  }

  test("a trunk the single-branch clone does not track", () => {
    const fixture = createFixture({ trunk: "release", cloneArgs: ["--single-branch", "--branch", "other"] });
    expect(git("-C", fixture.repo, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/release")).toBe("");
    assertAncestorSafe(fixture);
  });

  test("main when the remote advertises an unknown HEAD", () => {
    const fixture = createFixture();
    git("--git-dir", fixture.remote, "symbolic-ref", "HEAD", "refs/heads/missing");
    git("-C", fixture.repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    assertAncestorSafe(fixture);
  });
});

// git resolves the shorthand origin/<name> to a tag or local branch of that name before the remote-tracking ref.
describe("a local ref named origin/<name> does not stand in for the remote", () => {
  const tagger = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid"];
  for (const [label, ...create] of [["a tag", "tag"], ["an annotated tag", ...tagger, "tag", "-a", "-m", "not the trunk"], ["a branch", "branch"]]) {
    test(`${label} named origin/<trunk> at unmerged work leaves it in review`, () => {
      const fixture = createFixture({ trunk: "release" });
      const topic = addWorktree(fixture, "topic");
      commit(topic, "unmerged work");
      git("-C", fixture.repo, ...create, "origin/release", "topic");
      const { rows, warnings } = runAudit(fixture);
      expect(warnings).toEqual([]);
      const row = rowFor(rows, topic);
      expect([row[2], row[7]]).toEqual(["no", "review"]);
    });
  }

  test("a stale tag named origin/<trunk> does not hide work that landed", () => {
    const fixture = createFixture();
    git("-C", fixture.repo, "tag", "origin/main");
    const landed = addWorktree(fixture, "landed");
    commit(landed, "landed on trunk");
    git("-C", landed, "push", "origin", "HEAD:main");
    const row = rowFor(runAudit(fixture).rows, landed);
    expect([row[2], row[7]]).toEqual(["YES", "safe"]);
  });

  test("a tag named origin/<branch> does not change the REMOTE ahead count", () => {
    const fixture = createFixture();
    const topic = addWorktree(fixture, "topic");
    commit(topic, "pushed");
    git("-C", topic, "push", "origin", "topic");
    commit(topic, "local only");
    git("-C", fixture.repo, "tag", "origin/topic", "topic");
    expect(rowFor(runAudit(fixture).rows, topic)[4]).toBe("ahead1");
  });
});

// gh lists a branch's PRs newest first, and a branch can have several, one per base.
describe("a branch with several PR records", () => {
  for (const state of ["CLOSED", "MERGED"]) {
    test(`an older open PR holds the worktree when a newer ${state} one is listed first`, () => {
      const fixture = createFixture();
      const topic = addWorktree(fixture, "topic");
      const headRefOid = head(topic);
      const { rows } = runAudit(fixture, {
        prs: [
          { number: 12, state, headRefName: "topic", headRefOid },
          { number: 11, state: "OPEN", headRefName: "topic", headRefOid },
        ],
      });
      expect(rowFor(rows, topic).slice(5, 8)).toEqual(["#11/OPEN", "-", "hold-open-pr"]);
    });
  }

  test("without an open PR, the first record listed stands", () => {
    const fixture = createFixture();
    const topic = addWorktree(fixture, "topic");
    commit(topic, "not on trunk");
    const headRefOid = head(topic);
    const { rows } = runAudit(fixture, {
      prs: [
        { number: 12, state: "CLOSED", headRefName: "topic", headRefOid },
        { number: 11, state: "MERGED", headRefName: "topic", headRefOid },
      ],
    });
    expect(rowFor(rows, topic).slice(5, 8)).toEqual(["#12/CLOSED", "-", "review"]);
  });
});

test("the CLI exits 1 outside a git repo", () => {
  const outside = realpathSync(scratch("worktree-audit-outside-"));
  const result = spawnSync("node", [script, outside, outside], { encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("not in a git repo; pass a repo path\n");
});

test.each([
  ["568K\t/x/wt\n", "568K"],
  ["  0B\t/x/wt\n", "0B"],
  [" 48M\t/x/wt\n", "48M"],
])("reads the size from du output %j", (output, expected) => {
  expect(duSize(output)).toBe(expected);
});

describe("compressed Codex rollouts", () => {
  const jsonl = (cwd) => `${JSON.stringify({ type: "session_meta", payload: { cwd } })}\n`;
  const packed = (cwd) => zlib.zstdCompressSync(Buffer.from(jsonl(cwd)));
  const scan = (fixture, path) => lastChats([fixture.transcripts], new Map([[path, [path]]]));
  const writePacked = (fixture, name, bytes) => {
    const file = join(fixture.transcripts, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
  };
  // Bun 1.4.4 accepts truncated Zstd input, so under `bun test` the audit
  // decodes through the zstd CLI, and without that CLI nothing decodes here.
  const canDecode = (() => {
    const dir = mkdtempSync(join(tmpdir(), "zstd-probe-"));
    try {
      writeFileSync(join(dir, "probe.jsonl.zst"), packed("/probe"));
      return lastChats([dir], new Map([["/probe", ["/probe"]]])).has("/probe");
    } catch {
      return false;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();

  test("compressed enumeration is opt-in and respects depth", () => {
    const fixture = createFixture();
    const plain = writePacked(fixture, "plain.jsonl", jsonl("/x"));
    const compressed = writePacked(fixture, "2026/11/07/rollout.jsonl.zst", packed("/x"));
    writePacked(fixture, "other.gz", "");
    expect(candidates(fixture.transcripts).map(({ path }) => path)).toEqual([plain]);
    expect(candidates(fixture.transcripts, 2, { includeCompressed: true }).map(({ path }) => path)).toEqual([plain]);
    expect(candidates(fixture.transcripts, Infinity, { includeCompressed: true }).map(({ path }) => path).sort()).toEqual([plain, compressed].sort());
  });

  test.skipIf(!canDecode)("a compressed rollout retains Unicode paths and its timestamp", () => {
    const fixture = createFixture();
    const path = "/workspace/with spaces/项目";
    const file = writePacked(fixture, "rollout.jsonl.zst", packed(path));
    utimesSync(file, 1700000000, 1700000000);
    expect(scan(fixture, path).get(path)).toBe(1700000000);
  });

  test.skipIf(!canDecode).each([true, false])("the newest plain or compressed transcript wins (compressed newer: %s)", (compressedNewer) => {
    const fixture = createFixture();
    const path = "/workspace/project";
    const plain = writePacked(fixture, "plain.jsonl", jsonl(path));
    const compressed = writePacked(fixture, "rollout.jsonl.zst", packed(path));
    utimesSync(plain, 100, compressedNewer ? 100 : 200);
    utimesSync(compressed, 100, compressedNewer ? 200 : 100);
    expect(scan(fixture, path).get(path)).toBe(200);
  });

  test.skipIf(!canDecode)("every concatenated frame is scanned, without matching sibling prefixes", () => {
    const fixture = createFixture();
    writePacked(fixture, "rollout.jsonl.zst", Buffer.concat([packed("/workspace/project-other"), packed("/workspace/second")]));
    const chats = lastChats([fixture.transcripts], new Map([
      ["/workspace/project", ["/workspace/project"]], ["/workspace/second", ["/workspace/second"]],
    ]));
    expect(chats.has("/workspace/project")).toBe(false);
    expect(chats.has("/workspace/second")).toBe(true);
  });

  test.each(["corrupt", "truncated first", "truncated later"])("%s input is not an empty or partially successful history", (kind) => {
    const fixture = createFixture();
    const frame = packed("/workspace/project");
    const bytes = kind === "corrupt" ? Buffer.from("not zstd")
      : kind === "truncated first" ? frame.subarray(0, -2)
      : Buffer.concat([packed("/unrelated"), frame.subarray(0, -2)]);
    writePacked(fixture, "bad.jsonl.zst", bytes);
    expect(() => scan(fixture, "/workspace/project")).toThrow(/cannot decode.*bad\.jsonl\.zst/);
  });

  test.skipIf(!canDecode)("the full audit holds compressed activity and leaves an unrelated worktree safe", () => {
    const fixture = createFixture();
    const chatted = addWorktree(fixture, "chatted");
    const quiet = addWorktree(fixture, "quiet");
    writePacked(fixture, "rollout.jsonl.zst", packed(chatted.replaceAll("/", sep)));
    const { rows, warnings } = runAudit(fixture);
    expect(warnings).toEqual([]);
    expect(rowFor(rows, chatted).slice(6, 8)).toEqual([ymd(Math.floor(Date.now() / 1000)), "verify-recent-chat"]);
    expect(rowFor(rows, quiet).slice(6, 8)).toEqual(["-", "safe"]);
  });

  test("a failed decode makes the whole scan unknown, including previously readable logs", () => {
    const fixture = createFixture();
    const first = addWorktree(fixture, "first");
    const second = addWorktree(fixture, "second");
    writeTranscript(fixture, "plain.jsonl", first);
    writePacked(fixture, "bad.jsonl.zst", "not zstd");
    const { rows, warnings } = runAudit(fixture);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/transcript scan failed.*cannot decode/);
    for (const path of [first, second]) expect(rowFor(rows, path).slice(6, 8)).toEqual(["-", "review"]);
  });

  // Patch built-ins in a separate Node process, as removeDuring does. No global
  // mutation can leak into another test or into Bun's module cache.
  const inNode = (fixture, setup, body, emptyPath = false) => {
    const code = `
      import assert from "node:assert/strict";
      import zlib from "node:zlib";
      import cp from "node:child_process";
      import { syncBuiltinESMExports } from "node:module";
      ${setup}
      syncBuiltinESMExports();
      const { lastChats } = await import(${JSON.stringify(scriptUrl)});
      const scan = () => lastChats([${JSON.stringify(fixture.transcripts)}], new Map([["/workspace/project", ["/workspace/project"]]]));
      ${body}
    `;
    // Resolve node before clearing PATH; no shell or executable fixtures are needed.
    const node = execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
    const env = emptyPath ? { PATH: fixture.transcripts, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } : undefined;
    const run = spawnSync(node, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
  };

  test.skipIf(noNode)("the real native decoder works without a CLI when its whole-stream behavior is supported", () => {
    const fixture = createFixture();
    writePacked(fixture, "rollout.jsonl.zst", Buffer.concat([packed("/unrelated"), packed("/workspace/project")]));
    inNode(fixture, "", `
      const first = zlib.zstdCompressSync(Buffer.from("first"));
      const second = zlib.zstdCompressSync(Buffer.from("second"));
      let complete = zlib.zstdDecompressSync(Buffer.concat([first, second])).toString() === "firstsecond";
      for (const bytes of [first.subarray(0, -1), Buffer.concat([first, second]).subarray(0, -1)]) {
        try { zlib.zstdDecompressSync(bytes); complete = false; } catch {}
      }
      if (complete) assert.equal(scan().has("/workspace/project"), true);
      else assert.throws(scan, /cannot decode.*install zstd/);
    `, true);
  });

  test.skipIf(noNode)("a complete native decoder needs no CLI, and a native data error is not retried through the CLI", () => {
    const fixture = createFixture();
    const bytes = packed("/workspace/project");
    writePacked(fixture, "rollout.jsonl.zst", bytes);
    inNode(fixture, `
      const payload = Buffer.from(${JSON.stringify(bytes.toString("base64"))}, "base64");
      const frame = Buffer.from("28b52ffd200109000061", "hex");
      let fail = false, calls = 0;
      zlib.zstdDecompressSync = (input) => {
        if (input.equals(Buffer.concat([frame, frame]))) return Buffer.from("aa");
        if (input.equals(frame.subarray(0, -1)) || input.equals(Buffer.concat([frame, frame]).subarray(0, -1))) throw new Error("truncated");
        assert.deepEqual(input, payload);
        calls++;
        if (fail) throw new Error("native data error");
        return Buffer.from(${JSON.stringify(jsonl("/workspace/project"))});
      };
      cp.execFileSync = () => { throw new Error("must not start a decoder process"); };
    `, `
      assert.equal(scan().has("/workspace/project"), true);
      assert.equal(scan().has("/workspace/project"), true);
      assert.equal(calls, 2);
      fail = true;
      assert.throws(scan, /native data error/);
    `, true);
  });

  test.skipIf(noNode).each(["absent", "first frame only", "accepts truncation"])("a native API that is %s uses the CLI fallback", (kind) => {
    const fixture = createFixture();
    const bytes = packed("/workspace/project");
    writePacked(fixture, "rollout.jsonl.zst", bytes);
    const native = kind === "absent" ? "undefined" : kind === "first frame only" ? '() => Buffer.from("a")' : '() => Buffer.from("aa")';
    inNode(fixture, `
      zlib.zstdDecompressSync = ${native};
      let calls = 0;
      cp.execFileSync = (command, args, options) => {
        calls++;
        assert.equal(command, "zstd");
        assert.deepEqual(args, ["-d", "-c"]);
        assert.deepEqual(options.input, Buffer.from(${JSON.stringify(bytes.toString("base64"))}, "base64"));
        return Buffer.from(${JSON.stringify(jsonl("/workspace/project"))});
      };
    `, 'assert.equal(scan().has("/workspace/project"), true); assert.equal(calls, 1);', true);
  });

  test.skipIf(noNode)("no native API and no CLI fails clearly instead of swallowing ENOENT", () => {
    const fixture = createFixture();
    writePacked(fixture, "rollout.jsonl.zst", packed("/workspace/project"));
    inNode(fixture, 'zlib.zstdDecompressSync = undefined;', 'assert.throws(scan, /cannot decode.*install zstd/);', true);
  });

  test.skipIf(noNode)("plain JSONL needs neither a native decoder nor a CLI", () => {
    const fixture = createFixture();
    writePacked(fixture, "plain.jsonl", jsonl("/workspace/project"));
    inNode(fixture, 'zlib.zstdDecompressSync = undefined;', 'assert.equal(scan().has("/workspace/project"), true);', true);
  });
});
