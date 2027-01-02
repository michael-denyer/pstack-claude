import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BETWEEN_JOBS_MS,
  betweenJobsCheck,
  parseSuiteRead,
  readUnsettledSuites,
  unsettledSuiteChecks,
} from "./check-suites.ts";
import { restWorkflowRun } from "./rest-fixtures.test-helper.ts";
import { parsePrNumber } from "./types.ts";
import { parseWorkflowRunPages } from "./workflow-runs.ts";

describe("check suites no check read shows", () => {
  const head = "a66c327af02be3cd643c1f0a163ee00967fbc6c0";
  const suite = (fields: Record<string, unknown> = {}) => ({
    head_sha: head,
    status: "completed",
    conclusion: "action_required",
    app: { slug: "github-actions", name: "GitHub Actions" },
    latest_check_runs_count: 0,
    ...fields,
  });
  const pages = (...suites: unknown[]) => [
    { total_count: suites.length, check_suites: suites },
  ];
  const checksOf = (...args: Parameters<typeof unsettledSuiteChecks>) =>
    unsettledSuiteChecks(...args).checks;

  it("reads an Actions suite waiting for approval as a failed check that names the approval", () => {
    expect(checksOf(pages(suite()), head, "no-checks")).toEqual([
      {
        kind: "failed",
        source: "check-suites",
        name: "GitHub Actions check suite",
        reportedState: "ACTION_REQUIRED",
        description: expect.stringContaining("maintainer approval"),
        link: "",
        workflow: "",
      },
    ]);
  });

  it("reads a failed suite as a failed check and an unfinished one as pending", () => {
    for (const conclusion of [
      "failure",
      "cancelled",
      "timed_out",
      "startup_failure",
      "stale",
    ])
      expect(
        checksOf(pages(suite({ conclusion })), head, "no-checks")
      ).toMatchObject([
        { kind: "failed", reportedState: conclusion.toUpperCase() },
      ]);
    for (const status of ["queued", "in_progress", "waiting", "requested"])
      expect(
        checksOf(pages(suite({ status, conclusion: null })), head, "no-checks")
      ).toMatchObject([
        { kind: "pending", reportedState: status.toUpperCase() },
      ]);
  });

  it("reads no check from no suites or suites that finished cleanly", () => {
    expect(checksOf(pages(), head, "no-checks")).toEqual([]);
    for (const conclusion of ["success", "neutral", "skipped"])
      expect(checksOf(pages(suite({ conclusion })), head, "no-checks")).toEqual(
        []
      );
  });

  it("ignores another app's queued suite with no runs, but not Actions'", () => {
    const idle = { status: "queued", conclusion: null };
    expect(
      checksOf(
        pages(suite({ ...idle, app: { slug: "claude", name: "Claude" } })),
        head,
        "no-checks"
      )
    ).toEqual([]);
    for (const fields of [
      { app: { slug: "github-actions" } },
      { app: null },
      { app: {} },
      { app: { slug: "claude" }, latest_check_runs_count: 1 },
      { app: { slug: "claude" }, latest_check_runs_count: undefined },
    ])
      expect(
        checksOf(pages(suite({ ...idle, ...fields })), head, "no-checks")
      ).toMatchObject([{ kind: "pending", name: "Unknown app check suite" }]);
  });

  it("counts an expected app's queued suite with no runs as pending in both reads, and lists the apps it did not count", () => {
    const azure = suite({
      status: "queued",
      conclusion: null,
      app: { slug: "azure-pipelines", name: "Azure Pipelines" },
    });
    for (const checksRead of ["no-checks", "reported"] as const) {
      expect(
        unsettledSuiteChecks(pages(azure), head, checksRead, [
          "azure-pipelines",
        ])
      ).toEqual({
        checks: [
          {
            kind: "pending",
            source: "check-suites",
            name: "Azure Pipelines check suite",
            reportedState: "QUEUED",
            description: "has not finished",
            link: "",
            workflow: "",
          },
        ],
        queuedWithoutRuns: [],
      });
      expect(unsettledSuiteChecks(pages(azure), head, checksRead)).toEqual({
        checks: [],
        queuedWithoutRuns: [
          { name: "Azure Pipelines", slug: "azure-pipelines" },
        ],
      });
    }
  });

  it("beside reported checks, counts only a suite with no runs that waits for approval or for Actions to start", () => {
    const reported = (fields: Record<string, unknown>) =>
      checksOf(pages(suite(fields)), head, "reported");
    expect(reported({})).toMatchObject([
      { kind: "failed", reportedState: "ACTION_REQUIRED" },
    ]);
    expect(reported({ status: "queued", conclusion: null })).toMatchObject([
      { kind: "pending", reportedState: "QUEUED" },
    ]);
    for (const fields of [
      { conclusion: "cancelled" },
      { conclusion: "failure" },
      { conclusion: "cancelled", latest_check_runs_count: 3 },
      { status: "in_progress", conclusion: null, latest_check_runs_count: 2 },
      {
        status: "in_progress",
        conclusion: null,
        app: { slug: "wip", name: "WIP" },
      },
      {
        app: { slug: "code-review-gate", name: "Gate App" },
        latest_check_runs_count: 1,
      },
    ])
      expect(reported(fields)).toEqual([]);
  });

  it("beside reported checks, lists an unfinished Actions suite with runs for its check runs to decide", () => {
    const running = (fields: Record<string, unknown>) =>
      parseSuiteRead(pages(suite({ id: 7, ...fields })), head, "reported")
        .runningActionsSuites;
    expect(
      running({
        status: "in_progress",
        conclusion: null,
        latest_check_runs_count: 2,
      })
    ).toEqual([{ id: 7, status: "in_progress" }]);
    expect(
      running({
        status: "QUEUED",
        conclusion: null,
        latest_check_runs_count: 1,
      })
    ).toEqual([{ id: 7, status: "queued" }]);
    for (const fields of [
      { conclusion: "success", latest_check_runs_count: 2 },
      { status: "in_progress", conclusion: null },
      { status: null, conclusion: null, latest_check_runs_count: 1 },
      {
        status: "in_progress",
        conclusion: null,
        latest_check_runs_count: 1,
        app: { slug: "external-ci", name: "External CI" },
      },
      {
        status: "in_progress",
        conclusion: null,
        latest_check_runs_count: 1,
        id: null,
      },
    ])
      expect(running(fields)).toEqual([]);
    expect(
      parseSuiteRead(
        pages(suite({ id: 7, status: "in_progress", conclusion: null })),
        head,
        "no-checks"
      ).runningActionsSuites
    ).toEqual([]);
  });

  it("finds a gated suite on a later page", () => {
    const twoPages = [
      ...pages(suite({ conclusion: "success" })),
      ...pages(suite()),
    ];
    expect(checksOf(twoPages, head, "no-checks")).toMatchObject([
      { kind: "failed", reportedState: "ACTION_REQUIRED" },
    ]);
  });

  it("requires a valid run count to decide whether reported checks cover a suite", () => {
    for (const count of [undefined, null, "0", -1, 0.5]) {
      expect(() =>
        checksOf(
          pages(suite({ latest_check_runs_count: count })),
          head,
          "reported"
        )
      ).toThrow(/latest_check_runs_count/);
    }
    const covered = suite({
      latest_check_runs_count: 1,
      status: null,
      conclusion: null,
    });
    expect(checksOf(pages(covered), head, "reported")).toEqual([]);
    expect(() => checksOf(pages(covered), head, "no-checks")).toThrow(
      /check suite.status/
    );
    expect(() =>
      checksOf(pages({ ...covered, head_sha: "other" }), head, "reported")
    ).toThrow(/must match the queried head/);
    expect(() =>
      checksOf(pages(suite({ conclusion: null })), head, "reported")
    ).toThrow(/conclusion of a completed suite/);
  });

  it("tells the reader which provider requires action", () => {
    for (const mode of ["reported", "no-checks"] as const) {
      const checks = checksOf(
        pages(suite({ app: { slug: "external-ci", name: "External CI" } })),
        head,
        mode
      );
      expect(checks).toMatchObject([
        {
          source: "check-suites",
          kind: "failed",
          reportedState: "ACTION_REQUIRED",
          description: expect.stringContaining(
            "review the check details for External CI"
          ),
        },
      ]);
    }
    expect(
      checksOf(pages(suite({ latest_check_runs_count: 2 })), head, "no-checks")
    ).toMatchObject([
      {
        description: expect.stringContaining(
          "review the check details for GitHub Actions"
        ),
      },
    ]);
  });

  it("fails closed on a response that cannot certify this head", () => {
    for (const [value, detail] of [
      [[], /check suite pages/],
      [[{ total_count: 1 }], /check_suites/],
      [
        pages(suite({ head_sha: "b".repeat(40) })),
        /must match the queried head/,
      ],
      [pages(suite({ conclusion: null })), /conclusion of a completed suite/],
    ] as const)
      expect(() => checksOf(value, head, "no-checks")).toThrow(detail);
  });
});

