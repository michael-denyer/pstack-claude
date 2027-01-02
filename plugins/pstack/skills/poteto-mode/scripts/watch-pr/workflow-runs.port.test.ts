import { describe, expect, it } from "bun:test";
import { parseSuiteRead } from "./check-suites.ts";
import { restWorkflowRun } from "./rest-fixtures.test-helper.ts";
import {
  compareRuns,
  parseWorkflowRunPages,
  resolveWorkflowRunChecks,
  UNLISTED_RUN_GRACE_MS,
  type RunOrderKey,
} from "./workflow-runs.ts";

const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 11, 9, 12, 0, seconds)).toISOString();

const run = (
  overrides: Partial<RunOrderKey> & { id: number }
): RunOrderKey => ({
  status: "completed",
  conclusion: "success",
  createdAt: at(0),
  runAttempt: 1,
  runStartedAt: null,
  updatedAt: null,
  ...overrides,
});

const ids = (runs: readonly RunOrderKey[]): number[] =>
  runs.toSorted(compareRuns).map((entry) => entry.id);

// Sorting is stable, so a comparator that calls two runs equal keeps their
// input order. The reversed input must sort the same way, or a case whose
// input is already in the expected order would pass on that alone.
const order = (runs: readonly RunOrderKey[]): number[] => {
  const sorted = ids(runs);
  expect(ids(runs.toReversed())).toEqual(sorted);
  return sorted;
};

const permutations = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
          (rest) => [item, ...rest]
        )
      );

it("orders first attempts by creation time, then by id within the same second", () => {
  // The earliest run has the highest id, so an id-only order would differ.
  expect(
    order([
      run({ id: 7, createdAt: at(5) }),
      run({ id: 9, createdAt: at(0) }),
      run({ id: 8, createdAt: at(0) }),
    ])
  ).toEqual([8, 9, 7]);
});

it("places a re-run where it started, not where its first attempt was created", () => {
  expect(
    order([
      run({ id: 2, createdAt: at(5) }),
      run({
        id: 1,
        createdAt: at(0),
        runAttempt: 2,
        runStartedAt: at(9),
      }),
    ])
  ).toEqual([2, 1]);
});

it("uses updated_at for a re-run only while run_started_at is null", () => {
  const later = run({ id: 2, createdAt: at(10) });
  expect(
    order([
      run({
        id: 1,
        runAttempt: 2,
        runStartedAt: at(2),
        updatedAt: at(30),
      }),
      later,
    ])
  ).toEqual([1, 2]);
  expect(
    order([
      run({ id: 3, runAttempt: 2, runStartedAt: null, updatedAt: at(30) }),
      later,
    ])
  ).toEqual([2, 3]);
});

it("never sorts a re-run before its own creation time", () => {
  const first = run({ id: 2, createdAt: at(5) });
  expect(
    order([
      first,
      run({ id: 1, createdAt: at(10), runAttempt: 2, runStartedAt: at(1) }),
    ])
  ).toEqual([2, 1]);
  expect(
    order([
      first,
      run({
        id: 1,
        createdAt: at(10),
        runAttempt: 2,
        runStartedAt: null,
        updatedAt: at(1),
      }),
    ])
  ).toEqual([2, 1]);
});

it("puts a live re-run after a same-second cancelled run, even with a lower id", () => {
  const cancelled = run({ id: 5, conclusion: "cancelled" });
  const rerun = run({
    id: 3,
    status: "in_progress",
    conclusion: null,
    runAttempt: 2,
    runStartedAt: at(0),
  });
  expect(order([rerun, cancelled])).toEqual([5, 3]);
});

it("does not treat a cancelled conclusion as a finished cancel unless the run completed", () => {
  const cancelled = run({ id: 5, conclusion: "cancelled" });
  const stillRunning = run({
    id: 3,
    status: "in_progress",
    conclusion: "cancelled",
    runAttempt: 2,
    runStartedAt: at(0),
  });
  expect(order([stillRunning, cancelled])).toEqual([5, 3]);
});

