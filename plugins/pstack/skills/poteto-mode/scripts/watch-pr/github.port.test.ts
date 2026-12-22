import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BETWEEN_JOBS_MS, betweenJobsCheck } from "./check-suites.ts";
import { WatchDeadline } from "./deadline.ts";
import { fakeReader } from "./fakes.test-helper.ts";
import {
  ChecksUnavailable,
  PR_FACTS_QUERY,
  WatcherQueryError,
  discoverStack,
  mapRollupNode,
  orderStack,
  parseFastCheck,
  parsePullRequest,
  parseReviewThreadPage,
  resolveChecks,
  resolveContext,
  resolveReviewThreads,
  runJson,
} from "./github.ts";
import { restWorkflowRun } from "./rest-fixtures.test-helper.ts";
import { parsePrNumber, type PrContext } from "./types.ts";

const context = {
  owner: "owner",
  repo: "repo",
  number: parsePrNumber(42),
};

const numbers = (stack: readonly PrContext[]): number[] =>
  stack.map((pr) => Number(pr.number));

describe("checks fallback chain", () => {
  it("reads no checks when gh reports none and the head commit has no rollup", async () => {
    const reader = fakeReader({
      fastPath: { kind: "none-reported" },
      rollupPages: [{ kind: "no-rollup" }],
    });
    expect(await resolveChecks(reader, context)).toEqual({
      kind: "no-checks",
      checks: [],
    });
    expect(reader.calls).toEqual(["checksFastPath", "checkRollupPage:null"]);
  });

  it("fails closed when only one read says there are no checks", async () => {
    const oneSided = [
      {
        fastPath: { kind: "unusable", exitCode: 1, stderr: "HTTP 401" },
        rollupPages: [{ kind: "no-rollup" }],
      },
      {
        fastPath: { kind: "checks", checks: [] },
        rollupPages: [{ kind: "no-rollup" }],
      },
      {
        fastPath: { kind: "none-reported" },
        rollupPages: [{ kind: "contexts", checks: [], endCursor: null }],
      },
    ] as const;
    for (const options of oneSided)
      await expect(
        resolveChecks(fakeReader(options), context)
      ).rejects.toBeInstanceOf(ChecksUnavailable);
  });

  it("rejects a rollup cursor that does not advance instead of paging on", async () => {
    const stuck = { kind: "contexts", checks: [], endCursor: "same" } as const;
    const reader = fakeReader({
      fastPath: { kind: "checks", checks: [] },
      rollupPages: [
        stuck,
        stuck,
        { kind: "contexts", checks: [], endCursor: null },
      ],
    });
    await expect(resolveChecks(reader, context)).rejects.toMatchObject({
      failure: {
        kind: "missing-field",
        retryable: true,
        detail: expect.stringContaining("must advance"),
      },
    });
    expect(reader.calls).toEqual([
      "checksFastPath",
      "checkRollupPage:null",
      "checkRollupPage:same",
    ]);
  });

  it("rejects a rollup cursor that returns to an earlier page after moving on", async () => {
    const page = (endCursor: string | null) =>
      ({ kind: "contexts", checks: [], endCursor }) as const;
    const reader = fakeReader({
      fastPath: { kind: "checks", checks: [] },
      rollupPages: [page("a"), page("b"), page("a"), page(null)],
    });
    await expect(resolveChecks(reader, context)).rejects.toMatchObject({
      failure: {
        kind: "missing-field",
        detail: expect.stringContaining("must advance"),
      },
    });
    expect(reader.calls).toEqual([
      "checksFastPath",
      "checkRollupPage:null",
      "checkRollupPage:a",
      "checkRollupPage:b",
    ]);
  });

  it("propagates a failed rollup query instead of reading it as no checks", async () => {
    const reader = fakeReader({ fastPath: { kind: "none-reported" } });
    const failure = new WatcherQueryError({
      kind: "command-exit",
      retryable: true,
      code: 1,
      detail: "HTTP 502",
    });
    reader.checkRollupPage = async () => {
      throw failure;
    };
    await expect(resolveChecks(reader, context)).rejects.toBe(failure);
  });
});