describe("a suite read whose workflow-run answer is malformed", () => {
  const head = "a66c327af02be3cd643c1f0a163ee00967fbc6c0";
  const now = Date.parse("2026-12-09T12:00:00Z");
  const app = { slug: "github-actions", name: "GitHub Actions" };
  const read = (suite: Record<string, unknown>, runsAnswer: unknown) =>
    readUnsettledSuites({
      slurp: async (path) =>
        path.includes("/check-runs")
          ? [
              {
                check_runs: [
                  { status: "queued", started_at: "2026-12-09T11:59:55Z" },
                ],
              },
            ]
          : [{ check_suites: [{ head_sha: head, app, ...suite }] }],
      workflowRunPages: async () => parseWorkflowRunPages(runsAnswer, head),
      now: () => now,
      context: { owner: "owner", repo: "repo", number: parsePrNumber(42) },
      head,
      checksRead: "reported",
      expectedApps: [],
    });

  it("fails the read of a running suite instead of leaving the runs out", async () => {
    const running = { id: 30, status: "queued", latest_check_runs_count: 1 };
    expect((await read(running, [{ workflow_runs: [] }])).checks).toMatchObject(
      [{ kind: "pending", reportedState: "QUEUED" }]
    );
    for (const answer of [null, [], [null], [{ workflow_runs: null }]])
      await expect(read(running, answer)).rejects.toMatchObject({
        failure: { kind: "missing-field", retryable: true },
      });
  });

  it("dates a startup-failed suite with no listed run by the reader's clock", async () => {
    const unlisted = (updated_at: string) =>
      read(
        {
          id: 30,
          status: "completed",
          conclusion: "startup_failure",
          latest_check_runs_count: 0,
          updated_at,
        },
        [{ workflow_runs: [] }]
      );
    // now is 12:00:00, so these sit on and just past the two-minute limit.
    await expect(unlisted("2026-12-09T11:58:00Z")).rejects.toMatchObject({
      failure: { kind: "missing-field", retryable: true },
    });
    expect((await unlisted("2026-12-09T11:57:59Z")).checks).toMatchObject([
      { kind: "failed", reportedState: "STARTUP_FAILURE" },
    ]);
  });

  it("names the runs when a startup-failed suite has no id either", async () => {
    const startupFailure = {
      id: null,
      status: "completed",
      conclusion: "startup_failure",
      latest_check_runs_count: 0,
    };
    const detailOf = (runsAnswer: unknown) =>
      read(startupFailure, runsAnswer).catch((error) => error.failure);
    expect(await detailOf([{ workflow_runs: [] }])).toMatchObject({
      detail: "invalid check suite.id: null",
      retryable: true,
    });
    expect(await detailOf([{ workflow_runs: null }])).toMatchObject({
      detail: "invalid workflow_runs: null",
      retryable: true,
    });
  });
});

