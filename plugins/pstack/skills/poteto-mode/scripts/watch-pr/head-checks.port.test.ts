import { describe, expect, it } from "bun:test";
import { failedCheck, fakeReader, pendingCheck } from "./fakes.test-helper.ts";
import { parseFastCheck } from "./github.ts";
import { context } from "./policy.port.test-helper.ts";
import { classifyPr, readSnapshot } from "./policy.ts";
import type { Check, NonEmpty } from "./types.ts";

// grafana/grafana PR 139612 at 8c63a54b, read on 2026-12-03: gh pr checks
// listed a Bundle size job cancelled before its matrix expanded, so no job of
// the later, passing Bundle size run shares its name. Both runs are workflow
// 342766777 on pull_request.
describe("a cancelled check from a run a later run replaced", () => {
  const head = "8c63a54b5334bc97775bbfcfe858424434ff2d1f";
  const jobLink = (run: number, job: number) =>
    `https://github.com/grafana/grafana/actions/runs/${run}/job/${job}`;
  const cancelled = {
    kind: "failed",
    name: "Build ${{ matrix.target }} frontend",
    reportedState: "CANCELLED",
    description: "",
    link: jobLink(47100668579, 144370325863),
    workflow: "Bundle size",
  } as const;
  const rebuilt = {
    kind: "passed",
    name: "Build pr frontend",
    reportedState: "SUCCESS",
    description: "",
    link: jobLink(47139247402, 144371788751),
    workflow: "Bundle size",
  } as const;
  const run = (
    id: number,
    suite: number,
    createdAt: string,
    conclusion: string | null
  ) => ({
    id,
    workflow_id: 342766777,
    check_suite_id: suite,
    event: "pull_request",
    head_sha: head,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    created_at: createdAt,
    name: "Bundle size",
  });
  const first = run(
    47100668579,
    127381116871,
    "2026-12-03T11:56:06Z",
    "cancelled"
  );
  const second = run(
    47139247402,
    127486757905,
    "2026-12-03T15:29:54Z",
    "success"
  );
  const read = async (
    checks: readonly Check[],
    workflowRuns: readonly unknown[]
  ) => {
    const reader = fakeReader({
      facts: { headRefOid: head },
      fastPath: { kind: "checks", checks: checks as [Check, ...Check[]] },
      commitRollups: [{ oid: head, state: "SUCCESS" }],
      workflowRuns,
    });
    const snapshot = await readSnapshot({
      reader,
      context: context(40),
      pendingHistory: "include",
      allowDraft: false,
    });
    return { snapshot, calls: reader.calls };
  };

  it("drops it when a later run of the same workflow and event succeeded", async () => {
    const { snapshot, calls } = await read(
      [cancelled, rebuilt],
      [second, first]
    );
    expect(snapshot).toMatchObject({ ci: { kind: "ci-clean" } });
    expect(calls).toContain(`workflowRunPages:${head}`);
    expect(calls).toContain(`unsettledSuites:${head}:reported`);
  });

  it("drops it when a later run succeeded though its own run and another later run still go", async () => {
    const third = run(47139999999, 127486799999, "2026-12-03T16:00:00Z", null);
    const { snapshot } = await read(
      [cancelled, rebuilt],
      [third, second, { ...first, status: "in_progress", conclusion: null }]
    );
    expect(snapshot).toMatchObject({ ci: { kind: "ci-clean" } });
  });

  // gh lists only the jobs a run has started, so a running replacement can
  // show nothing but passes between one job and the next. The cancelled job
  // waits for it instead of dropping out.
  it("reads it as pending while the later run is still running", async () => {
    const running = {
      ...rebuilt,
      kind: "pending",
      reportedState: "IN_PROGRESS",
    } as const;
    for (const checks of [
      [cancelled, running],
      [cancelled, rebuilt],
    ]) {
      const { snapshot } = await read(checks, [
        { ...second, status: "in_progress", conclusion: null },
        first,
      ]);
      expect(snapshot).toMatchObject({ ci: { kind: "ci-pending" } });
      expect(snapshot.kind === "open" && snapshot.ci.pending).toContainEqual(
        expect.objectContaining({ kind: "pending", link: cancelled.link })
      );
    }
  });

  it("keeps it failed, and reads no runs, when another check failed", async () => {
    const failing = failedCheck();
    const { snapshot, calls } = await read(
      [cancelled, rebuilt, failing],
      [second, first]
    );
    expect(snapshot).toMatchObject({
      ci: { kind: "ci-failing", failed: [cancelled, failing] },
    });
    expect(calls.filter((call) => call.startsWith("workflowRunPages"))).toEqual(
      []
    );
  });

  it("keeps it failed when no later run replaced it", async () => {
    for (const runs of [
      [first],
      [{ ...second, conclusion: "cancelled" }, first],
      [{ ...second, event: "push" }, first],
    ])
      expect((await read([cancelled, rebuilt], runs)).snapshot).toMatchObject({
        ci: { kind: "ci-failing", failed: [cancelled] },
      });
  });

  it("keeps it failed when its run is not one of the head's runs", async () => {
    const { snapshot } = await read([cancelled, rebuilt], [second]);
    expect(snapshot).toMatchObject({
      ci: { kind: "ci-failing", failed: [cancelled] },
    });
  });

  it("keeps it failed, and reads no runs, when its link names no run", async () => {
    const unlinked = { ...cancelled, link: "" };
    const { snapshot, calls } = await read(
      [unlinked, rebuilt],
      [second, first]
    );
    expect(snapshot).toMatchObject({
      ci: { kind: "ci-failing", failed: [unlinked] },
    });
    expect(calls.filter((call) => call.startsWith("workflowRunPages"))).toEqual(
      []
    );
  });

  it("reads no runs when no check was cancelled", async () => {
    const { calls } = await read([rebuilt, failedCheck()], [second, first]);
    expect(calls.filter((call) => call.startsWith("workflowRunPages"))).toEqual(
      []
    );
  });
});

