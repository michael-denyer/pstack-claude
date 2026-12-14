// The changelog fragment workflow in tools/release.mjs: the fragment format,
// the fold a release runs, and the check CI runs on every pull request.
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { assertChangesHeading } from "../tools/generate.mjs";
import { check, checkPullRequest, fold, foldChangelog, nextVersion, parseFragment, readFragments } from "../tools/release.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const URL_ = "https://github.com/michael-denyer/pstack-claude";
const CHANGELOG = "# CHANGES\n\nPreamble.\n\n## 0.9.173 - Vibe support\n\nVibe text.\n\n## 0.9.172 - Reflect\n\nReflect text.\n";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("parseFragment", () => {
  test("reads a plain fragment as its paragraphs", () => {
    expect(parseFragment("vibe.md", "Vibe loads pstack.\r\n\r\nSecond paragraph.\r\n")).toEqual({
      name: "vibe.md",
      body: "Vibe loads pstack.\n\nSecond paragraph.",
      authors: [],
      pr: undefined,
    });
  });

  test("reads one author or a list, with or without the @", () => {
    expect(parseFragment("a.md", "---\nauthor: '@mliemm'\n---\nText.").authors).toEqual(["mliemm"]);
    expect(parseFragment("a.md", "---\nauthor: [mshk, ktwu1997]\npr: 245\n---\nText.")).toMatchObject({ authors: ["mshk", "ktwu1997"], pr: 245 });
  });

  test("keeps a # comment inside a code block", () => {
    expect(parseFragment("a.md", "Run:\n\n```shell\n# check\nbun test\n```\n").body).toContain("# check");
  });

  // A --- line after a list item is a thematic break, and one after a code block underlines nothing.
  test("passes a horizontal rule after a list or a code block", () => {
    for (const text of ["- one\n- two\n---\n\nMore.", "1. one\n---\n\nMore.", "Run:\n```shell\nbun test\n```\n---\n\nMore."]) {
      expect(() => parseFragment("a.md", text)).not.toThrow();
    }
  });

  for (const [why, name, text, message] of [
    ["a name that is not a slug", "My Change.md", "Text.", "name a fragment"],
    ["a file that is not Markdown", "change.txt", "Text.", "name a fragment"],
    ["an unknown frontmatter key", "a.md", "---\nauthors: mliemm\n---\nText.", "unknown frontmatter authors"],
    ["an author that is not a handle", "a.md", "---\nauthor: Some Name\n---\nText.", "is not a GitHub handle"],
    ["a pr that is not a number", "a.md", "---\nauthor: x\npr: '#622'\n---\nText.", "pr must be a pull request number"],
    ["a pr with no author to credit", "a.md", "---\npr: 622\n---\nText.", "with no author"],
    ["no text", "a.md", "---\nauthor: x\n---\n\n", "has no text"],
    ["a release heading", "a.md", "## 0.9.174 - Mine\n\nText.", "not headings"],
    ["any other heading", "a.md", "Text.\n\n### Details\n\nMore.", "not headings"],
    ["a setext heading", "a.md", "Release notes\n=============\n\nText.", "not headings"],
    ["a setext heading underlined with dashes", "a.md", "Text.\n\nDetails\n---\n\nMore.", "not headings"],
    ["an empty author", "a.md", "---\nauthor:\npr: 5\n---\nText.", "is not a GitHub handle"],
    // An open fence would hold every older entry inside the new one.
    ["a code fence left open", "a.md", "Run:\n\n```shell\nbun test\n", "left open"],
    // The credit lands on the last line, and a closing fence with text after it closes nothing.
    ["a credited fragment that ends in a code block", "a.md", "---\nauthor: x\npr: 5\n---\nRun:\n\n```shell\nbun test\n```\n", "left open"],
    // The credit on a reference definition's line makes it plain text, and the link it served breaks.
    ["a credited fragment that ends in a link reference definition", "a.md", "---\nauthor: x\npr: 5\n---\nSee [the map][m].\n\n[m]: ../plugins/a.md\n", "link reference definition"],
  ]) {
    test(`rejects ${why}`, () => {
      expect(() => parseFragment(name, text)).toThrow(message);
    });
  }
});

describe("nextVersion", () => {
  test("raises the patch number by default", () => {
    expect(nextVersion("0.9.173")).toBe("0.9.174");
    expect(nextVersion("0.9.9")).toBe("0.9.10");
  });

  test("takes a higher version and refuses one that is not higher", () => {
    expect(nextVersion("0.9.173", "0.10.0")).toBe("0.10.0");
    expect(() => nextVersion("0.9.173", "0.9.173")).toThrow("is not above");
    expect(() => nextVersion("0.9.173", "0.9.99")).toThrow("is not above");
    expect(() => nextVersion("0.9.173", "v0.9.174")).toThrow("MAJOR.MINOR.PATCH");
  });
});