describe("a workflow run between two of its jobs", () => {
  const now = Date.parse("2026-12-04T03:00:00Z");
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const runPages = (...runs: Record<string, unknown>[]) => [
    { total_count: runs.length, check_runs: runs },
  ];
  const done = (seconds: number) => ({
    status: "completed",
    conclusion: "success",
    completed_at: ago(seconds),
  });
  const running = { id: 9333, status: "in_progress" };

  it("keeps a suite pending while its newest run finished within the window", () => {
    expect(
      betweenJobsCheck(running, runPages(done(400), done(5)), now)
    ).toEqual({
      kind: "pending",
      source: "check-suites",
      name: "GitHub Actions check suite",
      reportedState: "IN_PROGRESS",
      description: "has not finished",
      link: "",
      workflow: "",
    });
    expect(
      betweenJobsCheck(running, runPages(done(BETWEEN_JOBS_MS / 1000)), now)
    ).toMatchObject({ kind: "pending" });
  });

  // GitHub can leave a suite unfinished for weeks after its last run, as on
  // grafana/grafana suite 107822784940.
  it("reads no check from a suite whose runs all finished long ago", () => {
    expect(
      betweenJobsCheck(running, runPages(done(BETWEEN_JOBS_MS / 1000 + 1)), now)
    ).toBeNull();
    expect(
      betweenJobsCheck(running, runPages(done(30 * 24 * 3600)), now)
    ).toBeNull();
    expect(betweenJobsCheck(running, runPages(), now)).toBeNull();
  });

  const started = (status: string, seconds: number) => ({
    status,
    completed_at: null,
    started_at: ago(seconds),
  });

  // In #634's race the next job is often created between the gh pr checks
  // read and the check-runs read.
  it("keeps a suite pending while its next job has just been created", () => {
    for (const status of ["queued", "in_progress", "QUEUED"])
      expect(
        betweenJobsCheck(running, runPages(done(5), started(status, 1)), now)
      ).toMatchObject({ kind: "pending" });
    expect(
      betweenJobsCheck(running, runPages(done(4000), started("queued", 1)), now)
    ).toMatchObject({ kind: "pending" });
    expect(
      betweenJobsCheck(
        running,
        runPages(done(4000), started("in_progress", 4000)),
        now
      )
    ).toBeNull();
  });

  // gh does not list Copilot's code review, a suite of one run. Once that run
  // has started, status cannot tell it from a workflow's single first job, so
  // a suite whose runs have all started and none finished is left out.
  it("reads no check from a suite whose only run is already in progress", () => {
    expect(
      betweenJobsCheck(running, runPages(started("in_progress", 1)), now)
    ).toBeNull();
  });

  // #649: a new run's first job can be created between the two reads. The
  // suite then has queued runs and no finished run. A queued run that started
  // before the window is not that race.
  it("keeps a suite pending when its only runs are queued inside the window", () => {
    for (const status of ["queued", "in_progress"])
      expect(
        betweenJobsCheck(
          { id: 9333, status },
          runPages(started("queued", 1)),
          now
        )
      ).toMatchObject({
        kind: "pending",
        reportedState: status.toUpperCase(),
      });
    expect(
      betweenJobsCheck(
        running,
        runPages(started("queued", BETWEEN_JOBS_MS / 1000)),
        now
      )
    ).toMatchObject({ kind: "pending" });
    expect(
      betweenJobsCheck(
        running,
        runPages(started("queued", BETWEEN_JOBS_MS / 1000 + 1)),
        now
      )
    ).toBeNull();
  });

  // The same race when a runner has already picked up one job of a first
  // stage, or when the first job waits on an environment or a concurrency
  // group. Only Actions sets waiting, pending and requested.
  it("keeps a suite pending while some run has not started and none finished", () => {
    for (const runs of [
      [started("in_progress", 2), started("queued", 1)],
      [started("queued", 1), started("in_progress", 2)],
    ])
      expect(betweenJobsCheck(running, runPages(...runs), now)).toMatchObject({
        kind: "pending",
      });
    for (const status of ["waiting", "pending", "requested"])
      expect(
        betweenJobsCheck(running, runPages(started(status, 1)), now)
      ).toMatchObject({ kind: "pending" });
  });

  it("fails closed on a check run it cannot date", () => {
    for (const run of [
      { status: null },
      { status: "completed", completed_at: null },
      { status: "completed", completed_at: "yesterday" },
      { status: "queued", started_at: null },
      { status: "in_progress", started_at: "soon" },
    ])
      expect(() => betweenJobsCheck(running, runPages(run), now)).toThrow(
        /check run/
      );
    expect(() => betweenJobsCheck(running, [{}], now)).toThrow(/check_runs/);
  });

  // The stand-in from #634: gh lists a passed job from finished run 332 and a
  // passed job from run 333, whose suite is still going. Each key of
  // suiteRuns adds an in_progress suite with runs, whose check-runs read
  // returns those pages, or fails when they are null. The head's workflow
  // runs list one run per key of paths, at that workflow path, so a suite
  // missing from paths has no workflow run.
  const readHead = (
    suiteRuns: Record<number, unknown>,
    paths: Record<number, string> = {}
  ) => {
    const directory = mkdtempSync(join(tmpdir(), "watch-pr-between-jobs-"));
    try {
      const head = "a66c327af02be3cd643c1f0a163ee00967fbc6c0";
      const suite = (
        id: number,
        status: string,
        conclusion: string | null
      ) => ({
        id,
        head_sha: head,
        status,
        conclusion,
        latest_check_runs_count: 1,
        app: { slug: "github-actions", name: "GitHub Actions" },
      });
      const job = (name: string, run: number) => ({
        name,
        state: "SUCCESS",
        bucket: "pass",
        description: "",
        workflow: "CI",
        link: `https://github.com/owner/repo/actions/runs/${run}/job/1`,
      });
      const reply = (name: string, value: unknown) =>
        writeFileSync(join(directory, name), JSON.stringify(value));
      reply("checks.json", [job("lint", 332), job("Detect changes", 333)]);
      const ids = Object.keys(suiteRuns).map(Number);
      reply("suites.json", [
        {
          total_count: ids.length + 1,
          check_suites: [
            suite(9332, "completed", "success"),
            ...ids.map((id) => suite(id, "in_progress", null)),
          ],
        },
      ]);
      const cases = ids.map((id) => {
        if (suiteRuns[id] === null)
          return `  *check-suites/${id}/check-runs*) echo "HTTP 502: Bad Gateway" >&2; exit 1 ;;`;
        reply(`runs-${id}.json`, suiteRuns[id]);
        return `  *check-suites/${id}/check-runs*) cat '${directory}/runs-${id}.json' ;;`;
      });
      const workflowRuns = Object.entries(paths).map(([id, path]) =>
        restWorkflowRun({
          id: Number(id) + 1000,
          workflow_id: Number(id) + 2000,
          check_suite_id: Number(id),
          event: path.startsWith("dynamic/") ? "dynamic" : "pull_request",
          head_sha: head,
          conclusion: null,
          created_at: ago(5),
          name: path,
          path,
        })
      );
      reply("workflow-runs.json", [
        { total_count: workflowRuns.length, workflow_runs: workflowRuns },
      ]);
      writeFileSync(
        join(directory, "gh"),
        `#!/bin/sh\ncase "$*" in\n  "pr checks"*) cat '${directory}/checks.json' ;;\n${cases.join("\n")}\n  *commits/${head}/check-suites*) cat '${directory}/suites.json' ;;\n  *actions/runs*head_sha=${head}*) cat '${directory}/workflow-runs.json' ;;\n  *) echo "unexpected gh $*" >&2; exit 2 ;;\nesac\n`,
        { mode: 0o755 }
      );
      const program = `import { GhGitHubReader } from ${JSON.stringify(import.meta.dir + "/github.ts")};
        import { WatchDeadline } from ${JSON.stringify(import.meta.dir + "/deadline.ts")};
        import { resolveHeadChecks } from ${JSON.stringify(import.meta.dir + "/head-checks.ts")};
        const reader = new GhGitHubReader(new WatchDeadline(0, Date.now), () => ${now});
        try {
          const read = await resolveHeadChecks(reader, { context: { owner: "owner", repo: "repo", number: 42 }, headRefOid: ${JSON.stringify(head)} });
          console.log(JSON.stringify(read.checks.map((check) => check.kind + " " + check.name)));
        } catch (error) {
          console.log(JSON.stringify(error.failure));
        }`;
      const child = spawnSync(process.execPath, ["-e", program], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, PATH: directory + ":" + process.env.PATH },
      });
      expect({ status: child.status, stderr: child.stderr }).toEqual({
        status: 0,
        stderr: "",
      });
      return JSON.parse(child.stdout);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  const passed = ["passed lint", "passed Detect changes"];
  const pending = [...passed, "pending GitHub Actions check suite"];

  it("keeps the head pending through the real reader while the next job is due", () => {
    expect(readHead({ 9333: runPages(done(5)) })).toEqual(pending);
  });

  it("keeps the head pending through the real reader once the next job is queued", () => {
    expect(readHead({ 9333: runPages(done(5), started("queued", 1)) })).toEqual(
      pending
    );
  });

  it("keeps the head pending through the real reader when a new run's first job is queued", () => {
    expect(readHead({ 9333: runPages(started("queued", 1)) })).toEqual(pending);
    expect(
      readHead(
        { 9333: runPages(started("queued", 1)) },
        { 9333: ".github/workflows/ci.yml" }
      )
    ).toEqual(pending);
  });

  // Copilot's code review is an Actions job that gh does not list. It is
  // created queued and started 4 to 6 s later on 8 grafana/grafana reviews
  // (2026-12-04). Its workflow path names it, as in cloud-reader.ts, which
  // keeps other dynamic workflows such as CodeQL default setup.
  it("reads the head clean through the real reader while Copilot's review is queued", () => {
    const copilot = "dynamic/agents/copilot-pull-request-reviewer";
    expect(
      readHead({ 9333: runPages(started("queued", 1)) }, { 9333: copilot })
    ).toEqual(passed);
    expect(
      readHead(
        { 9333: runPages(started("queued", 1)) },
        { 9333: "dynamic/github-code-scanning/codeql" }
      )
    ).toEqual(pending);
    expect(
      readHead(
        { 9333: runPages(started("queued", 1)), 9334: runPages(done(5)) },
        { 9333: copilot, 9334: ".github/workflows/ci.yml" }
      )
    ).toEqual(pending);
  });

  it("reads the head clean through the real reader once the suite is stuck", () => {
    expect(readHead({ 9333: runPages(done(30 * 24 * 3600)) })).toEqual(passed);
  });

  it("reads each unfinished suite, adding one pending check per suite between jobs", () => {
    expect(
      readHead({
        9333: runPages(done(30 * 24 * 3600)),
        9334: runPages(done(5)),
      })
    ).toEqual(pending);
    expect(
      readHead({ 9333: runPages(done(5)), 9334: runPages(done(5)) })
    ).toEqual([...pending, "pending GitHub Actions check suite"]);
  });

  it("fails the read with a retryable query failure when a check-runs read fails", () => {
    expect(readHead({ 9333: null })).toMatchObject({
      kind: "command-exit",
      retryable: true,
      code: 1,
    });
  });
});