// grafana/grafana PR 139992 at 2f751f4b on 2026-12-09 (#681). PR Checks sets
// cancel-in-progress, so a re-trigger created run 48202094639 at 01:07:32Z,
// three seconds before job main (147956700246) of run 48202091121 completed
// cancelled at 01:07:35Z. The later run created its own main job
// (147956738491) in that same second. The runs and jobs come from the Actions
// API; the gh pr checks row, the cancelled main job alone, is reconstructed
// for a poll in that window, not recorded.
describe("a cancelled check a later, unfinished run follows", () => {
  const head = "2f751f4b358335fe3f1388f6763103635a3eedd0";
  const cancelled = parseFastCheck({
    name: "main",
    state: "CANCELLED",
    bucket: "cancel",
    description: "",
    link: "https://github.com/grafana/grafana/actions/runs/48202091121/job/147956700246",
    workflow: "PR Checks",
  });
  const run = (
    id: number,
    suite: number,
    createdAt: string,
    conclusion: string | null
  ) => ({
    id,
    workflow_id: 16241122,
    check_suite_id: suite,
    event: "pull_request",
    head_sha: head,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    created_at: createdAt,
    name: "PR Checks",
  });
  const cancelledRun = run(
    48202091121,
    130306502704,
    "2026-12-09T01:07:30Z",
    "cancelled"
  );
  const follower = run(48202094639, 130306512615, "2026-12-09T01:07:32Z", null);
  const read = (
    workflowRuns: readonly unknown[],
    checks: NonEmpty<Check> = [cancelled]
  ) =>
    readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: { kind: "checks", checks },
        commitRollups: [{ oid: head, state: "PENDING" }],
        workflowRuns,
      }),
      context: context(139992),
      pendingHistory: "include",
      allowDraft: false,
    });

  it("waits while the later run has not reported the job", async () => {
    const snapshot = await read([follower, cancelledRun]);
    expect(snapshot).toMatchObject({
      ci: { kind: "ci-pending", pending: [{ kind: "pending", name: "main" }] },
    });
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "waiting",
      reason: { kind: "pending-checks" },
    });
  });

  // As when someone cancelled the run by hand.
  it("fails a cancelled check nothing follows while another check runs", async () => {
    const other = pendingCheck();
    const snapshot = await read([cancelledRun], [cancelled, other]);
    expect(snapshot).toMatchObject({
      ci: { kind: "ci-failing", failed: [cancelled], pending: [other] },
    });
  });
});