describe("foldChangelog", () => {
  const fragments = [
    { name: "a.md", body: "Maintainer change.", authors: [] },
    { name: "b.md", body: "Vibe loads pstack.", authors: ["mliemm"], pr: 622 },
    { name: "c.md", body: "Two hands.", authors: ["a", "b", "c"], pr: 7 },
  ];

  test("writes one entry above the newest, crediting by handle and linking the pull request", () => {
    const out = foldChangelog(CHANGELOG, { version: "0.9.174", title: "Three changes", fragments, repoUrl: URL_ });
    expect(out).toBe(
      "# CHANGES\n\nPreamble.\n\n## 0.9.174 - Three changes\n\nMaintainer change.\n\n" +
        `Vibe loads pstack. Thanks to @mliemm ([#622](${URL_}/pull/622)).\n\n` +
        `Two hands. Thanks to @a, @b, and @c ([#7](${URL_}/pull/7)).\n\n` +
        "## 0.9.173 - Vibe support\n\nVibe text.\n\n## 0.9.172 - Reflect\n\nReflect text.\n",
    );
    expect(() => assertChangesHeading(out, "0.9.174")).not.toThrow();
  });

  // The link check resolves a fragment's links from changes/ and the entry's from the root.
  test("rewrites a fragment's ../ links to resolve from CHANGES.md, and leaves URLs alone", () => {
    const linked = [{ name: "l.md", body: "See [the map](../plugins/pstack/a.md) and [a page](https://x.test/../y).\n\n[ref]: ../docs/b.md", authors: [] }];
    const out = foldChangelog(CHANGELOG, { version: "0.9.174", title: "Links", fragments: linked, repoUrl: URL_ });
    expect(out).toContain("See [the map](plugins/pstack/a.md) and [a page](https://x.test/../y).\n\n[ref]: docs/b.md\n");
  });

  test("leaves a ../ link inside inline code or a code block as written", () => {
    const shown = "Write `[map](../plugins/x.md)` in a fragment.\n\n```md\n[map](../plugins/x.md)\n[ref]: ../plugins/x.md\n```\n\nSee [the map](../plugins/a.md).";
    const out = foldChangelog(CHANGELOG, { version: "0.9.174", title: "Shown", fragments: [{ name: "s.md", body: shown, authors: [] }], repoUrl: URL_ });
    expect(out).toContain(shown.replace("(../plugins/a.md)", "(plugins/a.md)"));
  });

  test("refuses no fragments, no title, and a credit with no pull request", () => {
    const args = { version: "0.9.174", title: "T", fragments, repoUrl: URL_ };
    expect(() => foldChangelog(CHANGELOG, { ...args, fragments: [] })).toThrow("no fragments");
    expect(() => foldChangelog(CHANGELOG, { ...args, title: " " })).toThrow("needs a title");
    expect(() => foldChangelog(CHANGELOG, { ...args, fragments: [{ name: "x.md", body: "X.", authors: ["x"] }] })).toThrow("set pr:");
  });
});

