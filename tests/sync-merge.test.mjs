// How the sync decides one file: the three-way merge, the changed-line count, and
// the outcome for each mix of old upstream, new upstream, and port.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { changedLines, classify, mergeFile } from "../tools/sync.mjs";
import { tree, useSyncFixtures } from "./sync-fixtures.mjs";

useSyncFixtures();

describe("mergeFile", () => {
  const base = ["l1", "l2", "l3", "l4", "l5"].join("\n") + "\n";

  test("returns the merged bytes when the two sides do not overlap", () => {
    const merged = mergeFile(
      Buffer.from(base.replace("l1", "ours")),
      Buffer.from(base),
      Buffer.from(base.replace("l5", "theirs")),
    );
    expect(merged.clean).toBe(true);
    expect(merged.buffer.toString("utf8")).toBe(base.replace("l1", "ours").replace("l5", "theirs"));
  });

  test("returns the hunk count and git's labelled markers when the sides overlap", () => {
    const merged = mergeFile(
      Buffer.from(base.replace("l3", "ours")),
      Buffer.from(base),
      Buffer.from(base.replace("l3", "theirs")),
    );
    expect(merged.clean).toBe(false);
    expect(merged.hunks).toBe(1);
    expect(merged.buffer.toString("utf8")).toBe(
      "l1\nl2\n<<<<<<< local\nours\n=======\ntheirs\n>>>>>>> upstream\nl4\nl5\n",
    );
  });

  test("throws when git fails instead of reporting its exit status as a hunk count", () => {
    const nul = (s) => Buffer.from(`${s}\0\n`);
    expect(() => mergeFile(nul("ours"), nul("base"), nul("theirs"))).toThrow("Command failed");
  });

  test.each([
    ["the repository", join(import.meta.dir, "..")],
    ["outside any repository", tmpdir()],
  ])("a conflict carries git's merge-style markers whatever the user's merge.conflictStyle, run from %s", (_, cwd) => {
    const home = tree({ gitconfig: "[merge]\n\tconflictStyle = zdiff3\n" });
    const sides = [base.replace("l3", "ours"), base, base.replace("l3", "theirs")].map((text) => `Buffer.from(${JSON.stringify(text)})`);
    const script = [
      `import { mergeFile } from ${JSON.stringify(join(import.meta.dir, "../tools/sync.mjs"))};`,
      `process.stdout.write(mergeFile(${sides.join(", ")}).buffer);`,
    ].join("\n");

    const result = spawnSync(process.execPath, ["-e", script], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(home, "gitconfig") },
    });

    expect(result.stdout).toBe("l1\nl2\n<<<<<<< local\nours\n=======\ntheirs\n>>>>>>> upstream\nl4\nl5\n");
  });
});

describe("changedLines", () => {
  test("counts the lines added and removed between two texts", () => {
    expect(changedLines(Buffer.from("a\nb\n"), Buffer.from("a\nc\nd\n"))).toBe(3);
  });

  test("throws instead of counting zero when the texts do not differ", () => {
    expect(() => changedLines(Buffer.from("a\n"), Buffer.from("a\n"))).toThrow("git diff --no-index failed");
  });
});

