// A census of the states a git worktree can be in when someone asks whether
// it is safe to delete. Each case builds the state in a throwaway worktree,
// checks with git itself that the state is what its name says, and then checks
// the audit's DIRTY cell (what the probe counted) and its bucket (the final
// classification). A state that can hold unsaved work must not reach `safe`.
// A state that holds none must reach it, so the audit does not cry wolf.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { audit } from "../plugins/pstack/skills/poteto-mode/scripts/worktree-audit.mjs";

// Building a worktree per state takes about ten seconds, and bun gives a hook
// five by default.
setDefaultTimeout(60_000);

const IDENTITY = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid"];
// A submodule here is another repository on this disk, which git refuses to
// clone from unless the file transport is allowed.
const LOCAL = ["-c", "protocol.file.allow=always"];
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...IDENTITY, ...LOCAL, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
const STATUS = ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"];
const status = (path) => git(path, ...STATUS);
const write = (path, name, text) => {
  mkdirSync(join(path, name, ".."), { recursive: true });
  writeFileSync(join(path, name), text);
};
const read = (path, name) => readFileSync(join(path, name), "utf8");
function commit(path, name, text, message = `add ${name}`) {
  write(path, name, text);
  git(path, "add", name);
  git(path, "commit", "-m", message);
}

let fixture;
let rows;
const paths = {};

// One repository with a bare remote, a clone, and a worktree for each state.
// The base commit holds two directories, so a sparse checkout has something to
// leave out, a .gitignore, and a submodule.
beforeAll(() => {
  // git reports resolved paths: macOS tmpdir() sits behind the /var symlink.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "worktree-census-")));
  const lib = join(root, "lib");
  execFileSync("git", ["init", "--initial-branch=main", lib], { stdio: "ignore" });
  commit(lib, "lib.txt", "lib\n");
  write(lib, ".gitignore", "local.cfg\n");
  git(lib, "add", ".gitignore");
  git(lib, "commit", "-m", "ignore local.cfg");

  const seed = join(root, "seed");
  execFileSync("git", ["init", "--initial-branch=main", seed], { stdio: "ignore" });
  write(seed, "a.txt", "a\n");
  write(seed, "kept/in.txt", "in\n");
  write(seed, "left/out.txt", "out\n");
  write(seed, ".gitignore", ".env\nnode_modules/\n");
  git(seed, "add", ".");
  git(seed, "submodule", "add", lib, "sub");
  git(seed, "commit", "-m", "base");
  const remote = join(root, "remote.git");
  execFileSync("git", ["clone", "--bare", seed, remote], { stdio: "ignore" });
  const repo = join(root, "repo");
  execFileSync("git", ["clone", remote, repo], { stdio: "ignore" });
  const transcripts = join(root, "transcripts");
  mkdirSync(transcripts);
  fixture = { root, repo, transcripts };

  for (const state of STATES) {
    const path = join(root, state.name);
    git(repo, "worktree", "add", "-b", state.name, path);
    state.build?.(path);
    // The audit keys rows by git's spelling, which is forward-slashed on Windows.
    paths[state.name] = path.replaceAll(sep, "/");
  }
  const table = audit({ repo, transcripts: [transcripts], gh: () => "[]", warn: () => {} });
  rows = table.trimEnd().split("\n").slice(1).map((line) => line.split("\t"));
}, process.platform === "win32" ? 180_000 : 60_000); // About a minute on Windows.
afterAll(() => {
  if (fixture) rmSync(fixture.root, { recursive: true, force: true });
});

const withSubmodule = (path) => git(path, "submodule", "update", "--init");
// HEAD moves to a commit no branch holds, then back, so only its reflog keeps it.
function strandCommit(path) {
  git(path, "checkout", "--detach");
  commit(path, "stranded.txt", "stranded\n");
  git(path, "checkout", "-");
}

