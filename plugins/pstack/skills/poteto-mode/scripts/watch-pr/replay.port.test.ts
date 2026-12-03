// Replays GitHub's recorded answers for real pull request heads through
// watch-pr's own CLI and reader, with a stand-in `gh` on PATH, and checks the
// verdict for each head. replay/record.ts records and refreshes the corpus,
// and replay/heads.json holds each expected verdict with its reasoning.
import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRead, requestName, type Fixture } from "./replay/gh.ts";
import {
  fixturePath,
  ghOnPath,
  heads,
  movedHead,
  outcomeOf,
  runWatch,
  type Head,
  type Outcome,
} from "./replay/harness.ts";

const dir = mkdtempSync(join(tmpdir(), "watch-replay-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fixtureOf = (head: Head): Fixture =>
  JSON.parse(readFileSync(fixturePath(head.name), "utf8")) as Fixture;
const replay = (head: Head, fixture = fixturePath(head.name)): Outcome =>
  outcomeOf(
    runWatch(head, ghOnPath(mkdtempSync(join(dir, "gh-")), { fixture }))
  );
const headNamed = (name: string): Head => {
  const head = heads().find((item) => item.name === name);
  if (head === undefined) throw new Error(`heads.json has no ${name}`);
  return head;
};
const SPAWNS = 60_000;

describe("the recorded heads", () => {
  it("each have a fixture for the head they name, and a reason for the verdict", () => {
    expect(heads().length).toBeGreaterThanOrEqual(3);
    for (const head of heads()) {
      expect(existsSync(fixturePath(head.name))).toBe(true);
      const fixture = fixtureOf(head);
      expect({ pr: fixture.pr, head: fixture.head }).toEqual({
        pr: `${head.owner}/${head.repo}#${head.pr}`,
        head: head.head,
      });
      expect(movedHead(head, fixture.calls)).toBeNull();
      expect(head.because.length).toBeGreaterThan(200);
    }
  });

  // record.ts refuses to write a fixture whose answers came from a newer head.
  it("are told apart from a recording GitHub answered for another head", () => {
    const head = headNamed("grafana-139612-cancelled-check-beside-green");
    const { calls } = fixtureOf(head);
    const factsKey = Object.keys(calls).find((name) =>
      name.startsWith("graphql PullRequestFacts ")
    );
    if (factsKey === undefined) throw new Error("no PullRequestFacts call");
    const newer = "0".repeat(40);
    const moved = {
      ...calls,
      [factsKey]: {
        code: 0,
        json: {
          data: { repository: { pullRequest: { headRefOid: newer } } },
        },
      },
    };
    expect(movedHead(head, moved)).toBe(
      `GitHub answered for head ${newer}, not ${head.head}, so the pull request has moved on. Pick another head for heads.json`
    );
    const { [factsKey]: _dropped, ...unanswered } = calls;
    expect(movedHead(head, unanswered)).toBe(
      `no PullRequestFacts answer names a head, so nothing shows the recording is of ${head.head}`
    );
  });

  it("include a head with cancelled suites beside green checks and a head with no checks", () => {
    expect(heads().map((head) => head.property)).toEqual(
      expect.arrayContaining([
        "cancelled-suite-beside-green-checks",
        "no-checks-and-no-suites",
      ])
    );
  });

  for (const head of heads())
    it(
      `${head.name} replays to its expected verdict`,
      () => {
        expect(replay(head)).toEqual(head.expected);
      },
      SPAWNS
    );
});

// A changed fixture replays to a different verdict, so the cases above read
// the fixtures and not a constant. This is the grafana head as it would be
// had the three workflows started: the two cancelled suites still sit beside
// green checks, and nothing else blocks.
describe("a recorded head with one fact changed", () => {
  it(
    "is READY once the suites that failed to start are gone, cancelled suites or not",
    () => {
      const head = headNamed("grafana-139602-cancelled-suites-beside-green");
      const fixture = fixtureOf(head);
      const suitesKey = Object.keys(fixture.calls).find((name) =>
        name.includes("/check-suites?")
      );
      if (suitesKey === undefined) throw new Error("no suites call recorded");
      const pages = fixture.calls[suitesKey].json as {
        check_suites: { conclusion: string | null }[];
      }[];
      const suites = pages.flatMap((page) => page.check_suites);
      const conclusions = suites.map((suite) => suite.conclusion);
      expect(conclusions).toContain("cancelled");
      expect(conclusions).toContain("startup_failure");
      const changed = join(dir, "started.json");
      writeFileSync(
        changed,
        JSON.stringify({
          ...fixture,
          calls: {
            ...fixture.calls,
            [suitesKey]: {
              code: 0,
              json: [
                {
                  check_suites: suites.filter(
                    (suite) => suite.conclusion !== "startup_failure"
                  ),
                },
              ],
            },
          },
        })
      );
      expect(replay(head, changed)).toEqual({
        status: { exitCode: 0, kind: "STATUS", ci: "ci-clean" },
        watch: { exitCode: 0, kind: "READY", detail: null, failed: [] },
      });
    },
    SPAWNS
  );

  it(
    "fails the read when the fixture lacks an answer, and never falls through to GitHub",
    () => {
      const head = headNamed("octocat-hello-world-34-no-checks");
      const fixture = fixtureOf(head);
      const checksKey = Object.keys(fixture.calls).find((name) =>
        name.startsWith("pr checks ")
      );
      const { [checksKey ?? ""]: _dropped, ...rest } = fixture.calls;
      const changed = join(dir, "no-checks-answer.json");
      writeFileSync(changed, JSON.stringify({ ...fixture, calls: rest }));
      expect(replay(head, changed)).toMatchObject({
        status: { exitCode: 7, kind: "BLOCKER" },
        watch: { exitCode: 7, kind: "BLOCKER", detail: "status-query" },
      });
    },
    SPAWNS
  );
});

describe("the stand-in gh", () => {
  const graphql = (document: string): string[] => [
    "api",
    "graphql",
    "-f",
    `query=${document}`,
    "-f",
    "owner=o",
    "-F",
    "pr=1",
  ];

  it("passes on watch-pr's reads when recording", () => {
    for (const args of [
      graphql("query PullRequestFacts($owner: String!) { repository }"),
      [
        "api",
        "--paginate",
        "--slurp",
        "repos/o/r/commits/abc123/check-suites?per_page=100",
      ],
      [
        "api",
        "--paginate",
        "--slurp",
        "repos/o/r/actions/runs?head_sha=abc123&per_page=100",
      ],
      ["pr", "checks", "1", "--repo", "o/r", "--json", "name"],
      ["pr", "view", "1", "--json", "number,url"],
      ["pr", "list", "--repo", "o/r"],
      ["repo", "view", "o/r", "--json", "defaultBranchRef"],
    ])
      expect({ args, read: isRead(args) }).toEqual({ args, read: true });
  });

  it("refuses everything else when recording", () => {
    for (const args of [
      graphql(
        "mutation Merge { mergePullRequest(input: {}) { clientMutationId } }"
      ),
      graphql("query Q { viewer { login } } mutation M { x }"),
      ["api", "graphql", "-f", "owner=o"],
      [
        "api",
        "-X",
        "POST",
        "repos/o/r/commits/abc123/check-suites?per_page=100",
      ],
      ["api", "--method=DELETE", "repos/o/r/actions/runs?head_sha=abc123"],
      ["api", "-f", "body=hi", "repos/o/r/actions/runs?head_sha=abc123"],
      ["api", "repos/o/r/pulls/1/merge"],
      ["api", "repos/o/r/issues/1/comments"],
      ["pr", "merge", "1"],
      ["pr", "comment", "1", "--body", "hi"],
      ["pr", "close", "1"],
      ["repo", "delete", "o/r"],
      ["issue", "create"],
    ])
      expect({ args, read: isRead(args) }).toEqual({ args, read: false });
  });

  it("refuses a write through the gh on PATH and runs nothing", () => {
    const cwd = mkdtempSync(join(dir, "refused-"));
    // In place of the real gh: touch would leave files named after the
    // arguments in the empty working directory if the stand-in ran it.
    const bin = ghOnPath(mkdtempSync(join(dir, "gh-")), {
      gh: "/usr/bin/touch",
      log: join(cwd, "log"),
    });
    const result = spawnSync(join(bin, "gh"), ["pr", "merge", "1"], {
      encoding: "utf8",
      cwd,
      env: { PATH: process.env.PATH },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "record: refused, not one of watch-pr's reads"
    );
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("names a GraphQL request by its operation and variables, not its document", () => {
    expect(
      requestName(graphql("query PrCheckRollup($owner: String!) {\n  a\n}"))
    ).toBe("graphql PrCheckRollup owner=o pr=1");
    expect(requestName(["pr", "checks", "1", "--repo", "o/r"])).toBe(
      "pr checks 1 --repo o/r"
    );
  });
});