// michael-denyer/pstack-claude PR 717 at 2a83935e, polled at 01:56:04.374Z
// on 2026-12-09 (#681). Reopening the PR created CI run 48208922978 at
// 01:56:01Z, and cancel-in-progress cancelled 9 jobs of run 48208841416 in
// that second. The poll at 01:56:04.4Z did not list the new run, and the poll
// at 01:56:07.1Z did. Run 48208841416 stayed in progress until 01:56:18Z, and
// the new run created its jobs in that second. The checks and runs are the
// poll's recorded answers; each run's check_suite_id and head_sha were read
// from the Actions API after.
describe("a cancelled check whose own run is still cancelling", () => {
  const head = "2a83935eb1394d8b6af224840bde23fdeab63cc9";
  const bucketOf = {
    QUEUED: "pending",
    IN_PROGRESS: "pending",
    SUCCESS: "pass",
    CANCELLED: "cancel",
  } as const;
  const checks = (
    [
      ["Gitleaks", "QUEUED", "Secret scan", 48208923075, 147979837351],
      [
        "OSV vulnerability scan",
        "QUEUED",
        "Security",
        48208923213,
        147979837958,
      ],
      [
        "Workflow static analysis",
        "QUEUED",
        "Security",
        48208923213,
        147979838284,
      ],
      [
        "Dependency review",
        "QUEUED",
        "Dependency review",
        48208923030,
        147979837312,
      ],
      ["Analyze (actions)", "IN_PROGRESS", "CodeQL", 48208840139, 147979565466],
      ["Vendored bun tooling", "IN_PROGRESS", "CI", 48208841416, 147979565108],
      ["macOS worktree audit", "IN_PROGRESS", "CI", 48208841416, 147979565132],
      ["Pi extension types", "IN_PROGRESS", "CI", 48208841416, 147979565079],
      [
        "Statechart scripts (corpus, other names)",
        "IN_PROGRESS",
        "CI",
        48208841416,
        147979565170,
      ],
      ["Markdown links", "SUCCESS", "CI", 48208841416, 147979565050],
      ["Fork registry", "SUCCESS", "CI", 48208841416, 147979565002],
      ["Windows session hooks", "IN_PROGRESS", "CI", 48208841416, 147979565009],
      [
        "Windows worktree audit",
        "IN_PROGRESS",
        "CI",
        48208841416,
        147979564999,
      ],
      [
        "Windows open-pstack installer",
        "IN_PROGRESS",
        "CI",
        48208841416,
        147979564689,
      ],
      ["Skills-only install", "SUCCESS", "CI", 48208841416, 147979565062],
      ["Python scripts", "SUCCESS", "CI", 48208841416, 147979565041],
      [
        "HOL Plugin Scanner",
        "IN_PROGRESS",
        "HOL Plugin Scanner",
        48208841524,
        147979564211,
      ],
      ["Markdown lint", "SUCCESS", "CI", 48208841416, 147979565115],
      [
        "Statechart scripts (corpus, A to L)",
        "IN_PROGRESS",
        "CI",
        48208841416,
        147979564915,
      ],
      [
        "Generated files current",
        "IN_PROGRESS",
        "CI",
        48208841416,
        147979564944,
      ],
      ["Workflow lint", "SUCCESS", "CI", 48208841416, 147979565088],
      ["Analyze (java-kotlin)", "QUEUED", "CodeQL", 48208840139, 147979566009],
      [
        "Statechart scripts (rest)",
        "CANCELLED",
        "CI",
        48208841416,
        147979565144,
      ],
      ["Statechart on Windows", "CANCELLED", "CI", 48208841416, 147979565139],
      ["Shell scripts", "CANCELLED", "CI", 48208841416, 147979565353],
      [
        "Statechart scripts (tlc-out)",
        "CANCELLED",
        "CI",
        48208841416,
        147979565328,
      ],
      [
        "Statechart scripts (differential)",
        "CANCELLED",
        "CI",
        48208841416,
        147979565247,
      ],
      [
        "Statechart & JS static checks",
        "CANCELLED",
        "CI",
        48208841416,
        147979565431,
      ],
      ["Analyze (python)", "QUEUED", "CodeQL", 48208840139, 147979565988],
      [
        "Analyze (javascript-typescript)",
        "QUEUED",
        "CodeQL",
        48208840139,
        147979565840,
      ],
      [
        "Installer on Node 20 floor",
        "CANCELLED",
        "CI",
        48208841416,
        147979565312,
      ],
      [
        "Statechart live Lean corpus",
        "CANCELLED",
        "CI",
        48208841416,
        147979565405,
      ],
      ["TLA+ PiScheduler model", "CANCELLED", "CI", 48208841416, 147979565239],
    ] as const
  ).map(([name, state, workflow, runId, jobId]) =>
    parseFastCheck({
      name,
      state,
      bucket: bucketOf[state],
      description: "",
      link: `https://github.com/michael-denyer/pstack-claude/actions/runs/${runId}/job/${jobId}`,
      workflow,
    })
  ) as [Check, ...Check[]];
  const run = (
    id: number,
    workflowId: number,
    suite: number,
    event: string,
    status: string,
    conclusion: string | null,
    createdAt: string,
    name: string
  ) => ({
    id,
    workflow_id: workflowId,
    check_suite_id: suite,
    event,
    head_sha: head,
    status,
    conclusion,
    created_at: createdAt,
    name,
  });
  const runs = [
    run(
      48208923030,
      428873106,
      130324065547,
      "pull_request",
      "queued",
      null,
      "2026-12-09T01:56:01Z",
      "Dependency review"
    ),
    run(
      48208923075,
      431528060,
      130324065660,
      "pull_request",
      "queued",
      null,
      "2026-12-09T01:56:01Z",
      "Secret scan"
    ),
    run(
      48208923004,
      410681577,
      130324065472,
      "pull_request",
      "queued",
      null,
      "2026-12-09T01:56:01Z",
      "HOL Plugin Scanner"
    ),
    run(
      48208841524,
      410681577,
      130323850833,
      "pull_request",
      "completed",
      "cancelled",
      "2026-12-09T01:55:24Z",
      "HOL Plugin Scanner"
    ),
    run(
      48208841416,
      343318762,
      130323850572,
      "pull_request",
      "in_progress",
      null,
      "2026-12-09T01:55:24Z",
      "CI"
    ),
    run(
      48208840139,
      428998115,
      130323846840,
      "dynamic",
      "queued",
      null,
      "2026-12-09T01:55:23Z",
      "PR #717"
    ),
    run(
      48208841297,
      428873106,
      130323850256,
      "pull_request",
      "completed",
      "success",
      "2026-12-09T01:55:23Z",
      "Dependency review"
    ),
    run(
      48208841215,
      431528060,
      130323850058,
      "pull_request",
      "completed",
      "success",
      "2026-12-09T01:55:23Z",
      "Secret scan"
    ),
    run(
      48208841299,
      343318763,
      130323850254,
      "pull_request",
      "completed",
      "success",
      "2026-12-09T01:55:23Z",
      "Security"
    ),
  ];
  const cancelling = 48208841416;
  const read = (workflowRuns: readonly unknown[]) =>
    readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
        fastPath: { kind: "checks", checks },
        commitRollups: [{ oid: head, state: "PENDING" }],
        workflowRuns,
      }),
      context: context(717),
      pendingHistory: "include",
      allowDraft: false,
    });
  const cancelled = checks.filter(
    (check) => check.reportedState === "CANCELLED"
  );

  it("waits while the cancelled run has not finished", async () => {
    const snapshot = await read(runs);
    expect(snapshot).toMatchObject({ ci: { kind: "ci-pending" } });
    expect(snapshot.kind === "open" && snapshot.ci.pending).toEqual(
      expect.arrayContaining(
        cancelled.map((check) =>
          expect.objectContaining({ kind: "pending", link: check.link })
        )
      )
    );
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "waiting",
      reason: { kind: "pending-checks" },
    });
  });

  it("fails the cancelled checks once their run finishes with no later run listed", async () => {
    const snapshot = await read(
      runs.map((entry) =>
        entry.id === cancelling
          ? { ...entry, status: "completed", conclusion: "cancelled" }
          : entry
      )
    );
    expect(snapshot).toMatchObject({
      ci: { kind: "ci-failing", failed: cancelled },
    });
  });
});