// `dirty` is the DIRTY cell and `bucket` the BUCKET cell. `fact` checks the
// state with git alone, before the audit's answer is looked at.
const STATES = [
  {
    name: "clean",
    why: "Nothing to lose: the branch tip is on the trunk, and the tree matches it.",
    fact: (path) => expect(status(path)).toBe(""),
    dirty: "clean",
    bucket: "safe",
  },
  {
    name: "untracked",
    why: "A file git has never seen exists nowhere else.",
    build: (path) => write(path, "notes.txt", "notes\n"),
    fact: (path) => expect(status(path)).toBe("?? notes.txt"),
    dirty: "untracked:1",
    bucket: "hold-untracked",
  },
  {
    name: "ignored",
    why: "An ignored file outside a build or cache directory, such as .env, exists nowhere else, and plain status does not list it.",
    build: (path) => write(path, ".env", "TOKEN=x\n"),
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(git(path, ...STATUS, "--ignored=matching")).toBe("!! .env");
    },
    dirty: "ignored:1",
    bucket: "hold-ignored",
  },
  {
    name: "ignored-build-output",
    why: "No risk: an ignored path under a build or cache directory is rebuilt, so it does not hold the row.",
    build: (path) => write(path, "node_modules/pkg/index.js", "x\n"),
    fact: (path) => expect(git(path, ...STATUS, "--ignored=matching")).toBe("!! node_modules/"),
    dirty: "clean",
    bucket: "safe",
  },
  {
    name: "locked",
    why: "Another tool or agent claimed the tree, and git refuses to remove it.",
    build: (path) => git(path, "worktree", "lock", "--reason", "in use by a census", path),
    fact: (path) => expect(git(path, "worktree", "list", "--porcelain")).toContain("locked in use by a census"),
    dirty: "clean",
    bucket: "hold-locked",
  },
  {
    name: "reflog-only",
    why: "A commit made on a detached HEAD is kept only by this worktree's reflog, which removal deletes.",
    build: strandCommit,
    fact: (path) => {
      expect(status(path)).toBe("");
      const stranded = git(path, "rev-parse", "HEAD@{1}");
      expect(git(path, "branch", "--all", "--contains", stranded)).toBe("");
    },
    dirty: "reflog:1",
    bucket: "hold-reflog",
  },
  {
    name: "submodule-ignored",
    why: "An ignored file inside an initialized submodule exists nowhere else, and the superproject's status never lists it.",
    build: (path) => {
      withSubmodule(path);
      write(path, "sub/local.cfg", "secret\n");
    },
    fact: (path) => {
      expect(git(path, ...STATUS, "--ignored=matching")).toBe("");
      expect(git(join(path, "sub"), ...STATUS, "--ignored=matching")).toBe("!! local.cfg");
    },
    dirty: "ignored:1",
    bucket: "hold-ignored",
  },
  {
    name: "submodule-clean",
    why: "No risk: an initialized submodule at its recorded commit holds nothing of its own.",
    build: withSubmodule,
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(read(path, "sub/lib.txt")).toMatch(/^lib\r?\n$/);
    },
    dirty: "clean",
    bucket: "safe",
  },
  {
    name: "submodule-modified",
    why: "An edit to a tracked file inside a submodule is uncommitted work. Status names the submodule, not the file.",
    build: (path) => {
      withSubmodule(path);
      write(path, "sub/lib.txt", "changed\n");
    },
    fact: (path) => expect(status(path)).toBe(" M sub"),
    dirty: "wip:1",
    bucket: "hold-wip",
  },
  {
    name: "submodule-untracked",
    why: "A new file inside a submodule exists nowhere else. Status reports the submodule as modified.",
    build: (path) => {
      withSubmodule(path);
      write(path, "sub/new.txt", "new\n");
    },
    fact: (path) => expect(status(path)).toBe(" M sub"),
    dirty: "wip:1",
    bucket: "hold-wip",
  },
  {
    name: "submodule-commit",
    why: "A commit made inside a submodule lives only in that worktree's copy of the submodule repository.",
    build: (path) => {
      withSubmodule(path);
      commit(join(path, "sub"), "lib.txt", "committed\n", "local change");
    },
    fact: (path) => expect(status(path)).toBe(" M sub"),
    dirty: "wip:1",
    bucket: "hold-wip",
  },
  {
    name: "skip-worktree-edited",
    why: "An edit to a file flagged skip-worktree is unsaved work that status is told to overlook, so git removes the tree without asking for --force.",
    build: (path) => {
      git(path, "update-index", "--skip-worktree", "a.txt");
      write(path, "a.txt", "edited\n");
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(git(path, "ls-files", "-v", "a.txt")).toBe("S a.txt");
      expect(git(path, "diff", "HEAD")).toBe("");
      expect(read(path, "a.txt")).toBe("edited\n");
    },
    dirty: "hidden:1",
    bucket: "hold-wip",
  },
  {
    name: "skip-worktree-untouched",
    why: "No risk: the flag alone changes nothing on disk, so a flagged file that still matches the index does not hold the row.",
    build: (path) => git(path, "update-index", "--skip-worktree", "a.txt"),
    fact: (path) => {
      expect(git(path, "ls-files", "-v", "a.txt")).toBe("S a.txt");
      expect(read(path, "a.txt")).toMatch(/^a\r?\n$/);
    },
    dirty: "clean",
    bucket: "safe",
  },
  {
    name: "assume-unchanged-edited",
    why: "An edit to a file flagged assume-unchanged is unsaved work that status does not look for.",
    build: (path) => {
      git(path, "update-index", "--assume-unchanged", "kept/in.txt");
      write(path, "kept/in.txt", "edited\n");
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(git(path, "ls-files", "-v", "kept/in.txt")).toBe("h kept/in.txt");
    },
    dirty: "hidden:1",
    bucket: "hold-wip",
  },
  {
    name: "skip-worktree-deleted",
    why: "No risk: a flagged file that is gone from disk holds no content, and the commit still has it.",
    build: (path) => {
      git(path, "update-index", "--skip-worktree", "a.txt");
      rmSync(join(path, "a.txt"));
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(existsSync(join(path, "a.txt"))).toBe(false);
    },
    dirty: "clean",
    bucket: "safe",
  },
  {
    name: "sparse",
    why: "No risk: a sparse checkout flags every path outside its cone skip-worktree and leaves none of them on disk.",
    build: (path) => git(path, "sparse-checkout", "set", "--cone", "kept"),
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(git(path, "ls-files", "-v", "left/out.txt")).toBe("S left/out.txt");
      expect(existsSync(join(path, "left/out.txt"))).toBe(false);
    },
    dirty: "clean",
    bucket: "safe",
  },
  {
    name: "sparse-file-outside-cone",
    why: "A file written back outside a sparse checkout's cone, with new content, is unsaved work. Git versions differ on whether status shows it, so the audit must hold it either way.",
    build: (path) => {
      git(path, "sparse-checkout", "set", "--cone", "kept");
      write(path, "left/out.txt", "rewritten\n");
    },
    fact: (path) => expect(read(path, "left/out.txt")).toBe("rewritten\n"),
    dirty: /^(?:wip|hidden):1$/,
    bucket: "hold-wip",
  },
  {
    name: "submodule-skip-worktree",
    why: "A skip-worktree edit inside a submodule is hidden from the submodule's status and so from the superproject's.",
    build: (path) => {
      withSubmodule(path);
      git(join(path, "sub"), "update-index", "--skip-worktree", "lib.txt");
      write(path, "sub/lib.txt", "hidden\n");
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(status(join(path, "sub"))).toBe("");
      expect(read(path, "sub/lib.txt")).toBe("hidden\n");
    },
    dirty: "hidden:1",
    bucket: "hold-wip",
  },
  {
    name: "rebase-conflict",
    why: "A rebase stopped on a conflict leaves conflicted paths, which status reports as uncommitted work.",
    build: (path) => {
      commit(path, "a.txt", "theirs\n", "change a");
      git(path, "branch", "onto", "HEAD~1");
      git(path, "checkout", "onto");
      commit(path, "a.txt", "ours\n", "change a another way");
      git(path, "checkout", "rebase-conflict");
      expect(() => git(path, "rebase", "onto")).toThrow();
    },
    fact: (path) => {
      expect(status(path)).toBe("UU a.txt");
      expect(existsSync(join(git(path, "rev-parse", "--absolute-git-dir"), "rebase-merge"))).toBe(true);
    },
    dirty: "wip:1",
    bucket: "hold-wip",
  },
  {
    name: "rebase-stopped-clean",
    why: "A rebase stopped between commits has a clean status. The commits it has rewritten so far are on no branch, and the reflog probe holds the row for them.",
    build: (path) => {
      commit(path, "one.txt", "one\n");
      commit(path, "two.txt", "two\n");
      git(path, "branch", "onto-clean", "HEAD~2");
      git(path, "checkout", "onto-clean");
      commit(path, "base.txt", "moved\n", "move the base");
      git(path, "checkout", "rebase-stopped-clean");
      // The command fails after the first commit is replayed, which stops the rebase there.
      expect(() => git(path, "rebase", "--exec", "false", "onto-clean")).toThrow();
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(path, "for-each-ref", "--contains", "HEAD", "refs/heads", "refs/remotes", "refs/tags")).toBe("");
    },
    dirty: "reflog:1",
    bucket: "hold-reflog",
  },
  {
    name: "rebase-autostash",
    why: "A rebase run with --autostash and then stopped keeps the uncommitted edit as a stash named only by a file in this worktree's git directory. Status is clean.",
    build: (path) => {
      commit(path, "one.txt", "one\n");
      write(path, "a.txt", "uncommitted\n");
      expect(() => git(path, "rebase", "--autostash", "--exec", "false", "HEAD~1")).toThrow();
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(existsSync(join(git(path, "rev-parse", "--absolute-git-dir"), "rebase-merge", "autostash"))).toBe(true);
    },
    dirty: "autostash:1",
    bucket: "hold-wip",
  },
  {
    name: "submodule-rebase-autostash",
    why: "A stopped autostash rebase inside a submodule keeps the edit in the submodule's git directory. Both statuses are clean.",
    build: (path) => {
      withSubmodule(path);
      write(path, "sub/lib.txt", "uncommitted\n");
      expect(() => git(join(path, "sub"), "rebase", "--autostash", "--exec", "false", "HEAD~1")).toThrow();
    },
    fact: (path) => {
      expect(status(path)).toBe("");
      expect(status(join(path, "sub"))).toBe("");
      expect(existsSync(join(git(join(path, "sub"), "rev-parse", "--absolute-git-dir"), "rebase-merge", "autostash"))).toBe(true);
    },
    dirty: "autostash:1",
    bucket: "hold-wip",
  },
];