describe("checkPullRequest", () => {
  const base = { version: "0.9.173", changelog: CHANGELOG, fragments: ["a.md"] };
  const released = foldChangelog(CHANGELOG, {
    version: "0.9.174",
    title: "Release",
    fragments: [{ name: "a.md", body: "A.", authors: [] }],
    repoUrl: URL_,
  });

  test("passes a pull request that adds a fragment", () => {
    expect(checkPullRequest(base, { ...base, fragments: ["a.md", "b.md"] })).toEqual([]);
  });

  test("passes a fix to an earlier entry's text or title", () => {
    const changelog = CHANGELOG.replace("Vibe text.", "Vibe text, credited.").replace("Vibe support", "Vibe");
    expect(checkPullRequest(base, { ...base, changelog })).toEqual([]);
  });

  test("passes a whole fold", () => {
    expect(checkPullRequest(base, { version: "0.9.174", changelog: released, fragments: [] })).toEqual([]);
  });

  test("fails even a whole fold when releases are not allowed, as CI runs it for an outside author", () => {
    const [problem, ...rest] = checkPullRequest(base, { version: "0.9.174", changelog: released, fragments: [] }, { releaseAllowed: false });
    expect(rest).toEqual([]);
    expect(problem).toContain("only a maintainer's release fold does that");
    expect(checkPullRequest(base, { ...base, fragments: ["a.md", "b.md"] }, { releaseAllowed: false })).toEqual([]);
  });

  test("fails a pull request that bumps VERSION and writes its own entry (#374, #376)", () => {
    const changelog = CHANGELOG.replace("## 0.9.173", "## 0.9.174 - Mine\n\nMine.\n\n## 0.9.173");
    const [problem] = checkPullRequest(base, { ...base, version: "0.9.174", changelog });
    expect(problem).toContain("not a release fold: it folds none of the base's 1 fragments");
  });

  test("fails a pull request that adds a release heading without VERSION (#220)", () => {
    const changelog = CHANGELOG.replace("## 0.9.173", "## 0.9.174 - Mine\n\nMine.\n\n## 0.9.173");
    expect(checkPullRequest(base, { ...base, changelog })).toEqual([expect.stringContaining('gains the release heading "## 0.9.174 - Mine" outside a release')]);
  });

  test("fails a pull request that edits VERSION alone", () => {
    const [problem] = checkPullRequest(base, { ...base, version: "0.9.174" });
    expect(problem).toContain("adds one heading");
  });

  // A fragment pull request that merges while the release is open reaches the
  // base the push to main is checked against, and the next fold takes it.
  test("passes a fold that leaves a fragment merged after it branched", () => {
    expect(checkPullRequest({ ...base, fragments: ["a.md", "c.md"] }, { version: "0.9.174", changelog: released, fragments: ["c.md"] })).toEqual([]);
  });

  test("fails a fold that folds nothing, even beside a later fragment", () => {
    const [problem, ...rest] = checkPullRequest({ ...base, fragments: ["a.md", "c.md"] }, { version: "0.9.174", changelog: released, fragments: ["a.md", "c.md"] });
    expect(rest).toEqual([]);
    expect(problem).toContain("it folds none of the base's 2 fragments");
  });

  test("fails a fold that adds a fragment of its own, or lowers VERSION", () => {
    expect(checkPullRequest(base, { version: "0.9.174", changelog: released, fragments: ["b.md"] })[0]).toContain("adds changes/b.md, which is not folded");
    expect(checkPullRequest(base, { version: "0.9.172", changelog: released, fragments: [] })[0]).toContain("0.9.172 is not above VERSION 0.9.173");
  });
});

// A throwaway repository with the files fold reads, and a stand-in generator
// that records it ran.
function scratchRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "release-")));
  dirs.push(root);
  const git = (...args) =>
    execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "--initial-branch=main");
  mkdirSync(join(root, "changes"));
  mkdirSync(join(root, "tools"));
  writeFileSync(join(root, "tools", "generate.mjs"), 'require("node:fs").writeFileSync("generated", "yes");\n');
  writeFileSync(join(root, "package.json"), JSON.stringify({ repository: URL_ }));
  writeFileSync(join(root, "VERSION"), "0.9.173\n");
  writeFileSync(join(root, "CHANGES.md"), CHANGELOG);
  git("add", ".");
  git("commit", "-m", "Release 0.9.173 (#622)");
  return { root, git };
}