describe("classify", () => {
  const COUNTS = new Map([["AskQuestion", 1]]);
  const bytes = (text) => Buffer.from(text);
  const port = (text, mode = 0o644) => ({ bytes: bytes(text), mode });
  const upstream = (text, mode = 0o644) => ({ ...port(text, mode), binary: false, counts: COUNTS });
  const older = (text, mode = 0o644) => ({ ...upstream(text, mode), counts: new Map([["Task", 1]]) });
  const written = (kind, text, mode = 0o644) => ({ kind, write: { bytes: bytes(text), mode }, counts: COUNTS });
  const base = ["l1", "l2", "l3", "l4", "l5"].join("\n") + "\n";

  test.each([
    ["an upstream symlink", { old: older("a\n"), new: { symlink: true }, local: port("a\n") }, { kind: "symlink" }],
    ["a new upstream file", { new: upstream("a\n") }, written("added", "a\n")],
    ["a local copy equal to new", { old: older("a\n"), new: upstream("b\n"), local: port("b\n") }, { kind: "unchanged", kept: bytes("b\n") }],
    ["a local copy equal to old", { old: older("a\n"), new: upstream("b\n"), local: port("a\n") }, written("updated", "b\n")],
    ["an upstream mode change", { old: older("a\n"), new: upstream("a\n", 0o755), local: port("a\n") }, written("updated", "a\n", 0o755)],
    [
      "a port edit upstream left alone",
      { old: older("a\n"), new: upstream("a\n"), local: port("a\nport\n") },
      { kind: "forked", kept: bytes("a\nport\n"), changed: 1 },
    ],
    ["a local symlink under an upstream file", { old: older("a\n"), new: upstream("a\n"), local: { symlink: true } }, { kind: "symlink" }],
    ["a local symlink at a path upstream deleted", { old: older("a\n"), local: { symlink: true } }, { kind: "symlink" }],
    [
      "a binary port copy under a text upstream edit",
      { old: older("a\n"), new: upstream("b\n"), local: { ...port("a\0"), binary: true } },
      { kind: "binary-conflict" },
    ],
    ["a port mode change upstream left alone", { old: older("a\n"), new: upstream("a\n"), local: port("a\n", 0o755) }, { kind: "mode-only", kept: bytes("a\n") }],
    [
      "a binary changed on both sides",
      { old: older("\0old"), new: { ...upstream("\0new"), binary: true }, local: port("\0port") },
      { kind: "binary-conflict" },
    ],
    [
      "edits on both sides that do not overlap",
      { old: older(base), new: upstream(base.replace("l5", "l5 upstream")), local: port(base.replace("l1", "l1 port")) },
      written("merged", base.replace("l1", "l1 port").replace("l5", "l5 upstream")),
    ],
    ["a port mode change under an upstream edit", { old: older("a\n"), new: upstream("b\n"), local: port("a\n", 0o755) }, written("merged", "b\n", 0o755)],
    [
      "a port edit and mode change under an upstream edit",
      { old: older(base), new: upstream(base.replace("l5", "l5 upstream")), local: port(base.replace("l1", "l1 port"), 0o755) },
      written("merged", base.replace("l1", "l1 port").replace("l5", "l5 upstream"), 0o755),
    ],
    [
      "edits on both sides that overlap",
      { old: older(base), new: upstream(base.replace("l3", "l3 upstream")), local: port(base.replace("l3", "l3 port")) },
      { ...written("conflicted", "l1\nl2\n<<<<<<< local\nl3 port\n=======\nl3 upstream\n>>>>>>> upstream\nl4\nl5\n"), hunks: 1 },
    ],
    [
      "a port mode change under an overlapping upstream edit",
      { old: older(base), new: upstream(base.replace("l3", "l3 upstream")), local: port(base.replace("l3", "l3 port"), 0o755) },
      { ...written("conflicted", "l1\nl2\n<<<<<<< local\nl3 port\n=======\nl3 upstream\n>>>>>>> upstream\nl4\nl5\n", 0o755), hunks: 1 },
    ],
    [
      "an upstream mode change under a port edit",
      { old: older(base), new: upstream(base, 0o755), local: port(base.replace("l1", "l1 port")) },
      written("merged", base.replace("l1", "l1 port"), 0o755),
    ],
    [
      "mode changes on both sides under an overlapping edit",
      { old: older(base), new: upstream(base.replace("l3", "l3 upstream"), 0o755), local: port(base.replace("l3", "l3 port"), 0o600) },
      { ...written("conflicted", "l1\nl2\n<<<<<<< local\nl3 port\n=======\nl3 upstream\n>>>>>>> upstream\nl4\nl5\n", 0o755), hunks: 1 },
    ],
    [
      "a file new on both sides, which has no common mode and takes upstream's",
      { new: upstream("upstream\n"), local: port("port\n", 0o755) },
      { ...written("conflicted", "<<<<<<< local\nport\n=======\nupstream\n>>>>>>> upstream\n"), hunks: 1 },
    ],
    [
      "a file that replaced an upstream symlink, which has no common mode and takes upstream's",
      { old: { symlink: true }, new: upstream("upstream\n"), local: port("port\n", 0o755) },
      { ...written("conflicted", "<<<<<<< local\nport\n=======\nupstream\n>>>>>>> upstream\n"), hunks: 1 },
    ],
    ["an upstream deletion the port never edited", { old: older("a\n"), local: port("a\n") }, { kind: "deleted" }],
    ["an upstream deletion of a port edit", { old: older("a\n"), local: port("port\n") }, { kind: "removed-upstream", kept: bytes("port\n") }],
    ["an upstream deletion of a port mode change", { old: older("a\n"), local: port("a\n", 0o755) }, { kind: "removed-upstream", kept: bytes("a\n") }],
    ["an upstream deletion the port already made", { old: older("a\n") }, null],
  ])("%s", (_, input, outcome) => {
    expect(classify(input)).toEqual(outcome);
  });
});