describe("a superseded startup_failure beside other running suites", () => {
  const head = "a66c327af02be3cd643c1f0a163ee00967fbc6c0";
  const now = Date.parse("2026-12-09T12:00:00Z");
  const app = { slug: "github-actions", name: "GitHub Actions" };
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

  const readWith = (
    extraSuite: Record<string, unknown>,
    extraCheckRuns: readonly Record<string, unknown>[],
    extraWorkflowRun: Record<string, unknown>
  ) =>
    readUnsettledSuites({
      slurp: async (path) =>
        path.includes("/check-runs")
          ? [
              {
                total_count: extraCheckRuns.length,
                check_runs: extraCheckRuns,
              },
            ]
          : [
              {
                check_suites: [
                  {
                    id: 30,
                    head_sha: head,
                    app,
                    status: "completed",
                    conclusion: "startup_failure",
                    latest_check_runs_count: 0,
                    updated_at: ago(300),
                  },
                  {
                    id: 31,
                    head_sha: head,
                    app,
                    status: "completed",
                    conclusion: "success",
                    latest_check_runs_count: 1,
                    updated_at: ago(240),
                  },
                  { head_sha: head, app, ...extraSuite },
                ],
              },
            ],
      workflowRunPages: async () =>
        parseWorkflowRunPages(
          [
            {
              workflow_runs: [
                restWorkflowRun({
                  id: 10,
                  workflow_id: 20,
                  check_suite_id: 30,
                  head_sha: head,
                  conclusion: "startup_failure",
                  created_at: ago(300),
                  name: "CI",
                }),
                restWorkflowRun({
                  id: 11,
                  workflow_id: 20,
                  check_suite_id: 31,
                  head_sha: head,
                  conclusion: "success",
                  created_at: ago(240),
                  name: "CI",
                }),
                extraWorkflowRun,
              ],
            },
          ],
          head
        ),
      now: () => now,
      context: { owner: "owner", repo: "repo", number: parsePrNumber(42) },
      head,
      checksRead: "reported",
      expectedApps: [],
    });

  it("does not emit a pending Copilot workflow check", async () => {
    for (const status of ["queued", "in_progress"]) {
      const result = await readWith(
        {
          id: 32,
          status,
          conclusion: null,
          latest_check_runs_count: 1,
        },
        [{ status, completed_at: null, started_at: ago(5) }],
        restWorkflowRun({
          id: 12,
          workflow_id: 22,
          check_suite_id: 32,
          event: "dynamic",
          head_sha: head,
          status,
          conclusion: null,
          created_at: ago(5),
          name: "Copilot code review",
          path: "dynamic/agents/copilot-pull-request-reviewer",
        })
      );
      expect(result.checks).toEqual([]);
    }
  });

  it("does not re-promote an unrelated stuck suite while keeping a suite genuinely between jobs pending", async () => {
    const stuckResult = await readWith(
      {
        id: 33,
        status: "in_progress",
        conclusion: null,
        latest_check_runs_count: 2,
      },
      [
        {
          status: "completed",
          conclusion: "success",
          completed_at: ago(BETWEEN_JOBS_MS / 1000 + 1),
        },
      ],
      restWorkflowRun({
        id: 13,
        workflow_id: 23,
        check_suite_id: 33,
        head_sha: head,
        conclusion: null,
        created_at: ago(BETWEEN_JOBS_MS / 1000 + 60),
        name: "Unrelated CI",
        path: ".github/workflows/other.yml",
      })
    );
    expect(stuckResult.checks).toEqual([]);

    const betweenJobsResult = await readWith(
      {
        id: 34,
        status: "in_progress",
        conclusion: null,
        latest_check_runs_count: 2,
      },
      [{ status: "completed", conclusion: "success", completed_at: ago(5) }],
      restWorkflowRun({
        id: 14,
        workflow_id: 24,
        check_suite_id: 34,
        head_sha: head,
        conclusion: null,
        created_at: ago(60),
        name: "Unrelated CI",
        path: ".github/workflows/other.yml",
      })
    );
    expect(betweenJobsResult.checks).toMatchObject([
      {
        kind: "pending",
        source: "check-suites",
        reportedState: "IN_PROGRESS",
      },
    ]);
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