describe("fold and check on a repository", () => {
  test("folds merged fragments, crediting the pull request from its squash subject, and refuses to fold twice", () => {
    const { root, git } = scratchRepo();
    writeFileSync(join(root, "changes", "vibe.md"), "---\nauthor: mliemm\n---\nVibe loads pstack.\n");
    git("add", ".");
    git("commit", "-m", "Add Vibe as a supported harness (#640)");
    writeFileSync(join(root, "changes", "own.md"), "A maintainer change.\n");
    git("add", ".");
    git("commit", "-m", "Own change");
    const base = git("rev-parse", "HEAD").trim();

    expect(fold(root, { title: "Vibe", generate: true })).toBe("0.9.174");
    expect(readFileSync(join(root, "VERSION"), "utf8")).toBe("0.9.174\n");
    expect(readFileSync(join(root, "CHANGES.md"), "utf8")).toContain(
      `## 0.9.174 - Vibe\n\nA maintainer change.\n\nVibe loads pstack. Thanks to @mliemm ([#640](${URL_}/pull/640)).\n\n## 0.9.173 - Vibe support`,
    );
    expect(readdirSync(join(root, "changes"))).toEqual([]);
    expect(readFileSync(join(root, "generated"), "utf8")).toBe("yes");
    expect(check(root, base)).toEqual([]);

    const after = readFileSync(join(root, "CHANGES.md"), "utf8");
    expect(() => fold(root, { title: "Again", generate: false })).toThrow("no fragments");
    expect(readFileSync(join(root, "CHANGES.md"), "utf8")).toBe(after);
    expect(readFileSync(join(root, "VERSION"), "utf8")).toBe("0.9.174\n");
  });

  test("writes nothing when a credited fragment has no pull request to link", () => {
    const { root, git } = scratchRepo();
    writeFileSync(join(root, "changes", "vibe.md"), "---\nauthor: mliemm\n---\nVibe loads pstack.\n");
    git("add", ".");
    git("commit", "-m", "Direct commit with no pull request");
    expect(() => fold(root, { title: "Vibe", generate: false })).toThrow("set pr:");
    expect(readFileSync(join(root, "VERSION"), "utf8")).toBe("0.9.173\n");
    expect(readFileSync(join(root, "CHANGES.md"), "utf8")).toBe(CHANGELOG);
    expect(existsSync(join(root, "changes", "vibe.md"))).toBe(true);
  });

  test("check reads the base from git and fails a VERSION edit or a malformed fragment in the tree", () => {
    const { root } = scratchRepo();
    writeFileSync(join(root, "VERSION"), "0.9.174\n");
    writeFileSync(join(root, "changes", "Bad Name.md"), "Text.\n");
    expect(check(root, "HEAD")).toEqual([
      expect.stringContaining("VERSION changes from 0.9.173 to 0.9.174, but this is not a release fold"),
      expect.stringContaining("changes/Bad Name.md: name a fragment"),
    ]);
  });
});

test("every fragment in changes/ is one fold accepts", () => {
  expect(() => readFragments(repoRoot)).not.toThrow();
});

// CI's step, run under bash with a stand-in for bun that prints its arguments.
describe("CI's release check step", () => {
  const workflow = Bun.YAML.parse(readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8"));
  const steps = workflow.jobs.generated.steps;
  const step = steps.find((entry) => entry.name === "Check VERSION and release headings change only in a release fold");

  test("the job fetches the first parent the step compares with", () => {
    expect(steps[0].with["fetch-depth"]).toBe(2);
    expect(step.env).toEqual({ EVENT: "${{ github.event_name }}", ASSOCIATION: "${{ github.event.pull_request.author_association }}" });
  });

  // A refused version bump should not also hide the test results.
  test("every step after the release check runs when it fails", () => {
    expect(steps.slice(steps.indexOf(step) + 1).map((entry) => [entry.name, entry.if])).toEqual([
      ["Tool and invariant fixture tests", "${{ !cancelled() && steps.install-pi.outcome == 'success' }}"],
    ]);
  });

  test.skipIf(process.platform === "win32").each([
    ["push", "", "tools/release.mjs check HEAD^1"],
    ["pull_request", "OWNER", "tools/release.mjs check HEAD^1"],
    ["pull_request", "MEMBER", "tools/release.mjs check HEAD^1"],
    ["pull_request", "COLLABORATOR", "tools/release.mjs check HEAD^1"],
    ["pull_request", "CONTRIBUTOR", "tools/release.mjs check HEAD^1 --no-release"],
    ["pull_request", "FIRST_TIME_CONTRIBUTOR", "tools/release.mjs check HEAD^1 --no-release"],
    ["pull_request", "NONE", "tools/release.mjs check HEAD^1 --no-release"],
    ["pull_request", "", "tools/release.mjs check HEAD^1 --no-release"],
    ["merge_group", "OWNER", "tools/release.mjs check HEAD^1 --no-release"],
  ])("%s by %s runs %s", (event, association, command) => {
    const bin = mkdtempSync(join(tmpdir(), "pstack-release-ci-"));
    try {
      writeFileSync(join(bin, "bun"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
        env: { PATH: `${bin}:${process.env.PATH}`, EVENT: event, ASSOCIATION: association },
        encoding: "utf8",
      });
      expect({ status: result.status, out: result.stdout.trim(), err: result.stderr }).toEqual({ status: 0, out: command, err: "" });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("CI concurrency on main", () => {
  const workflow = Bun.YAML.parse(readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8"));

  // Downstream checks (such as homebrew-tap) require a passing push-to-main CI
  // run for the release commit SHA. Sharing one group or enabling
  // cancel-in-progress on push lets a subsequent merge cancel or evict the
  // release commit's run.
  test("cancels superseded pull requests without cancelling or evicting pushes to main", () => {
    expect(workflow.concurrency).toEqual({
      group: "ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
  });
});