it("keeps a cancelled re-run beside first attempts, by id", () => {
  const cancelledRerun = run({
    id: 3,
    conclusion: "cancelled",
    runAttempt: 2,
    runStartedAt: at(0),
  });
  expect(order([run({ id: 5 }), cancelledRerun])).toEqual([3, 5]);
});

it("sorts same-second runs one way whatever order they arrive in", () => {
  const sameSecond = [
    run({ id: 5, conclusion: "cancelled" }),
    run({ id: 6 }),
    run({
      id: 3,
      status: "in_progress",
      conclusion: null,
      runAttempt: 2,
      runStartedAt: at(0),
    }),
    run({
      id: 4,
      conclusion: "cancelled",
      runAttempt: 2,
      runStartedAt: at(0),
    }),
  ];
  for (const arrival of permutations(sameSecond))
    expect(order(arrival)).toEqual([4, 5, 6, 3]);
});

describe("workflow runs identify current startup failures", () => {
  const head = "a66c327af02be3cd643c1f0a163ee00967fbc6c0";
  const run = (fields: Record<string, unknown> = {}) =>
    restWorkflowRun({
      id: 10,
      workflow_id: 20,
      check_suite_id: 30,
      head_sha: head,
      conclusion: "startup_failure",
      created_at: "2026-11-19T10:00:00Z",
      name: "CI",
      html_url: "https://github.com/owner/repo/actions/runs/10",
      ...fields,
    });
  const pages = (...runs: unknown[]) => [
    { total_count: runs.length, workflow_runs: runs },
  ];
  const suiteFinished = "2026-11-19T10:00:00Z";
  const suitePages = (
    count = 0,
    successors: Record<string, unknown>[] = []
  ) => [
    {
      total_count: 1 + successors.length,
      check_suites: [
        {
          id: 30,
          head_sha: head,
          status: "completed",
          conclusion: "startup_failure",
          app: { slug: "github-actions" },
          latest_check_runs_count: count,
          updated_at: suiteFinished,
        },
        ...successors,
      ],
    },
  ];
  const resolution = (
    workflowPages: unknown,
    suites: unknown,
    checksRead: "reported" | "no-checks",
    sinceFinished = 0
  ) =>
    resolveWorkflowRunChecks(
      parseWorkflowRunPages(workflowPages, head),
      parseSuiteRead(suites, head, checksRead),
      Date.parse(suiteFinished) + sinceFinished
    );
  const resolve = (
    workflowPages: unknown,
    suites: unknown,
    checksRead: "reported" | "no-checks" = "reported"
  ) => resolution(workflowPages, suites, checksRead).checks;

  it("blocks on a current startup failure beside reported checks", () => {
    expect(resolve(pages(run()), suitePages())).toMatchObject([
      {
        source: "check-suites",
        kind: "failed",
        name: "CI workflow",
        reportedState: "STARTUP_FAILURE",
        link: "https://github.com/owner/repo/actions/runs/10",
      },
    ]);
  });

  it("suppresses only a later success of the same workflow and event", () => {
    const older = run();
    const newerSuccess = run({
      id: 11,
      conclusion: "success",
      created_at: "2026-11-19T10:01:00Z",
    });
    for (const ordered of [
      [older, newerSuccess],
      [newerSuccess, older],
    ])
      expect(resolve(pages(...ordered), suitePages())).toEqual([]);
    const otherEvent = run({
      id: 11,
      event: "push",
      conclusion: "success",
      created_at: "2026-11-19T10:01:00Z",
    });
    for (const ordered of [
      [older, otherEvent],
      [otherEvent, older],
    ])
      expect(resolve(pages(...ordered), suitePages())).toMatchObject([
        { reportedState: "STARTUP_FAILURE" },
      ]);
  });

  it("preserves a current pending run", () => {
    expect(
      resolve(
        pages(run({ status: "in_progress", conclusion: null })),
        suitePages()
      )
    ).toMatchObject([{ kind: "pending", reportedState: "IN_PROGRESS" }]);
  });

  it("fails closed when workflow identity or status is absent", () => {
    expect(() =>
      resolve(pages(run({ workflow_id: undefined })), suitePages())
    ).toThrow(/workflow run.workflow_id/);
  });

  it("does not duplicate a workflow whose suite already has reported runs", () => {
    expect(
      resolve(pages(run({ conclusion: "success" })), suitePages(1))
    ).toEqual([]);
  });

  it("fails closed when the zero-run evidence is incomplete", () => {
    for (const checksRead of ["reported", "no-checks"] as const)
      expect(() =>
        resolve(pages(run()), suitePages(Number.NaN), checksRead)
      ).toThrow(/check suite.latest_check_runs_count/);
  });

  it("retries a failed zero-run suite with no listed run while the suite is new, then reports the suite", () => {
    for (const checksRead of ["reported", "no-checks"] as const)
      for (const workflowPages of [
        pages(),
        pages({ ...run(), check_suite_id: 999, conclusion: "success" }),
      ]) {
        const resolveAfter = (sinceFinished: number) =>
          resolution(workflowPages, suitePages(), checksRead, sinceFinished);
        expect(() => resolveAfter(UNLISTED_RUN_GRACE_MS)).toThrow(
          /workflow runs for failed check suite/
        );
        const settled = resolveAfter(UNLISTED_RUN_GRACE_MS + 1);
        expect(settled.checks).toEqual([
          {
            kind: "failed",
            source: "check-suites",
            name: "GitHub Actions check suite",
            reportedState: "STARTUP_FAILURE",
            description:
              "failed to start; GitHub does not list its workflow run, so a later run may have replaced it",
            link: "",
            workflow: "",
          },
        ]);
        expect(settled.ownedSuiteIds).toEqual(new Set([30]));
      }
  });

  it("still names the listed failed starts beside one with no listed run", () => {
    const listed = { ...suitePages()[0].check_suites[0], id: 31 };
    expect(
      resolution(
        pages(run({ check_suite_id: 31 })),
        suitePages(0, [listed]),
        "reported",
        UNLISTED_RUN_GRACE_MS + 1
      ).checks.map((check) => check.name)
    ).toEqual(["GitHub Actions check suite", "CI workflow"]);
  });

  it("fails closed when it cannot date a suite with no listed run", () => {
    for (const updated_at of [undefined, null, "yesterday"]) {
      const [page] = suitePages();
      const undated = [
        { ...page, check_suites: [{ ...page.check_suites[0], updated_at }] },
      ];
      expect(() => resolve(pages(), undated)).toThrow(/check suite.updated_at/);
    }
  });

  it("uses display title and path when the workflow name is null", () => {
    expect(
      resolve(
        pages(
          run({
            name: null,
            display_title: "Display title",
            conclusion: "STARTUP_FAILURE",
          })
        ),
        suitePages()
      )
    ).toMatchObject([{ name: "Display title workflow" }]);
    expect(
      resolve(
        pages(
          run({
            name: null,
            display_title: null,
            path: ".github/workflows/ci.yml",
          })
        ),
        suitePages()
      )
    ).toMatchObject([{ name: ".github/workflows/ci.yml workflow" }]);
  });

  it("normalizes REST case and ignores unrelated runs and suites", () => {
    expect(
      resolve(
        pages(
          run({
            status: "COMPLETED",
            conclusion: "STARTUP_FAILURE",
          }),
          run({
            id: 99,
            workflow_id: 99,
            check_suite_id: 999,
            status: "completed",
            conclusion: "success",
          })
        ),
        [
          {
            total_count: 2,
            check_suites: [
              {
                id: 30,
                head_sha: head,
                status: "COMPLETED",
                conclusion: "STARTUP_FAILURE",
                app: { slug: "GITHUB-ACTIONS" },
                latest_check_runs_count: 0,
              },
              {
                head_sha: head,
                status: "completed",
                conclusion: "failure",
                app: { slug: "third-party" },
                latest_check_runs_count: 0,
              },
            ],
          },
        ]
      )
    ).toMatchObject([{ reportedState: "STARTUP_FAILURE" }]);
  });

  it("fails closed on an unknown completed conclusion in an identified workflow", () => {
    expect(() =>
      resolve(pages(run({ conclusion: "new_future_state" })), suitePages())
    ).toThrow(/workflow run.conclusion/);
  });

  it("counts only startup_failure as a failure, leaving cancelled and other conclusions alone", () => {
    for (const conclusion of [
      "action_required",
      "neutral",
      "skipped",
      "cancelled",
      "failure",
      "timed_out",
      "stale",
    ])
      expect(resolve(pages(run({ conclusion })), suitePages())).toEqual([]);
  });

  // Replays grafana/grafana#138385 at 038471dc2a94b1d373bddf1995b9d06249728d49:
  // a cancel-in-progress workflow left a zero-run cancelled suite in the same
  // second as the passing run.
  it("ignores grafana-style zero-run cancelled suites beside a same-second green run", () => {
    const grafanaHead = "038471dc2a94b1d373bddf1995b9d06249728d49";
    const grafanaSuites = [
      {
        total_count: 3,
        check_suites: [
          {
            id: 101,
            head_sha: grafanaHead,
            status: "completed",
            conclusion: "cancelled",
            app: { slug: "github-actions", name: "GitHub Actions" },
            latest_check_runs_count: 1,
          },
          {
            id: 102,
            head_sha: grafanaHead,
            status: "completed",
            conclusion: "success",
            app: { slug: "github-actions", name: "GitHub Actions" },
            latest_check_runs_count: 1,
          },
          {
            id: 103,
            head_sha: grafanaHead,
            status: "completed",
            conclusion: "cancelled",
            app: { slug: "github-actions", name: "GitHub Actions" },
            latest_check_runs_count: 0,
          },
        ],
      },
    ];
    const parsed = parseSuiteRead(grafanaSuites, grafanaHead, "reported");
    expect(parsed.startupFailureSuites).toEqual([]);
    expect(parsed.entries).toEqual([]);

    // Even when workflow runs are queried for another workflow's startup_failure,
    // the cancelled zero-run workflow does not produce a false failure.
    const grafanaRuns = [
      {
        id: 44577615023,
        workflow_id: 500,
        check_suite_id: 103,
        event: "pull_request",
        head_sha: grafanaHead,
        status: "completed",
        conclusion: "cancelled",
        created_at: "2026-11-19T17:28:50Z",
        name: "Unified Storage Compatibility",
        html_url: "https://github.com/grafana/grafana/actions/runs/44577615023",
      },
      {
        id: 44577614969,
        workflow_id: 500,
        check_suite_id: 102,
        event: "pull_request",
        head_sha: grafanaHead,
        status: "completed",
        conclusion: "success",
        created_at: "2026-11-19T17:28:50Z",
        name: "Unified Storage Compatibility",
        html_url: "https://github.com/grafana/grafana/actions/runs/44577614969",
      },
      {
        id: 44577612080,
        workflow_id: 500,
        check_suite_id: 101,
        event: "pull_request",
        head_sha: grafanaHead,
        status: "completed",
        conclusion: "cancelled",
        created_at: "2026-11-19T17:28:49Z",
        name: "Unified Storage Compatibility",
        html_url: "https://github.com/grafana/grafana/actions/runs/44577612080",
      },
    ];
    expect(
      resolveWorkflowRunChecks(
        parseWorkflowRunPages(pages(...grafanaRuns), grafanaHead),
        parsed,
        Date.parse(suiteFinished)
      ).checks
    ).toEqual([]);
  });

  it("keeps a zero-run failure when a later same-identity run is neutral, skipped, or cancelled regardless of input order", () => {
    for (const conclusion of ["neutral", "skipped", "cancelled"]) {
      const older = run();
      const newer = run({
        id: 11,
        check_suite_id: 31,
        conclusion,
        created_at: "2026-11-19T10:01:00Z",
      });
      const suites = suitePages(0, [
        {
          id: 31,
          head_sha: head,
          status: "completed",
          conclusion,
          app: { slug: "github-actions" },
          latest_check_runs_count: 0,
        },
      ]);
      // Test both oldest-first and the GitHub API's newest-first ordering.
      for (const ordered of [
        [older, newer],
        [newer, older],
      ])
        expect(resolve(pages(...ordered), suites)).toMatchObject([
          { kind: "failed", reportedState: "STARTUP_FAILURE" },
        ]);
    }
  });

  it("keeps a completed null-start rerun startup_failure after an intervening success (#718)", () => {
    const rerunFailure = run({
      id: 10,
      check_suite_id: 30,
      created_at: "2026-11-19T10:00:00Z",
      run_attempt: 2,
      run_started_at: null,
      updated_at: "2026-11-19T10:05:00Z",
      status: "completed",
      conclusion: "startup_failure",
    });
    const interveningSuccess = run({
      id: 11,
      check_suite_id: 31,
      created_at: "2026-11-19T10:02:00Z",
      run_attempt: 1,
      run_started_at: "2026-11-19T10:02:01Z",
      status: "completed",
      conclusion: "success",
    });
    const suites = suitePages(0, [
      {
        id: 31,
        head_sha: head,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
        latest_check_runs_count: 1,
      },
    ]);
    expect(
      resolve(pages(interveningSuccess, rerunFailure), suites)
    ).toMatchObject([{ kind: "failed", reportedState: "STARTUP_FAILURE" }]);
  });

  it("reports a newer pending run and clears a newer success even when the successor suite count is nonzero", () => {
    const older = run();
    const newerPending = run({
      id: 11,
      check_suite_id: 31,
      status: "in_progress",
      conclusion: null,
      created_at: "2026-11-19T10:01:00Z",
    });
    const pendingSuites = suitePages(0, [
      {
        id: 31,
        head_sha: head,
        status: "in_progress",
        conclusion: null,
        app: { slug: "github-actions" },
        latest_check_runs_count: 2,
      },
    ]);
    for (const ordered of [
      [older, newerPending],
      [newerPending, older],
    ])
      expect(resolve(pages(...ordered), pendingSuites)).toMatchObject([
        { kind: "pending", reportedState: "IN_PROGRESS" },
      ]);

    const newerSuccess = run({
      id: 12,
      check_suite_id: 32,
      conclusion: "success",
      created_at: "2026-11-19T10:01:00Z",
    });
    const successSuites = suitePages(0, [
      {
        id: 32,
        head_sha: head,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
        latest_check_runs_count: 2,
      },
    ]);
    for (const ordered of [
      [older, newerSuccess],
      [newerSuccess, older],
    ])
      expect(resolve(pages(...ordered), successSuites)).toEqual([]);
  });

  it("lets a newer pending rerun supersede an older failure regardless of input order", () => {
    const older = run();
    const newer = run({
      id: 11,
      check_suite_id: 31,
      status: "in_progress",
      conclusion: null,
      created_at: "2026-11-19T10:01:00Z",
    });
    const suites = [
      {
        total_count: 2,
        check_suites: [
          {
            id: 30,
            head_sha: head,
            status: "completed",
            conclusion: "startup_failure",
            app: { slug: "github-actions" },
            latest_check_runs_count: 0,
          },
          {
            id: 31,
            head_sha: head,
            status: "in_progress",
            conclusion: null,
            app: { slug: "github-actions" },
            latest_check_runs_count: 0,
          },
        ],
      },
    ];
    for (const ordered of [
      [older, newer],
      [newer, older],
    ])
      expect(resolve(pages(...ordered), suites)).toMatchObject([
        { kind: "pending", reportedState: "IN_PROGRESS" },
      ]);
  });

  it("correlates pending and approval successors with non-completed suites", () => {
    expect(
      resolve(
        pages(
          run({
            id: 12,
            workflow_id: 22,
            check_suite_id: 32,
            status: "in_progress",
            conclusion: null,
            created_at: "2026-11-19T10:02:00Z",
          }),
          run({
            id: 11,
            workflow_id: 20,
            check_suite_id: 31,
            status: "in_progress",
            conclusion: null,
            created_at: "2026-11-19T10:01:00Z",
          }),
          run()
        ),
        suitePages(0, [
          {
            id: 31,
            head_sha: head,
            status: "in_progress",
            conclusion: null,
            app: { slug: "github-actions" },
            latest_check_runs_count: 0,
          },
          {
            id: 32,
            head_sha: head,
            status: "action_required",
            conclusion: "success",
            app: { slug: "github-actions" },
            latest_check_runs_count: 0,
          },
        ])
      )
    ).toMatchObject([
      { kind: "pending", reportedState: "IN_PROGRESS" },
      { kind: "pending", reportedState: "IN_PROGRESS" },
    ]);
  });

  it("ignores in-progress dynamic/agents workflows beside a superseded startup_failure", () => {
    const older = run();
    const newerSuccess = run({
      id: 11,
      check_suite_id: 31,
      conclusion: "success",
      created_at: "2026-11-19T10:01:00Z",
    });
    const copilot = run({
      id: 12,
      workflow_id: 22,
      check_suite_id: 32,
      event: "dynamic",
      status: "in_progress",
      conclusion: null,
      created_at: "2026-11-19T10:02:00Z",
      name: "Copilot code review",
      path: "dynamic/agents/copilot-pull-request-reviewer",
    });
    for (const runsCount of [0, 1]) {
      const suites = suitePages(0, [
        {
          id: 31,
          head_sha: head,
          status: "completed",
          conclusion: "success",
          app: { slug: "github-actions" },
          latest_check_runs_count: 1,
        },
        {
          id: 32,
          head_sha: head,
          status: "in_progress",
          conclusion: null,
          app: { slug: "github-actions" },
          latest_check_runs_count: runsCount,
        },
      ]);
      const resolved = resolution(
        pages(older, newerSuccess, copilot),
        suites,
        "reported"
      );
      expect(resolved.checks).toEqual([]);
      expect(resolved.ownedSuiteIds.has(32)).toBe(true);
    }
  });

  it("does not re-promote an unrelated in-progress workflow with reported check runs beside a superseded startup_failure", () => {
    const older = run();
    const newerSuccess = run({
      id: 11,
      check_suite_id: 31,
      conclusion: "success",
      created_at: "2026-11-19T10:01:00Z",
    });
    const unrelatedStuck = run({
      id: 12,
      workflow_id: 22,
      check_suite_id: 32,
      status: "in_progress",
      conclusion: null,
      created_at: "2026-11-19T10:02:00Z",
      name: "Unrelated CI",
      path: ".github/workflows/other.yml",
    });
    const suites = suitePages(0, [
      {
        id: 31,
        head_sha: head,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
        latest_check_runs_count: 1,
      },
      {
        id: 32,
        head_sha: head,
        status: "in_progress",
        conclusion: null,
        app: { slug: "github-actions" },
        latest_check_runs_count: 2,
      },
    ]);
    const resolved = resolution(
      pages(older, newerSuccess, unrelatedStuck),
      suites,
      "reported"
    );
    expect(resolved.checks).toEqual([]);
    expect(resolved.ownedSuiteIds.has(32)).toBe(false);
  });
});
