import { describe, expect, it } from "bun:test";
import {
  parseSuiteRead,
  readUnsettledSuites,
  unsettledSuiteChecks,
} from "./check-suites.ts";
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
