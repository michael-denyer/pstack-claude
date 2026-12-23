// syncComponent over fixture trees: what one component's sync writes, deletes,
// reports, and refuses.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { deriveSkill, loadLeadLines } from "../tools/generate.mjs";
import { loadModels } from "../tools/models.mjs";
import { parseRule } from "../tools/sync.mjs";
import { sync, tree, underUmask, useSyncFixtures } from "./sync-fixtures.mjs";

useSyncFixtures();

describe("syncComponent", () => {
  test("installed plugin text is free of the denylist", () => {
    const plugin = join(import.meta.dir, "../plugins/pstack");
    const report = sync({ oldDir: plugin, newDir: plugin, localDir: plugin, dryRun: true });
    expect(report.hits).toEqual([]);
  });

  test("clean update, new file, and port-edited file each route correctly", () => {
    const oldUp = tree({
      "skills/a/SKILL.md": "Step 1: AskQuestion about scope.\n",
      "skills/b/SKILL.md": "Old b body.\n",
    });
    const newUp = tree({
      "skills/a/SKILL.md": "Step 1: AskQuestion about scope. Step 2: verify.\n",
      "skills/b/SKILL.md": "New b body.\n",
      "skills/c/SKILL.md": "Brand new skill. AskQuestion early.\n",
    });
    const local = tree({
      "skills/a/SKILL.md": "Step 1: AskUserQuestion about scope.\n",
      "skills/b/SKILL.md": "Old b body, plus a Platform note the port added.\n",
    });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([
      { kind: "updated", rel: "skills/a/SKILL.md" },
      { kind: "conflicted", rel: "skills/b/SKILL.md" },
      { kind: "added", rel: "skills/c/SKILL.md" },
    ]);
    expect(report.conflicts).toEqual([{ rel: "skills/b/SKILL.md", reason: "conflict", hunks: 1 }]);
    expect(report.counts.get("AskQuestion")).toBe(2);
    expect(report.hits).toEqual([]);
    expect(readFileSync(join(local, "skills/a/SKILL.md"), "utf8")).toBe(
      "Step 1: AskUserQuestion about scope. Step 2: verify.\n",
    );
    expect(readFileSync(join(local, "skills/c/SKILL.md"), "utf8")).toBe("Brand new skill. AskUserQuestion early.\n");
    expect(readFileSync(join(local, "skills/b/SKILL.md"), "utf8")).toBe(
      "<<<<<<< local\nOld b body, plus a Platform note the port added.\n=======\nNew b body.\n>>>>>>> upstream\n",
    );
  });

  test("excluded upstream paths are neither added, updated, deleted, nor scanned", () => {
    const oldUp = tree({
      "skills/a/SKILL.md": "keep\n",
      "docs/guide/01.md": "old guide\n",
      "README.md": "old readme\n",
    });
    const newUp = tree({
      "skills/a/SKILL.md": "keep\n",
      "docs/guide/01.md": "run control-cli\n",
      "README.md": "run control-ui\n",
      "automations/benny/README.md": "lives in .cursor/\n",
    });
    const local = tree({ "skills/a/SKILL.md": "keep\n", "README.md": "the port's own readme\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, exclude: ["docs/", "automations", "README.md"] });

    expect(report.written).toEqual([]);
    expect(report.deleted).toEqual([]);
    expect(report.conflicts).toEqual([]);
    expect(report.forked).toEqual([]);
    expect(report.hits).toEqual([]);
    expect(report.excluded).toBe(3);
    expect(report.unchanged).toBe(1);
    expect(existsSync(join(local, "docs/guide/01.md"))).toBe(false);
    expect(readFileSync(join(local, "README.md"), "utf8")).toBe("the port's own readme\n");
  });

  test("an upstream deletion removes the local copy when the port never edited it", () => {
    const oldUp = tree({ "a.md": "keep\n", "gone.md": "AskQuestion here\n", "forked.md": "old\n" });
    const newUp = tree({ "a.md": "keep\n" });
    const local = tree({ "a.md": "keep\n", "gone.md": "AskUserQuestion here\n", "forked.md": "old, port edit\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.deleted).toEqual(["gone.md"]);
    expect(report.conflicts).toEqual([{ rel: "forked.md", reason: "removed-upstream" }]);
    expect(existsSync(join(local, "gone.md"))).toBe(false);
    expect(existsSync(join(local, "forked.md"))).toBe(true);
  });

  test("a denylist hit leaves an update unapplied on every identical retry", () => {
    const oldUp = tree({ "s.md": "old\n" });
    const newUp = tree({ "s.md": "run control-cli\n" });
    const local = tree({ "s.md": "old\n" });

    const first = sync({ oldDir: oldUp, newDir: newUp, localDir: local });
    const second = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(first.written).toEqual([{ kind: "updated", rel: "s.md" }]);
    expect(second.written).toEqual([{ kind: "updated", rel: "s.md" }]);
    expect(first.hits).toHaveLength(1);
    expect(second.hits).toHaveLength(1);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe("old\n");
  });

  test("an unchanged forbidden file is scanned in actual and dry-run modes", () => {
    for (const dryRun of [false, true]) {
      const oldUp = tree({ "s.md": "run control-cli\n" });
      const newUp = tree({ "s.md": "run control-cli\n" });
      const local = tree({ "s.md": "run control-cli\n" });

      const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, dryRun });

      expect(report.unchanged).toBe(1);
      expect(report.hits).toHaveLength(1);
      expect(readFileSync(join(local, "s.md"), "utf8")).toBe("run control-cli\n");
    }
  });

  test("an undeclared fork blocks every write, and a declared one does not", () => {
    const oldUp = tree({ "forked.md": "a\n", "updated.md": "old\n" });
    const newUp = tree({ "forked.md": "a\n", "updated.md": "new\n" });
    const local = tree({ "forked.md": "a\nport\n", "updated.md": "old\n" });
    const declared = new Map([["forked.md", { kind: "policy" }]]);

    const blocked = sync({ oldDir: oldUp, newDir: newUp, localDir: local, forks: new Map() });

    expect(blocked.undeclared).toEqual(["forked.md"]);
    expect(readFileSync(join(local, "updated.md"), "utf8")).toBe("old\n");

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, forks: declared });

    expect(report.undeclared).toEqual([]);
    expect(report.stale).toEqual([]);
    expect(readFileSync(join(local, "updated.md"), "utf8")).toBe("new\n");
  });

  test("a declared path that is merged or conflicted still counts as forked", () => {
    const oldUp = tree({ "merged.md": "a\nb\nc\nd\ne\n", "conflicted.md": "one\n" });
    const newUp = tree({ "merged.md": "a\nb\nc\nd\nE\n", "conflicted.md": "two\n" });
    const local = tree({ "merged.md": "A\nb\nc\nd\ne\n", "conflicted.md": "port\n" });
    const forks = new Map([["merged.md", {}], ["conflicted.md", {}]]);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, forks, dryRun: true });

    expect(report.written.map(({ kind, rel }) => `${kind} ${rel}`).sort()).toEqual(["conflicted conflicted.md", "merged merged.md"]);
    expect(report.undeclared).toEqual([]);
    expect(report.stale).toEqual([]);
  });

  test("a declaration whose path is no longer forked or no longer exists is stale", () => {
    const up = tree({ "clean.md": "same\n" });
    const local = tree({ "clean.md": "same\n" });
    const forks = new Map([["clean.md", {}], ["gone.md", {}]]);

    const report = sync({ oldDir: up, newDir: up, localDir: local, forks, dryRun: true });

    expect(report.stale).toEqual([
      { rel: "clean.md", reason: "is no longer forked (unchanged)" },
      { rel: "gone.md", reason: "no longer exists" },
    ]);
  });

  test("a stale declaration at the pin blocks every write", () => {
    const up = tree({ "gone.md": "a\n" });
    const local = tree({});
    const forks = new Map([["gone.md", {}]]);

    const blocked = sync({ oldDir: up, newDir: up, localDir: local, forks, atPin: true });

    expect(blocked.stale).toEqual([{ rel: "gone.md", reason: "no longer exists" }]);
    expect(existsSync(join(local, "gone.md"))).toBe(false);

    sync({ oldDir: up, newDir: up, localDir: local, forks });

    expect(readFileSync(join(local, "gone.md"), "utf8")).toBe("a\n");
  });

  test("an upstream file the port deleted without excluding it fails a run at the pin instead of coming back", () => {
    const up = tree({ "keep.md": "k\n", "gone.md": "g\n" });
    const local = tree({ "keep.md": "k\n" });

    const atPin = sync({ oldDir: up, newDir: up, localDir: local, atPin: true });

    expect(atPin.written).toEqual([{ kind: "added", rel: "gone.md" }]);
    expect(existsSync(join(local, "gone.md"))).toBe(false);

    sync({ oldDir: up, newDir: up, localDir: local });

    expect(readFileSync(join(local, "gone.md"), "utf8")).toBe("g\n");
  });

  test.each(
    [
      ["text", "a\nb\nc\nd\ne\n", "A\nb\nc\nd\nE\n", "A\nb\nc\nd\ne\n", 0o644],
      ["mode", "old\n", "new\n", "old\n", 0o755],
    ].flatMap((change) => [true, false].flatMap((dryRun) => [true, false].map((declared) => [...change, dryRun, declared]))),
  )(
    "upstream absorbing a port %s change retires its fork during the same sync (dry run %s, declared %s)",
    (_, oldText, newText, localText, mode, dryRun, declared) => {
      const oldDir = tree({ "doc.md": oldText });
      const newDir = tree({ "doc.md": newText });
      const localDir = tree({ "doc.md": localText });
      chmodSync(join(oldDir, "doc.md"), 0o644);
      for (const dir of [newDir, localDir]) chmodSync(join(dir, "doc.md"), mode);
      const forks = new Map(declared ? [["doc.md", {}]] : []);

      const report = sync({ oldDir, newDir, localDir, forks, dryRun });

      expect(report.written).toEqual([{ kind: "updated", rel: "doc.md" }]);
      expect(report.undeclared).toEqual([]);
      expect(report.stale).toEqual(declared ? [{ rel: "doc.md", reason: "is no longer forked (updated)" }] : []);
      expect(readFileSync(join(localDir, "doc.md"), "utf8")).toBe(dryRun ? localText : newText);
      expect(statSync(join(localDir, "doc.md")).mode & 0o777).toBe(mode);
    },
  );

  test("upstream absorbing the port's text leaves a surviving port mode change declared", () => {
    const oldDir = tree({ "doc.md": "a\nb\nc\nd\ne\n" });
    const newDir = tree({ "doc.md": "A\nb\nc\nd\nE\n" });
    const localDir = tree({ "doc.md": "A\nb\nc\nd\ne\n" });
    for (const dir of [oldDir, newDir]) chmodSync(join(dir, "doc.md"), 0o644);
    chmodSync(join(localDir, "doc.md"), 0o755);

    const blocked = sync({ oldDir, newDir, localDir, forks: new Map() });
    expect(blocked.undeclared).toEqual(["doc.md"]);
    expect(readFileSync(join(localDir, "doc.md"), "utf8")).toBe("A\nb\nc\nd\ne\n");

    const report = sync({ oldDir, newDir, localDir, forks: new Map([["doc.md", {}]]) });
    expect(report.written).toEqual([{ kind: "merged", rel: "doc.md" }]);
    expect(report.undeclared).toEqual([]);
    expect(report.stale).toEqual([]);
    expect(readFileSync(join(localDir, "doc.md"), "utf8")).toBe("A\nb\nc\nd\nE\n");
    expect(statSync(join(localDir, "doc.md")).mode & 0o777).toBe(0o755);
  });

  test("a hit prevents valid sibling additions, updates, and deletions", () => {
    const oldUp = tree({
      "bad.md": "old bad\n",
      "gone.md": "old gone\n",
      "updated.md": "old update\n",
    });
    const newUp = tree({
      "bad.md": "run control-cli\n",
      "new.md": "new sibling\n",
      "updated.md": "new update\n",
    });
    const local = tree({
      "bad.md": "old bad\n",
      "gone.md": "old gone\n",
      "updated.md": "old update\n",
    });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([
      { kind: "updated", rel: "bad.md" },
      { kind: "added", rel: "new.md" },
      { kind: "updated", rel: "updated.md" },
    ]);
    expect(report.deleted).toEqual(["gone.md"]);
    expect(report.hits).toHaveLength(1);
    expect(readFileSync(join(local, "bad.md"), "utf8")).toBe("old bad\n");
    expect(readFileSync(join(local, "updated.md"), "utf8")).toBe("old update\n");
    expect(readFileSync(join(local, "gone.md"), "utf8")).toBe("old gone\n");
    expect(existsSync(join(local, "new.md"))).toBe(false);
  });

  test("a conflict's marked bytes are scanned, so a Cursor-ism on upstream's side fails the run", () => {
    const oldUp = tree({ "s.md": "old\n" });
    const newUp = tree({ "s.md": "run control-cli\n" });
    const local = tree({ "s.md": "manual correction\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.conflicts).toEqual([{ rel: "s.md", reason: "conflict", hunks: 1 }]);
    expect(report.hits).toHaveLength(1);
    expect(report.hits[0]).toStartWith("s.md:4:");
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe("manual correction\n");
  });

  test("a retained forked file removed upstream blocks sibling writes on every retry", () => {
    const oldDir = tree({ "gone.md": "old\n", "sibling.md": "old\n" });
    const newDir = tree({ "sibling.md": "new\n" });
    const localDir = tree({ "gone.md": "run control-cli\n", "sibling.md": "old\n" });
    for (const dryRun of [true, false, false]) {
      const report = sync({ oldDir, newDir, localDir, dryRun });
      expect(report.conflicts).toEqual([{ rel: "gone.md", reason: "removed-upstream" }]);
      expect(report.hits).toHaveLength(1);
      expect(readFileSync(join(localDir, "sibling.md"), "utf8")).toBe("old\n");
    }
  });

  test("a substitution added after a failed attempt allows a valid retry", () => {
    const oldUp = tree({ "s.md": "old\n" });
    const newUp = tree({ "s.md": "run control-cli\n" });
    const local = tree({ "s.md": "old\n" });

    const failed = sync({ oldDir: oldUp, newDir: newUp, localDir: local });
    const rules = [parseRule({ pattern: "run control-cli", replacement: "run cli", rationale: "fixture" }, 0)];
    const recovered = sync({
      oldDir: oldUp,
      newDir: newUp,
      localDir: local,
      rules,
    });
    const unchanged = sync({
      oldDir: oldUp,
      newDir: newUp,
      localDir: local,
      rules,
    });

    expect(failed.hits).toHaveLength(1);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe("run cli\n");
    expect(recovered.written).toEqual([{ kind: "updated", rel: "s.md" }]);
    expect(recovered.hits).toEqual([]);
    expect(unchanged.written).toEqual([]);
    expect(unchanged.unchanged).toBe(1);
    expect(unchanged.hits).toEqual([]);
  });

  test("dry-run and actual mode report the same plan and dry-run preserves bytes", () => {
    const base = ["l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9"].join("\n") + "\n";
    const makeFixture = () => {
      const oldDir = tree({
        "bad.md": "old\n",
        "gone.md": "gone\n",
        "updated.md": "old update\n",
        "merged.md": base,
        "clash.md": base,
        "untouched.md": base,
      });
      const newDir = tree({
        "bad.md": "run control-cli\n",
        "new.md": "new\n",
        "updated.md": "new update\n",
        "merged.md": base.replace("l9", "l9 upstream"),
        "clash.md": base.replace("l5", "l5 upstream"),
        "untouched.md": base,
      });
      const localDir = tree({
        "bad.md": "old\n",
        "gone.md": "gone\n",
        "updated.md": "old update\n",
        "merged.md": base.replace("l1", "l1 port"),
        "clash.md": base.replace("l5", "l5 port"),
        "untouched.md": base.replace("l1", "l1 port"),
      });
      return { oldDir, newDir, localDir };
    };
    const actualFixture = makeFixture();
    const dryRunFixture = makeFixture();
    const beforeDryRun = readFileSync(join(dryRunFixture.localDir, "updated.md"));
    const beforeMerged = readFileSync(join(dryRunFixture.localDir, "merged.md"));

    const actual = sync({ ...actualFixture });
    const dryRun = sync({ ...dryRunFixture, dryRun: true });

    expect(dryRun.written).toEqual(actual.written);
    expect(dryRun.deleted).toEqual(actual.deleted);
    expect(dryRun.conflicts).toEqual(actual.conflicts);
    expect(dryRun.forked).toEqual(actual.forked);
    expect(dryRun.hits).toEqual(actual.hits);
    expect(actual.written).toContainEqual({ kind: "merged", rel: "merged.md" });
    expect(actual.conflicts).toContainEqual({ rel: "clash.md", reason: "conflict", hunks: 1 });
    expect(actual.forked).toEqual([{ rel: "untouched.md", changed: 2 }]);
    expect(readFileSync(join(dryRunFixture.localDir, "updated.md")).equals(beforeDryRun)).toBe(true);
    expect(readFileSync(join(dryRunFixture.localDir, "merged.md")).equals(beforeMerged)).toBe(true);
    expect(existsSync(join(dryRunFixture.localDir, "new.md"))).toBe(false);
    expect(existsSync(join(dryRunFixture.localDir, "gone.md"))).toBe(true);
  });

  test("derive turns substituted upstream text into the port's form before comparing", () => {
    const oldUp = tree({ "s.md": "flag: on\nbody\n" });
    const newUp = tree({ "s.md": "flag: on\nbody two\n" });
    const local = tree({ "s.md": "flag: off\nbody\n" });
    const derive = (rel, text) => text.replace("flag: on", "flag: off");
    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, derive });
    expect(report.written).toEqual([{ kind: "updated", rel: "s.md" }]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe("flag: off\nbody two\n");
  });

  test("dryRun reports without touching the tree", () => {
    const oldUp = tree({ "s.md": "one\n", "gone.md": "x\n" });
    const newUp = tree({ "s.md": "two\n", "new.md": "y\n" });
    const local = tree({ "s.md": "one\n", "gone.md": "x\n" });
    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, dryRun: true });
    expect(report.written).toEqual([
      { kind: "added", rel: "new.md" },
      { kind: "updated", rel: "s.md" },
    ]);
    expect(report.deleted).toEqual(["gone.md"]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe("one\n");
    expect(existsSync(join(local, "gone.md"))).toBe(true);
    expect(existsSync(join(local, "new.md"))).toBe(false);
  });

  test("a binary file of any extension is copied byte for byte and never substituted", () => {
    const invalidUtf8 = Buffer.concat([Buffer.from("AskQuestion "), Buffer.from([0xff, 0xfe, 0x80])]);
    const withNul = Buffer.from("AskQuestion\0");
    const oldUp = tree({});
    const newUp = tree({});
    writeFileSync(join(newUp, "doc.pdf"), invalidUtf8);
    writeFileSync(join(newUp, "blob.bin"), withNul);
    writeFileSync(join(newUp, "bun.lock"), "AskQuestion\n");
    const local = tree({});

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.counts).toEqual(new Map());
    expect(readFileSync(join(local, "doc.pdf")).equals(invalidUtf8)).toBe(true);
    expect(readFileSync(join(local, "blob.bin")).equals(withNul)).toBe(true);
    expect(readFileSync(join(local, "bun.lock"), "utf8")).toBe("AskQuestion\n");
  });

  test("a binary file of any extension differing three ways blocks every write", () => {
    const oldUp = tree({ "sibling.md": "old\n" });
    const newUp = tree({ "sibling.md": "new\n" });
    const local = tree({ "sibling.md": "old\n" });
    writeFileSync(join(oldUp, "font.ttf"), Buffer.from([0x00, 0xff, 0x01]));
    writeFileSync(join(newUp, "font.ttf"), Buffer.from([0x00, 0xff, 0x02]));
    writeFileSync(join(local, "font.ttf"), Buffer.from([0x00, 0xff, 0x03]));

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.binaryConflicts).toEqual(["font.ttf"]);
    expect(report.conflicts).toEqual([]);
    expect(readFileSync(join(local, "font.ttf")).equals(Buffer.from([0x00, 0xff, 0x03]))).toBe(true);
    expect(readFileSync(join(local, "sibling.md"), "utf8")).toBe("old\n");
  });

  test("an upstream symlink is reported, never followed", () => {
    const outside = tree({ "secret.txt": "local secret\n", "dir/inner.md": "inner\n" });
    const oldUp = tree({ "was-file.md": "body\n" });
    const newUp = tree({});
    symlinkSync(join(outside, "secret.txt"), join(newUp, "file-link.md"));
    symlinkSync(join(outside, "dir"), join(newUp, "dir-link"));
    symlinkSync(join(outside, "missing.md"), join(newUp, "was-file.md"));
    symlinkSync(join(outside, "secret.txt"), join(oldUp, "old-link.md"));
    const local = tree({ "was-file.md": "body\n", "old-link.md": "local secret\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.conflicts).toEqual([
      { rel: "dir-link", reason: "symlink" },
      { rel: "file-link.md", reason: "symlink" },
      { rel: "was-file.md", reason: "symlink" },
      { rel: "old-link.md", reason: "removed-upstream" },
    ]);
    expect(report.written).toEqual([]);
    expect(report.deleted).toEqual([]);
    expect(existsSync(join(local, "file-link.md"))).toBe(false);
    expect(readFileSync(join(local, "was-file.md"), "utf8")).toBe("body\n");
    expect(readFileSync(join(local, "old-link.md"), "utf8")).toBe("local secret\n");
  });

  test("a local symlink at an upstream path is reported, never followed or written through", () => {
    const outside = tree({ "forked.md": "a\nport\n", "same.md": "a\n" });
    const oldUp = tree({ "linked.md": "a\n", "gone.md": "a\n" });
    const newUp = tree({ "dangling.md": "upstream\n", "linked.md": "a\n" });
    const local = tree({});
    symlinkSync(join(outside, "created.md"), join(local, "dangling.md"));
    symlinkSync(join(outside, "forked.md"), join(local, "linked.md"));
    symlinkSync(join(outside, "same.md"), join(local, "gone.md"));
    symlinkSync(join(outside, "same.md"), join(local, "port-only.md"));

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.conflicts).toEqual([
      { rel: "dangling.md", reason: "symlink" },
      { rel: "linked.md", reason: "symlink" },
      { rel: "gone.md", reason: "symlink" },
    ]);
    expect(report.written).toEqual([]);
    expect(report.deleted).toEqual([]);
    expect(report.forked).toEqual([]);
    expect(report.portOnly).toEqual(["port-only.md"]);
    expect(existsSync(join(outside, "created.md"))).toBe(false);
    for (const rel of ["dangling.md", "linked.md", "gone.md"]) expect(lstatSync(join(local, rel)).isSymbolicLink()).toBe(true);
  });

  test("a local symlink at a directory above upstream paths is reported at the link, and nothing is written through it", () => {
    const outside = tree({ "dir/x.md": "a\n", "file.md": "f\n" });
    const oldUp = tree({ "d/x.md": "a\n" });
    const newUp = tree({ "d/x.md": "b\n", "d/new.md": "n\n", "f/z.md": "z\n" });
    const local = tree({});
    symlinkSync(join(outside, "dir"), join(local, "d"));
    symlinkSync(join(outside, "file.md"), join(local, "f"));

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.conflicts).toEqual([
      { rel: "d", reason: "symlink" },
      { rel: "f", reason: "symlink" },
    ]);
    expect(report.written).toEqual([]);
    expect(report.portOnly).toEqual([]);
    expect(readdirSync(join(outside, "dir"))).toEqual(["x.md"]);
    expect(readFileSync(join(outside, "dir/x.md"), "utf8")).toBe("a\n");
    expect(readFileSync(join(outside, "file.md"), "utf8")).toBe("f\n");
    for (const rel of ["d", "f"]) expect(lstatSync(join(local, rel)).isSymbolicLink()).toBe(true);
  });

  // A filesystem that resolves each key to the entry spelled as its value, the
  // way one that folds case or normalises Unicode does. It sits on the real
  // one, so the rule runs wherever the suite does.
  const aliasing = (heldAs) => (dir, name) => lstatSync(join(dir, heldAs[name] ?? name), { throwIfNoEntry: false });
  const aliasesHere = (held, asked) => existsSync(join(tree({ [held]: "" }), asked));
  const sameEntry = (asked) => `the same entry as upstream's ${asked} on this filesystem`;
  const onAliasingFilesystems = (title, heldAs, body) => {
    test(`${title} (a stand-in filesystem)`, () => body({ lookUp: aliasing(heldAs) }));
    const here = Object.entries(heldAs).every(([asked, held]) => aliasesHere(held, asked));
    test.skipIf(!here)(`${title} (this filesystem)`, () => body({}));
  };

  const NFC = "caf\u00e9.md";
  const NFD = "cafe\u0301.md";
  for (const [difference, held, asked] of [
    ["case", "Foo.md", "foo.md"],
    ["Unicode normalisation", NFD, NFC],
    ["a sharp s", "strasse.md", "stra\u00dfe.md"],
    ["a ligature", "file.md", "\ufb01le.md"],
  ]) {
    onAliasingFilesystems(`an upstream edit to a path the filesystem resolves to a port file whose name differs by ${difference} fails the run before any write`, { [asked]: held }, (filesystem) => {
      const base = "l1\nl2\nl3\nl4\nl5\nl6\nl7\n";
      const oldUp = tree({ [asked]: base, "sibling.md": "old\n" });
      const newUp = tree({ [asked]: base.replace("l7", "l7 upstream"), "sibling.md": "new\n" });
      const local = tree({ [held]: base.replace("l1", "l1 the port"), "sibling.md": "old\n" });

      const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, ...filesystem });

      expect(report.collisions).toEqual([{ rel: held, reason: sameEntry(asked) }]);
      expect(readdirSync(local).sort()).toEqual([held, "sibling.md"].sort());
      expect(readFileSync(join(local, held), "utf8")).toBe(base.replace("l1", "l1 the port"));
      expect(readFileSync(join(local, "sibling.md"), "utf8")).toBe("old\n");
    });

    onAliasingFilesystems(`an upstream rename to a name the filesystem resolves to the old entry, differing by ${difference}, deletes nothing`, { [asked]: held }, (filesystem) => {
      const oldUp = tree({ [held]: "body\n", "sibling.md": "old\n" });
      const newUp = tree({ [asked]: "body\n", "sibling.md": "new\n" });
      const local = tree({ [held]: "body\n", "sibling.md": "old\n" });

      const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, ...filesystem });

      expect(report.collisions).toEqual([{ rel: held, reason: sameEntry(asked) }]);
      expect(readdirSync(local).sort()).toEqual([held, "sibling.md"].sort());
      expect(readFileSync(join(local, "sibling.md"), "utf8")).toBe("old\n");
    });
  }

  test.skipIf(aliasesHere("Foo.md", "foo.md"))("where the filesystem holds both spellings, an upstream rename that only changes case is carried out", () => {
    const oldUp = tree({ "Foo.md": "body\n" });
    const newUp = tree({ "foo.md": "body\n" });
    const local = tree({ "Foo.md": "body\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.collisions).toEqual([]);
    expect(readdirSync(local)).toEqual(["foo.md"]);
  });

  onAliasingFilesystems("a new upstream file the filesystem resolves to a port path with no outcome fails the run before any write", { "kit.md": "Kit.md", "notes.md": "NOTES.md" }, (filesystem) => {
    const oldUp = tree({ "a.md": "old a\n" });
    const newUp = tree({ "a.md": "new a\n", "kit.md": "upstream\n", "notes.md": "upstream\n" });
    const local = tree({ "a.md": "old a\n", "Kit.md": "another component's\n", "NOTES.md": "the port's own\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, carriedElsewhere: ["Kit.md"], exclude: ["NOTES.md"], ...filesystem });

    expect(report.collisions).toEqual([
      { rel: "Kit.md", reason: sameEntry("kit.md") },
      { rel: "NOTES.md", reason: sameEntry("notes.md") },
    ]);
    expect(readFileSync(join(local, "a.md"), "utf8")).toBe("old a\n");
    expect(readFileSync(join(local, "Kit.md"), "utf8")).toBe("another component's\n");
    expect(readFileSync(join(local, "NOTES.md"), "utf8")).toBe("the port's own\n");
  });

  test("a port file where upstream has a directory, or a port directory where upstream has a file, fails the run before any write", () => {
    const oldUp = tree({ "a.md": "old a\n" });
    const newUp = tree({ "a.md": "new a\n", "b/new.md": "n\n", c: "a file upstream\n" });
    const local = tree({ "a.md": "old a\n", b: "a file in the port\n", "c/port.md": "p\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.collisions).toEqual([
      { rel: "b", reason: "a file where upstream has a directory" },
      { rel: "c", reason: "a directory where upstream has a file" },
    ]);
    expect(report.written).toEqual([
      { kind: "updated", rel: "a.md" },
      { kind: "added", rel: "b/new.md" },
      { kind: "added", rel: "c" },
    ]);
    expect(readFileSync(join(local, "a.md"), "utf8")).toBe("old a\n");
    expect(readFileSync(join(local, "b"), "utf8")).toBe("a file in the port\n");
    expect(readdirSync(join(local, "c"))).toEqual(["port.md"]);
  });

  test("an empty port directory where upstream has a file fails the run before any write", () => {
    const oldUp = tree({ "a.md": "old a\n" });
    const newUp = tree({ "a.md": "new a\n", c: "a file upstream\n" });
    const local = tree({ "a.md": "old a\n" });
    mkdirSync(join(local, "c"));

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.collisions).toEqual([{ rel: "c", reason: "a directory where upstream has a file" }]);
    expect(readFileSync(join(local, "a.md"), "utf8")).toBe("old a\n");
  });

  onAliasingFilesystems("an upstream directory the filesystem resolves to a port file fails the run before any write", { b: "B" }, (filesystem) => {
    const oldUp = tree({ "a.md": "old a\n" });
    const newUp = tree({ "a.md": "new a\n", "b/new.md": "n\n" });
    const local = tree({ "a.md": "old a\n", B: "a file in the port\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, ...filesystem });

    expect(report.collisions).toEqual([{ rel: "B", reason: sameEntry("b") }]);
    expect(readFileSync(join(local, "a.md"), "utf8")).toBe("old a\n");
    expect(readFileSync(join(local, "B"), "utf8")).toBe("a file in the port\n");
  });

  onAliasingFilesystems("an upstream directory the filesystem resolves to a port directory spelled another way fails the run before any write", { scripts: "Scripts" }, (filesystem) => {
    const oldUp = tree({ "kit/a.md": "old a\n" });
    const newUp = tree({ "kit/a.md": "new a\n", "kit/scripts/y.sh": "upstream y\n", "kit/scripts/deep/z.sh": "upstream z\n" });
    const local = tree({ "kit/a.md": "old a\n", "kit/Scripts/x.sh": "port x\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, ...filesystem });

    expect(report.collisions).toEqual([{ rel: "kit/Scripts", reason: sameEntry("kit/scripts") }]);
    expect(readdirSync(join(local, "kit")).sort()).toEqual(["Scripts", "a.md"]);
    expect(readdirSync(join(local, "kit/Scripts"))).toEqual(["x.sh"]);
    expect(readFileSync(join(local, "kit/a.md"), "utf8")).toBe("old a\n");
  });

  test("an entry the filesystem finds and the listing cannot identify still fails the run before any write", () => {
    const oldUp = tree({ "a.md": "old a\n" });
    const newUp = tree({ "a.md": "new a\n", "new.md": "n\n" });
    const local = tree({ "a.md": "old a\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, lookUp: () => ({ ino: -1 }) });

    expect(report.collisions).toEqual([{ rel: "new.md", reason: sameEntry("new.md") }]);
    expect(readdirSync(local)).toEqual(["a.md"]);
    expect(readFileSync(join(local, "a.md"), "utf8")).toBe("old a\n");
  });

  for (const [target, linkTo] of [
    ["a directory", "dir"],
    ["a file", "file.md"],
    ["nothing", "missing"],
  ]) {
    onAliasingFilesystems(`an upstream directory the filesystem resolves to a port link to ${target} fails the run before any write`, { b: "B" }, (filesystem) => {
      const outside = tree({ "dir/keep.md": "k\n", "file.md": "f\n" });
      const oldUp = tree({ "a.md": "old a\n" });
      const newUp = tree({ "a.md": "new a\n", "b/new.md": "n\n" });
      const local = tree({ "a.md": "old a\n" });
      symlinkSync(join(outside, linkTo), join(local, "B"));

      const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, ...filesystem });

      expect(report.collisions).toEqual([{ rel: "B", reason: sameEntry("b") }]);
      expect(readFileSync(join(local, "a.md"), "utf8")).toBe("old a\n");
      expect(lstatSync(join(local, "B")).isSymbolicLink()).toBe(true);
      expect(readdirSync(outside).sort()).toEqual(["dir", "file.md"]);
      expect(readdirSync(join(outside, "dir"))).toEqual(["keep.md"]);
      expect(readFileSync(join(outside, "file.md"), "utf8")).toBe("f\n");
    });
  }

  test("a binary port copy under an upstream text edit blocks every write", () => {
    const oldUp = tree({ "doc.md": "a\n", "sibling.md": "old\n" });
    const newUp = tree({ "doc.md": "b\n", "sibling.md": "new\n" });
    const local = tree({ "doc.md": "a\0", "sibling.md": "old\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.binaryConflicts).toEqual(["doc.md"]);
    expect(readFileSync(join(local, "doc.md"), "utf8")).toBe("a\0");
    expect(readFileSync(join(local, "sibling.md"), "utf8")).toBe("old\n");
  });

  test("a written file takes upstream's mode, and a mode-only upstream change is written", () => underUmask(0o022, () => {
    const oldUp = tree({ "same.sh": "echo\n", "forked.sh": "echo\n" });
    const newUp = tree({ "same.sh": "echo\n", "forked.sh": "echo\n", "added.sh": "echo\n" });
    const local = tree({ "same.sh": "echo\n", "forked.sh": "echo port\n" });
    const scripts = ["same.sh", "forked.sh", "added.sh"];
    for (const rel of scripts) chmodSync(join(newUp, rel), 0o755);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([
      { kind: "added", rel: "added.sh" },
      { kind: "merged", rel: "forked.sh" },
      { kind: "updated", rel: "same.sh" },
    ]);
    for (const rel of scripts) expect(statSync(join(local, rel)).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(local, "forked.sh"), "utf8")).toBe("echo port\n");
  }));

  test("a file upstream never touched is forked, not conflicted", () => {
    const body = "shared line\n";
    const oldUp = tree({ "s.md": body });
    const newUp = tree({ "s.md": body });
    const local = tree({ "s.md": "shared line, plus the port's own paragraph\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.forked).toEqual([{ rel: "s.md", changed: 2 }]);
    expect(report.conflicts).toEqual([]);
    expect(report.written).toEqual([]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe("shared line, plus the port's own paragraph\n");
  });

  test("a forked file is denylist-scanned on its local bytes", () => {
    const body = "one\n";
    const oldUp = tree({ "s.md": body });
    const newUp = tree({ "s.md": body });
    const local = tree({ "s.md": "one\nrun control-cli\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.forked).toEqual([{ rel: "s.md", changed: 1 }]);
    expect(report.hits).toHaveLength(1);
    expect(report.hits[0]).toStartWith("s.md:2:");
  });

  test("non-overlapping port and upstream edits merge into one written file", () => {
    const base = ["l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9"].join("\n") + "\n";
    const oldUp = tree({ "s.md": base });
    const newUp = tree({ "s.md": base.replace("l9", "l9 upstream rewrote the tail") });
    const local = tree({ "s.md": base.replace("l1", "l1 the port rewrote the head") });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([{ kind: "merged", rel: "s.md" }]);
    expect(report.conflicts).toEqual([]);
    expect(report.forked).toEqual([]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe(
      base.replace("l1", "l1 the port rewrote the head").replace("l9", "l9 upstream rewrote the tail"),
    );
  });

  test("overlapping edits are written with conflict markers and reported with a hunk count", () => {
    const base = ["l1", "l2", "l3", "l4", "l5"].join("\n") + "\n";
    const oldUp = tree({ "s.md": base });
    const newUp = tree({ "s.md": base.replace("l3", "l3 upstream") });
    const local = tree({ "s.md": base.replace("l3", "l3 the port") });
    const marked = "l1\nl2\n<<<<<<< local\nl3 the port\n=======\nl3 upstream\n>>>>>>> upstream\nl4\nl5\n";

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.conflicts).toEqual([{ rel: "s.md", reason: "conflict", hunks: 1 }]);
    expect(report.written).toEqual([{ kind: "conflicted", rel: "s.md" }]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe(marked);

    // Once the pin advances, old and new are both the conflicting upstream, so
    // the marked file reads as a fork. The generator's marker check, not the
    // sync, is what keeps it out of a release.
    const rerun = sync({ oldDir: newUp, newDir: newUp, localDir: local });

    expect(rerun.forked).toEqual([{ rel: "s.md", changed: 4 }]);
    expect(rerun.conflicts).toEqual([]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe(marked);
  });

  test("a file new upstream that already exists locally conflicts against an empty base", () => {
    const oldUp = tree({});
    const newUp = tree({ "s.md": "upstream's brand new body\n" });
    const local = tree({ "s.md": "the port wrote this file first\n" });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.conflicts).toEqual([{ rel: "s.md", reason: "conflict", hunks: 1 }]);
    expect(report.written).toEqual([{ kind: "conflicted", rel: "s.md" }]);
    expect(readFileSync(join(local, "s.md"), "utf8")).toBe(
      "<<<<<<< local\nthe port wrote this file first\n=======\nupstream's brand new body\n>>>>>>> upstream\n",
    );
  });

  test("a mode-only port change upstream left alone is forked and keeps its mode", () => {
    const oldUp = tree({ "run.sh": "echo\n" });
    const newUp = tree({ "run.sh": "echo\n" });
    const local = tree({ "run.sh": "echo\n" });
    chmodSync(join(oldUp, "run.sh"), 0o644);
    chmodSync(join(newUp, "run.sh"), 0o644);
    chmodSync(join(local, "run.sh"), 0o755);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.forked).toEqual([{ rel: "run.sh", changed: 0, modeOnly: true }]);
    expect(report.written).toEqual([]);
    expect(statSync(join(local, "run.sh")).mode & 0o777).toBe(0o755);
  });

  test.each([
    ["the port's copy is group-writable", 0o644, 0o664],
    ["upstream's clone is group-writable", 0o664, 0o644],
    ["the port's script is executable by its owner alone", 0o755, 0o700],
  ])("a mode that differs only in bits git does not record is unchanged, not a mode fork: %s", (_, upstreamMode, portMode) => {
    const up = tree({ "s.md": "same\n" });
    const local = tree({ "s.md": "same\n" });
    chmodSync(join(up, "s.md"), upstreamMode);
    chmodSync(join(local, "s.md"), portMode);

    const report = sync({ oldDir: up, newDir: up, localDir: local, forks: new Map(), atPin: true, dryRun: true });

    expect(report.forked).toEqual([]);
    expect(report.undeclared).toEqual([]);
    expect(report.unchanged).toBe(1);
  });

  test("a merge keeps a mode the port changed when upstream left the mode alone", () => {
    const oldUp = tree({ "run.sh": "echo\n" });
    const newUp = tree({ "run.sh": "echo upstream\n" });
    const local = tree({ "run.sh": "echo\n" });
    chmodSync(join(oldUp, "run.sh"), 0o644);
    chmodSync(join(newUp, "run.sh"), 0o644);
    chmodSync(join(local, "run.sh"), 0o755);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([{ kind: "merged", rel: "run.sh" }]);
    expect(readFileSync(join(local, "run.sh"), "utf8")).toBe("echo upstream\n");
    expect(statSync(join(local, "run.sh")).mode & 0o777).toBe(0o755);
  });

  test("a written file keeps the permission bits git does not record", () => {
    const base = "l1\nl2\nl3\nl4\nl5\nl6\nl7\n";
    const edited = base.replace("l7", "l7 upstream");
    const portEdit = base.replace("l1", "l1 the port");
    const oldUp = tree({ "merged.md": base, "merged.sh": base, "updated.md": base });
    const newUp = tree({ "merged.md": edited, "merged.sh": edited, "updated.md": edited });
    const local = tree({ "merged.md": portEdit, "merged.sh": portEdit, "updated.md": base });
    for (const upstream of [oldUp, newUp]) chmodSync(join(upstream, "merged.sh"), 0o755);
    chmodSync(join(local, "merged.md"), 0o600);
    chmodSync(join(local, "merged.sh"), 0o700);
    chmodSync(join(local, "updated.md"), 0o600);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([
      { kind: "merged", rel: "merged.md" },
      { kind: "merged", rel: "merged.sh" },
      { kind: "updated", rel: "updated.md" },
    ]);
    expect(statSync(join(local, "merged.md")).mode & 0o777).toBe(0o600);
    expect(statSync(join(local, "merged.sh")).mode & 0o777).toBe(0o700);
    expect(statSync(join(local, "updated.md")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(local, "updated.md"), "utf8")).toBe(edited);
  });

  test.each([
    ["a new executable file", null, 0o700],
    ["an update that sets the executable bit", 0o600, 0o700],
    ["an update that clears the executable bit", 0o700, 0o600],
  ])("under a strict umask a write grants no permission the clone's copy lacks: %s", (_, oldMode, newMode) => underUmask(0o077, () => {
    const held = oldMode === null ? {} : { "run.sh": "old\n" };
    const oldUp = tree(held);
    const newUp = tree({ "run.sh": "new\n" });
    const local = tree(held);
    chmodSync(join(newUp, "run.sh"), newMode);
    if (oldMode !== null) for (const dir of [oldUp, local]) chmodSync(join(dir, "run.sh"), oldMode);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.written).toEqual([{ kind: oldMode === null ? "added" : "updated", rel: "run.sh" }]);
    expect(statSync(join(local, "run.sh")).mode & 0o777).toBe(newMode);
  }));

  test("forks are reported largest first by changed lines, and a mode-only fork is marked", () => {
    const body = { "a.md": "one\n", "b.md": "one\ntwo\nthree\n", "run.sh": "echo\n" };
    const oldUp = tree(body);
    const newUp = tree(body);
    const local = tree({ "a.md": "one\nport\n", "b.md": "ONE\nTWO\nthree\n", "run.sh": "echo\n" });
    for (const dir of [oldUp, newUp]) chmodSync(join(dir, "run.sh"), 0o755);
    chmodSync(join(local, "run.sh"), 0o644);

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local });

    expect(report.forked).toEqual([
      { rel: "b.md", changed: 4 },
      { rel: "a.md", changed: 1 },
      { rel: "run.sh", changed: 0, modeOnly: true },
    ]);
  });

  test("a local file no component carries is port-only; excluded, removed-upstream, and other components' files are not", () => {
    const oldUp = tree({ "a.md": "x\n", "gone.md": "y\n", "docs/guide.md": "z\n" });
    const newUp = tree({ "a.md": "x\n", "docs/guide.md": "z\n" });
    const local = tree({
      "a.md": "x\n",
      "gone.md": "the port edited this\n",
      "docs/port.md": "the port's own docs\n",
      "kit/k.md": "carried by another component\n",
      "tools/extra.ts": "the port wrote this\n",
    });

    const report = sync({ oldDir: oldUp, newDir: newUp, localDir: local, exclude: ["docs/"], carriedElsewhere: ["kit/k.md"] });

    expect(report.portOnly).toEqual(["tools/extra.ts"]);
  });

  test("excluded paths and port-only files are never read", () => {
    const oldDir = tree({ "docs/a.md": "old\n", "s.md": "s\n" });
    const newDir = tree({ "docs/a.md": "new\n", "s.md": "s\n" });
    const localDir = tree({ "docs/a.md": "port\n", "s.md": "s\n" });
    symlinkSync(tree({ "inner.md": "inner\n" }), join(localDir, "linked-dir"));
    symlinkSync(join(localDir, "missing.md"), join(localDir, "dangling.md"));
    const derive = (rel, text) => {
      if (rel.startsWith("docs/")) throw new Error(`derived excluded ${rel}`);
      return text;
    };

    const report = sync({ oldDir, newDir, localDir, exclude: ["docs/"], derive });

    expect(report.excluded).toBe(1);
    expect(report.unchanged).toBe(1);
    expect(report.portOnly).toEqual(["dangling.md", "linked-dir"]);
  });

  test("an upstream symlink over a local directory is reported, and the files upstream deleted under it go", () => {
    for (const dryRun of [true, false]) {
      const oldDir = tree({ "foo/x.md": "x\n", "keep.md": "k\n" });
      const newDir = tree({ "keep.md": "k\n" });
      symlinkSync(tree({ "t.md": "target\n" }), join(newDir, "foo"));
      const localDir = tree({ "foo/x.md": "x\n", "keep.md": "k\n" });

      const report = sync({ oldDir, newDir, localDir, dryRun });

      expect(report.conflicts).toEqual([{ rel: "foo", reason: "symlink" }]);
      expect(report.deleted).toEqual(["foo/x.md"]);
      expect(report.unchanged).toBe(1);
      expect(existsSync(join(localDir, "foo/x.md"))).toBe(dryRun);
    }
  });

  test("an old revision's malformed frontmatter is never derived when the port copy does not need it", () => {
    const good = "---\nname: a\ndescription: fine\n---\nbody\n";
    const bad = "---\nname: a\ndescription: [unclosed\n---\nbody\n";
    const [models, leads] = [loadModels(), loadLeadLines()];
    const derive = (rel, text) => deriveSkill(join("plugins/pstack/skills", rel), text, models, leads);
    const upstreamDeletedIt = { old: { "a/SKILL.md": good, "b/SKILL.md": bad }, new: { "a/SKILL.md": good } };
    const upstreamFixedIt = { old: { "a/SKILL.md": bad }, new: { "a/SKILL.md": good } };
    for (const { old, new: next } of [upstreamDeletedIt, upstreamFixedIt]) {
      const report = sync({ oldDir: tree(old), newDir: tree(next), localDir: tree({ "a/SKILL.md": good }), derive, dryRun: true });

      expect(report.unchanged).toBe(1);
      expect(report.written).toEqual([]);
      expect(report.deleted).toEqual([]);
    }
  });

  test("a merge git reports as conflicted without printing markers fails the run naming the file", () => {
    const bin = tree({ git: "#!/bin/sh\nexit 1\n" });
    chmodSync(join(bin, "git"), 0o755);
    const [oldDir, newDir, localDir] = [tree({ "s.md": "old\n" }), tree({ "s.md": "new\n" }), tree({ "s.md": "port\n" })];
    const script = [
      `import { syncComponent } from ${JSON.stringify(join(import.meta.dir, "../tools/sync.mjs"))};`,
      `syncComponent(${JSON.stringify({ oldDir, newDir, localDir, rules: [] })});`,
    ].join("\n");

    const result = spawnSync(process.execPath, ["-e", script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("s.md: git merge-file reported conflicts (exit 1) but printed no markers");
    expect(readFileSync(join(localDir, "s.md"), "utf8")).toBe("port\n");
  });
});