it("reports a binary that cannot be spawned as a query failure that does not retry", async () => {
  await expect(
    runJson(
      ["/nonexistent/watch-pr-missing-gh", "pr", "view"],
      new WatchDeadline(0, () => 0)
    )
  ).rejects.toMatchObject({
    failure: {
      kind: "spawn-failed",
      retryable: false,
      detail: expect.stringContaining("ENOENT"),
    },
  });
});

// The check read can reach the workflow runs before any suite read, so their
// read names the gh upgrade as the suite read does.
it("asks for a newer gh when the workflow-run read meets one without --slurp", () => {
  const directory = mkdtempSync(join(tmpdir(), "watch-pr-old-gh-"));
  try {
    writeFileSync(
      join(directory, "gh"),
      "#!/bin/sh\necho 'unknown flag: --slurp' >&2\nexit 1\n",
      { mode: 0o755 }
    );
    const program = `import { GhGitHubReader } from ${JSON.stringify(import.meta.dir + "/github.ts")};
      import { WatchDeadline } from ${JSON.stringify(import.meta.dir + "/deadline.ts")};
      const reader = new GhGitHubReader(new WatchDeadline(0, Date.now));
      await reader.workflowRunPages({ owner: "owner", repo: "repo", number: 42 }, "head").catch((error) => console.log(JSON.stringify(error.failure)));`;
    const child = spawnSync(process.execPath, ["-e", program], {
      encoding: "utf8",
      timeout: 2000,
      env: { ...process.env, PATH: directory + ":" + process.env.PATH },
    });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toMatchObject({
      kind: "unsupported-gh",
      retryable: false,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("fast-path check mapping", () => {
  // gh's aggregate.go files every state it does not name into the pending
  // bucket, including completed conclusions.
  it("fails completed conclusions that gh buckets as pending", () => {
    for (const state of ["STARTUP_FAILURE", "STALE"]) {
      expect(
        parseFastCheck({ name: "ci", state, bucket: "pending" })
      ).toMatchObject({ kind: "failed", reportedState: state });
    }
  });

  it("keeps in-flight states pending", () => {
    for (const state of [
      "EXPECTED",
      "REQUESTED",
      "WAITING",
      "QUEUED",
      "PENDING",
      "IN_PROGRESS",
    ]) {
      expect(
        parseFastCheck({ name: "ci", state, bucket: "pending" })
      ).toMatchObject({ kind: "pending", reportedState: state });
    }
  });

  it("preserves CANCELLED only on GitHub Actions GraphQL CheckRun rollup nodes (#718)", () => {
    const detailsUrl =
      "https://github.com/grafana/grafana/actions/runs/48202091121/job/147956700246";
    expect(
      mapRollupNode({
        __typename: "CheckRun",
        name: "main",
        status: "COMPLETED",
        conclusion: "CANCELLED",
        detailsUrl,
        checkSuite: { app: { slug: "github-actions" } },
      })
    ).toMatchObject({
      kind: "failed",
      reportedState: "CANCELLED",
      link: detailsUrl,
    });
    for (const checkSuite of [
      undefined,
      null,
      { app: null },
      { app: { slug: "third-party-ci" } },
    ]) {
      expect(
        mapRollupNode({
          __typename: "CheckRun",
          name: "main",
          status: "COMPLETED",
          conclusion: "CANCELLED",
          detailsUrl,
          checkSuite,
        })
      ).toMatchObject({
        kind: "failed",
        reportedState: "FAILURE",
        link: detailsUrl,
      });
    }
  });
});

describe("closed enum parsing", () => {
  const rawPullRequest = {
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    headRefOid: "head",
    baseRef: { target: { oid: "base" } },
    headRefName: "feature",
    baseRefName: "main",
    state: "OPEN",
    mergedAt: null,
    isDraft: false,
  };

  it("uses the current base target when the scalar base OID is stale", () => {
    expect(
      parsePullRequest(
        {
          ...rawPullRequest,
          baseRefOid: "stale-base",
          baseRef: { target: { oid: "current-base" } },
        },
        context
      ).baseRefOid
    ).toBe("current-base");
  });

  it("queries the current base target with the other PR facts", () => {
    expect(PR_FACTS_QUERY).toContain("baseRef { target { oid } }");
    expect(PR_FACTS_QUERY).not.toContain("baseRefOid");
  });

  it("fails closed when the current base ref is null or missing", () => {
    const missingBaseRef = Object.fromEntries(
      Object.entries(rawPullRequest).filter(([key]) => key !== "baseRef")
    );
    for (const value of [{ ...rawPullRequest, baseRef: null }, missingBaseRef])
      expect(() => parsePullRequest(value, context)).toThrow(WatcherQueryError);
  });
});

describe("review thread pagination", () => {
  it("rejects a page that promises more pages without a cursor", () => {
    for (const endCursor of [null, ""]) {
      const response = {
        data: {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: true, endCursor },
                nodes: [],
              },
            },
          },
        },
      };
      expect(() => parseReviewThreadPage(response)).toThrow(WatcherQueryError);
    }
  });

  it("rejects a thread cursor that does not advance instead of paging on", async () => {
    const stuck = { threads: [], endCursor: "same" };
    const reader = fakeReader({
      threadPages: [stuck, stuck, { threads: [], endCursor: null }],
    });
    await expect(resolveReviewThreads(reader, context)).rejects.toMatchObject({
      failure: {
        kind: "missing-field",
        retryable: true,
        detail: expect.stringContaining(
          "reviewThreads.pageInfo.endCursor must advance"
        ),
      },
    });
    expect(reader.calls).toEqual([
      "reviewThreadPage:null",
      "reviewThreadPage:same",
    ]);
  });
});

describe("context and stack discovery", () => {
  it("refuses to pair the checkout's PR number with a different explicit repository", async () => {
    const reader = fakeReader({
      current: { owner: "acme", repo: "web", number: parsePrNumber(57) },
    });
    const resolved = resolveContext({
      reader,
      owner: "acme",
      repo: "api",
      pr: null,
    });
    await expect(resolved).rejects.toBeInstanceOf(WatcherQueryError);
    await expect(resolved).rejects.toMatchObject({
      failure: { retryable: false },
    });
  });

  it("accepts an explicit repository that matches the checkout's PR", async () => {
    const reader = fakeReader({
      current: { owner: "acme", repo: "web", number: parsePrNumber(57) },
    });
    expect(
      await resolveContext({ reader, owner: "ACME", repo: "Web", pr: null })
    ).toEqual({ owner: "ACME", repo: "Web", number: parsePrNumber(57) });
  });

  it("keeps a PR whose head is the default branch out of every stack", () => {
    const repo = { owner: "owner", repo: "repo" };
    const backport = parsePrNumber(2);
    const open = [
      {
        number: backport,
        headRepository: repo,
        headRefName: "main",
        baseRefName: "release",
      },
      {
        number: context.number,
        headRepository: repo,
        headRefName: "feature",
        baseRefName: "main",
      },
      {
        number: parsePrNumber(43),
        headRepository: repo,
        headRefName: "upstack",
        baseRefName: "feature",
      },
    ];
    expect(numbers(orderStack(context, "main", open))).toEqual([42, 43]);
    expect(
      numbers(orderStack({ ...context, number: backport }, "main", open))
    ).toEqual([2]);
  });

  it("keeps a PR that brings the default branch into a feature branch out of that feature's stack", () => {
    const repo = { owner: "owner", repo: "repo" };
    const sync = parsePrNumber(7);
    const open = [
      {
        number: context.number,
        headRepository: repo,
        headRefName: "feature",
        baseRefName: "main",
      },
      {
        number: sync,
        headRepository: repo,
        headRefName: "main",
        baseRefName: "feature",
      },
    ];
    expect(numbers(orderStack(context, "main", open))).toEqual([42]);
    expect(
      numbers(orderStack({ ...context, number: sync }, "main", open))
    ).toEqual([7]);
  });

  it("still stacks a fork PR whose head branch has the default branch's name", () => {
    const fork = parsePrNumber(50);
    const open = [
      {
        number: context.number,
        headRepository: { owner: "owner", repo: "repo" },
        headRefName: "feature",
        baseRefName: "main",
      },
      {
        number: fork,
        headRepository: { owner: "contributor", repo: "repo" },
        headRefName: "main",
        baseRefName: "feature",
      },
    ];
    expect(numbers(orderStack(context, "main", open))).toEqual([42, 50]);
    expect(
      numbers(orderStack({ ...context, number: fork }, "main", open))
    ).toEqual([42, 50]);
  });

  it("stops at the default branch when it is an integration branch with a release PR", () => {
    const repo = { owner: "owner", repo: "repo" };
    const open = [
      {
        number: parsePrNumber(500),
        headRepository: repo,
        headRefName: "develop",
        baseRefName: "main",
      },
      {
        number: parsePrNumber(612),
        headRepository: repo,
        headRefName: "feature/login",
        baseRefName: "develop",
      },
      {
        number: parsePrNumber(613),
        headRepository: repo,
        headRefName: "fix/typo",
        baseRefName: "develop",
      },
    ];
    expect(
      numbers(
        orderStack({ ...repo, number: parsePrNumber(612) }, "develop", open)
      )
    ).toEqual([612]);
    expect(
      numbers(
        orderStack({ ...repo, number: parsePrNumber(500) }, "develop", open)
      )
    ).toEqual([500]);
  });

  it("reads the default branch once while discovering a stack", async () => {
    const reader = fakeReader({ defaultBranch: "trunk" });
    expect(await discoverStack(reader, context)).toEqual([context]);
    expect(reader.calls).toEqual(["openPullRequests", "defaultBranch"]);
  });

  it("orders a discovered stack around the default branch the repository reports", async () => {
    const repo = { owner: "owner", repo: "repo" };
    const reader = fakeReader({
      defaultBranch: "develop",
      openPullRequests: [
        {
          number: parsePrNumber(500),
          headRepository: repo,
          headRefName: "develop",
          baseRefName: "main",
        },
        {
          number: context.number,
          headRepository: repo,
          headRefName: "feature",
          baseRefName: "develop",
        },
      ],
    });
    expect(numbers(await discoverStack(reader, context))).toEqual([42]);
  });

  it("refuses a full open-PR page, which may have cut the stack", async () => {
    const openPrs = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        number: parsePrNumber(index + 1),
        headRepository: { owner: "owner", repo: "repo" },
        headRefName: `branch-${index + 1}`,
        baseRefName: "main",
      }));
    await expect(
      discoverStack(fakeReader({ openPullRequests: openPrs(300) }), context)
    ).rejects.toMatchObject({ failure: { kind: "invalid-stack" } });
    expect(
      await discoverStack(
        fakeReader({ openPullRequests: openPrs(299) }),
        context
      )
    ).toEqual([context]);
  });
});