describe("worktree state census", () => {
  test.each(STATES.map((state) => [state.name, state.bucket, state]))("%s -> %s", (name, bucket, state) => {
    const path = join(fixture.root, name);
    state.fact(path);
    const row = rows.find((cells) => cells.at(-1) === paths[name]);
    expect(row).toBeDefined();
    const [dirty, found] = [row[3], row[7]];
    if (state.dirty instanceof RegExp) expect(dirty).toMatch(state.dirty);
    else expect(dirty).toBe(state.dirty);
    expect(found).toBe(bucket);
  });

  test("every state says why it is held or why it is safe", () => {
    expect(STATES.filter((state) => state.why.length < 40).map((state) => state.name)).toEqual([]);
    const safe = STATES.filter((state) => state.bucket === "safe");
    expect(safe.filter((state) => state.name !== "clean" && !state.why.startsWith("No risk: ")).map((state) => state.name)).toEqual([]);
  });

  // The loss the hidden probe exists for: git sees a clean tree and removes it
  // without --force, and the edit goes with it.
  test("git removes a worktree with a skip-worktree edit without being forced", () => {
    const path = join(fixture.root, "skip-worktree-edited");
    expect(read(path, "a.txt")).toBe("edited\n");
    git(fixture.repo, "worktree", "remove", path);
    expect(existsSync(path)).toBe(false);
  });

  // The reftable backend keeps MERGE_AUTOSTASH in its tables, so no file in
  // the git directory names the stash. Git before 2.45 has no reftable.
  const [major, minor] = git(tmpdir(), "--version").match(/(\d+)\.(\d+)/).slice(1).map(Number);
  test.skipIf(major < 2 || (major === 2 && minor < 45))("a stopped merge --autostash in a reftable repository", () => {
    const root = join(fixture.root, "reftable");
    const seed = join(root, "seed");
    execFileSync("git", ["init", "--initial-branch=main", "--ref-format=reftable", seed], { stdio: "ignore" });
    commit(seed, "a.txt", "a\n");
    const repo = join(root, "repo");
    execFileSync("git", ["clone", "--bare", "--ref-format=reftable", seed, join(root, "remote.git")], { stdio: "ignore" });
    execFileSync("git", ["clone", "--ref-format=reftable", join(root, "remote.git"), repo], { stdio: "ignore" });
    const path = join(root, "merging");
    git(repo, "worktree", "add", "-b", "merging", path);
    git(path, "checkout", "-b", "other");
    commit(path, "a.txt", "theirs\n");
    git(path, "checkout", "merging");
    commit(path, "a.txt", "ours\n");
    write(path, "b.txt", "uncommitted\n");
    git(path, "add", "b.txt");
    expect(() => git(path, "merge", "--autostash", "other")).toThrow();
    expect(status(path)).toBe("UU a.txt");
    expect(existsSync(join(git(path, "rev-parse", "--absolute-git-dir"), "MERGE_AUTOSTASH"))).toBe(false);
    git(path, "rev-parse", "--verify", "MERGE_AUTOSTASH");

    const table = audit({ repo, transcripts: [fixture.transcripts], gh: () => "[]", warn: () => {} });
    const row = table.trimEnd().split("\n").slice(1).map((line) => line.split("\t")).find((cells) => cells.at(-1) === path.replaceAll(sep, "/"));
    expect([row[3], row[7]]).toEqual(["wip:1,autostash:1", "hold-wip"]);
  });

  test("the audit leaves the flags and the files as it found them", () => {
    const path = join(fixture.root, "assume-unchanged-edited");
    expect(git(path, "ls-files", "-v", "kept/in.txt")).toBe("h kept/in.txt");
    expect(read(path, "kept/in.txt")).toBe("edited\n");
    expect(status(path)).toBe("");
  });
});
