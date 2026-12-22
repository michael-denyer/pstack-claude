import { describe, expect, it } from "bun:test";
import { CANCEL_CONFIRM_SECONDS, cancelConfirmer } from "./cancel-confirm.ts";
import { fakeReader, passingCheck, pendingCheck } from "./fakes.test-helper.ts";
import { mapRollupNode, parseFastCheck } from "./github.ts";
import {
  context,
  dependencies,
  kinds,
  options,
  ticking,
} from "./policy.port.test-helper.ts";
import { readSnapshot, runQueued, runSimple } from "./policy.ts";
import { headRuns, restWorkflowRun } from "./rest-fixtures.test-helper.ts";
import type { GitHubReader, ProgressVerdict, SuiteCheck } from "./types.ts";

// Issue #718: remaining cancel-in-progress edge cases beyond #717.
describe("cancel-in-progress edge cases (#718)", () => {
  const head = "2f751f4b358335fe3f1388f6763103635a3eedd0";
  const jobLink = (runId: number, jobId = 147956700246) =>
    `https://github.com/grafana/grafana/actions/runs/${runId}/job/${jobId}`;
  const cancelledCheck = (runId: number, name = "main") =>
    parseFastCheck({
      name,
      state: "CANCELLED",
      bucket: "cancel",
      description: "",
      link: jobLink(runId),
      workflow: "PR Checks",
    });
  const workflowRun = (
    overrides: Partial<Record<string, unknown>> & {
      id: number;
      created_at: string;
    }
  ) =>
    restWorkflowRun({
      workflow_id: 16241122,
      check_suite_id: overrides.id + 1000,
      head_sha: head,
      conclusion: "cancelled",
      name: "PR Checks",
      ...overrides,
    });

  // Case 1: actions/runs listing lags behind the newly created replacement run.
  it("holds an unfollowed cancelled run pending across polls until CANCEL_CONFIRM_SECONDS elapses", async () => {
    const cancelled = cancelledCheck(48202091121);
    const alone = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const reader = fakeReader({
      facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
      fastPath: { kind: "checks", checks: [cancelled] },
      commitRollups: [{ oid: head, state: "FAILURE" }],
      workflowRuns: [alone],
    });
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(reader, clock, emitted),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 10 },
    });
    expect(kinds(emitted)).toEqual([
      "WAITING:pending-checks",
      "WAITING:pending-checks",
    ]);
    expect(clock.now()).toBe(20);
    expect(verdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 4,
      blocker: {
        kind: "failing-checks",
        ci: { kind: "ci-failing", failed: [cancelled] },
      },
    });
  });

  it("recovers when the replacement run appears on the next poll during confirmation", async () => {
    const cancelled = cancelledCheck(48202091121);
    const alone = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const followerDone = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "completed",
      conclusion: "success",
    });
    let poll = 0;
    const base = fakeReader({
      facts: { headRefOid: head },
      commitRollups: [{ oid: head, state: "SUCCESS" }],
    });
    const reader: GitHubReader = {
      ...base,
      async checksFastPath() {
        poll += 1;
        return poll === 1
          ? { kind: "checks", checks: [cancelled] }
          : { kind: "checks", checks: [cancelled, passingCheck("main")] };
      },
      async workflowRunPages() {
        return headRuns(head, poll === 1 ? [alone] : [followerDone, alone]);
      },
    };
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(reader, clock, emitted),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 10 },
    });
    expect(kinds(emitted)).toEqual(["WAITING:pending-checks"]);
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  it("reports an unfollowed cancel immediately in --status-only mode", async () => {
    const cancelled = cancelledCheck(48202091121);
    const alone = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const reader = fakeReader({
      facts: { headRefOid: head },
      fastPath: { kind: "checks", checks: [cancelled] },
      commitRollups: [{ oid: head, state: "FAILURE" }],
      workflowRuns: [alone],
    });
    const verdict = await runSimple({
      dependencies: dependencies(reader, ticking(), []),
      contexts: [context(718)],
      mode: "single",
      statusOnly: true,
      options,
    });
    expect(verdict).toMatchObject({
      kind: "STATUS",
      rows: [{ kind: "open", ci: { kind: "ci-failing", failed: [cancelled] } }],
    });
  });

  it("holds an unfollowed cancel across polls in queued-stack mode too", async () => {
    const cancelled = cancelledCheck(48202091121);
    const alone = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const reader = fakeReader({
      facts: { headRefOid: head },
      fastPath: { kind: "checks", checks: [cancelled] },
      commitRollups: [{ oid: head, state: "FAILURE" }],
      workflowRuns: [alone],
    });
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runQueued({
      dependencies: dependencies(reader, clock, emitted),
      contexts: [context(718)],
      options: { ...options, interval: CANCEL_CONFIRM_SECONDS },
    });
    expect(kinds(emitted)).toContain("WAITING:pending-checks");
    expect(verdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 4,
      blocker: { kind: "failing-checks" },
    });
  });

  it("tracks cancel confirmation per run attempt, clears runs when followed, and resets when the head changes", () => {
    let now = 0;
    const confirm = cancelConfirmer({ now: () => now });
    const pr = context(718);
    const headA = { context: pr, headRefOid: "head-a" };
    const headB = { context: pr, headRefOid: "head-b" };
    expect(confirm.isConfirmed(headA, "unfollowed:100:1")).toBe(false);
    confirm.observe(headA, new Set(["unfollowed:100:1"]));
    now = CANCEL_CONFIRM_SECONDS;
    expect(confirm.isConfirmed(headA, "unfollowed:100:1")).toBe(true);
    // A second attempt of the same run ID starts its own window.
    expect(confirm.isConfirmed(headA, "unfollowed:100:2")).toBe(false);
    confirm.observe(headA, new Set(["unfollowed:100:1", "unfollowed:100:2"]));
    // Once attempt 1 is no longer active, its timer resets.
    confirm.observe(headA, new Set(["unfollowed:100:2"]));
    expect(confirm.isConfirmed(headA, "unfollowed:100:1")).toBe(false);
    // Moving to a new head with no active cancels resets prior entries too.
    confirm.observe(headB, new Set());
    now = CANCEL_CONFIRM_SECONDS * 2;
    expect(confirm.isConfirmed(headA, "unfollowed:100:2")).toBe(false);
  });

  it("gives a newly cancelled second attempt of the same run ID its own confirmation window", async () => {
    const cancelled = cancelledCheck(100);
    const attempt1 = workflowRun({
      id: 100,
      created_at: "2026-12-09T01:00:00Z",
      run_attempt: 1,
      status: "completed",
      conclusion: "cancelled",
    });
    const attempt2 = workflowRun({
      id: 100,
      created_at: "2026-12-09T01:00:00Z",
      run_attempt: 2,
      run_started_at: "2026-12-09T01:01:00Z",
      status: "completed",
      conclusion: "cancelled",
    });
    const followerPassed = workflowRun({
      id: 200,
      created_at: "2026-12-09T01:01:02Z",
      status: "completed",
      conclusion: "success",
    });
    let poll = 0;
    const base = fakeReader({
      facts: { headRefOid: head },
      commitRollups: [{ oid: head, state: "SUCCESS" }],
    });
    // Poll 1 (t=0): attempt 1 unfollowed -> held pending.
    // Poll 2 (t=60): attempt 2 just cancelled before follower lists -> MUST still wait!
    // Poll 3 (t=120): follower appears and passed -> READY.
    const reader: GitHubReader = {
      ...base,
      async checksFastPath() {
        poll += 1;
        return poll <= 2
          ? { kind: "checks", checks: [cancelled] }
          : { kind: "checks", checks: [cancelled, passingCheck("main")] };
      },
      async workflowRunPages() {
        if (poll === 1) return headRuns(head, [attempt1]);
        if (poll === 2) return headRuns(head, [attempt2]);
        return headRuns(head, [followerPassed, attempt2]);
      },
    };
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(reader, clock, emitted),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 60 },
    });
    expect(kinds(emitted)).toEqual([
      "WAITING:pending-checks",
      "WAITING:pending-checks",
    ]);
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  it("does not spend the cancel confirmation window on a snapshot-changed retry", async () => {
    const cancelled = cancelledCheck(48202091121);
    const alone = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    let reads = 0;
    const base = fakeReader({
      facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
      fastPath: { kind: "checks", checks: [cancelled] },
      commitRollups: [{ oid: head, state: "FAILURE" }],
      workflowRuns: [alone],
    });
    // Poll 1 throws snapshot-changed (facts mutate between reads 1 and 2).
    // Poll 2 at t=60 is the first accepted snapshot and must still wait.
    const reader: GitHubReader = {
      ...base,
      async pullRequest(requested) {
        reads += 1;
        const facts = await base.pullRequest(requested);
        return reads === 2 ? { ...facts, isDraft: true } : facts;
      },
    };
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(reader, clock, emitted),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 60 },
    });
    expect(kinds(emitted)).toEqual(["RETRY", "WAITING:pending-checks"]);
    expect(verdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 4,
      blocker: {
        kind: "failing-checks",
        ci: { kind: "ci-failing", failed: [cancelled] },
      },
    });
  });

  it("holds replaced checks pending when every listed check was replaced before new jobs appear", async () => {
    const cancelled = cancelledCheck(48202091121);
    const cancelledRun = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const followerPassed = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "completed",
      conclusion: "success",
    });
    const snap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: { kind: "checks", checks: [cancelled] },
        commitRollups: [{ oid: head, state: "SUCCESS" }],
        workflowRuns: [followerPassed, cancelledRun],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(snap).toMatchObject({
      ci: {
        kind: "ci-pending",
        pending: [
          {
            kind: "pending",
            name: "main",
            description:
              "cancelled check replaced by a newer run not yet listed",
          },
        ],
      },
    });
  });

  it("surfaces a zero-job startup_failure replacement immediately in both single and queued modes", async () => {
    const cancelled = cancelledCheck(48202091121);
    const cancelledRun = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const failedReplacement = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "completed",
      conclusion: "startup_failure",
    });
    const suiteFailure = {
      kind: "failed",
      source: "check-suites",
      name: "PR Checks workflow",
      reportedState: "STARTUP_FAILURE",
      description: "concluded startup_failure",
      link: "",
      workflow: "PR Checks",
    } as const;
    const makeReader = () =>
      fakeReader({
        facts: { headRefOid: head },
        fastPath: { kind: "checks", checks: [cancelled] },
        commitRollups: [{ oid: head, state: "FAILURE" }],
        workflowRuns: [failedReplacement, cancelledRun],
        unsettledSuites: [suiteFailure],
      });
    const singleVerdict = await runSimple({
      dependencies: dependencies(makeReader(), ticking(), []),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options,
    });
    expect(singleVerdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 4,
      blocker: {
        kind: "failing-checks",
        ci: { kind: "ci-failing", failed: [suiteFailure] },
      },
    });
    const queuedVerdict = await runQueued({
      dependencies: dependencies(makeReader(), ticking(), []),
      contexts: [context(718)],
      options,
    });
    expect(queuedVerdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 4,
      blocker: {
        kind: "failing-checks",
        ci: { kind: "ci-failing", failed: [suiteFailure] },
      },
    });
  });

  it("confirms a lagging BLOCKED + FAILURE rollup across polls when a replaced cancel was dropped beside an unrelated pass", async () => {
    const cancelled = cancelledCheck(48202091121);
    const cancelledRun = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const followerPassed = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "completed",
      conclusion: "success",
    });
    // Recovers to READY when the rollup catches up on poll 2.
    let factReads = 0;
    let rollupPoll = 0;
    const base = fakeReader({
      facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
      fastPath: {
        kind: "checks",
        checks: [cancelled, passingCheck("unrelated")],
      },
      workflowRuns: [followerPassed, cancelledRun],
    });
    const recoveringReader: GitHubReader = {
      ...base,
      async pullRequest(requested) {
        factReads += 1;
        const facts = await base.pullRequest(requested);
        return factReads > 2 ? { ...facts, mergeStateStatus: "CLEAN" } : facts;
      },
      async commitRollups() {
        rollupPoll += 1;
        return [{ oid: head, state: rollupPoll === 1 ? "FAILURE" : "SUCCESS" }];
      },
    };
    const emitted: ProgressVerdict[] = [];
    const recovered = await runSimple({
      dependencies: dependencies(recoveringReader, ticking(), emitted),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 10 },
    });
    expect(kinds(emitted)).toEqual(["WAITING:pending-checks"]);
    expect(recovered).toMatchObject({ kind: "READY", exitCode: 0 });
    // Persisting BLOCKED + FAILURE confirms as ci-github-rejected after CANCEL_CONFIRM_SECONDS.
    const stuckReader = fakeReader({
      facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
      fastPath: {
        kind: "checks",
        checks: [cancelled, passingCheck("unrelated")],
      },
      commitRollups: [{ oid: head, state: "FAILURE" }],
      workflowRuns: [followerPassed, cancelledRun],
    });
    const stuckEmitted: ProgressVerdict[] = [];
    const stuckVerdict = await runSimple({
      dependencies: dependencies(stuckReader, ticking(), stuckEmitted),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 10 },
    });
    expect(kinds(stuckEmitted)).toEqual([
      "WAITING:pending-checks",
      "WAITING:pending-checks",
    ]);
    expect(stuckVerdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 4,
      blocker: {
        kind: "failing-checks",
        ci: { kind: "ci-github-rejected" },
      },
    });
    // Keeps the rollup grace window open even if the cancelled check row
    // disappears on poll 2 (at t=10s) before the commit rollup updates on poll 3.
    let disappearFactReads = 0;
    let disappearCheckPoll = 0;
    let disappearRollupPoll = 0;
    const disappearBase = fakeReader({
      facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
      workflowRuns: [followerPassed, cancelledRun],
    });
    const disappearingReader: GitHubReader = {
      ...disappearBase,
      async pullRequest(requested) {
        disappearFactReads += 1;
        const facts = await disappearBase.pullRequest(requested);
        return disappearFactReads > 4
          ? { ...facts, mergeStateStatus: "CLEAN" }
          : facts;
      },
      async checksFastPath() {
        disappearCheckPoll += 1;
        return disappearCheckPoll === 1
          ? {
              kind: "checks",
              checks: [cancelled, passingCheck("unrelated")],
            }
          : { kind: "checks", checks: [passingCheck("unrelated")] };
      },
      async commitRollups() {
        disappearRollupPoll += 1;
        return [
          {
            oid: head,
            state: disappearRollupPoll <= 2 ? "FAILURE" : "SUCCESS",
          },
        ];
      },
    };
    const disappearEmitted: ProgressVerdict[] = [];
    const disappearVerdict = await runSimple({
      dependencies: dependencies(
        disappearingReader,
        ticking(),
        disappearEmitted
      ),
      contexts: [context(718)],
      mode: "single",
      statusOnly: false,
      options: { ...options, interval: 10 },
    });
    expect(kinds(disappearEmitted)).toEqual([
      "WAITING:pending-checks",
      "WAITING:pending-checks",
    ]);
    expect(disappearVerdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  // Case 2: GraphQL rollup fallback preserves CANCELLED only for GitHub Actions CheckRuns.
  it("applies cancelled-run replacement and pending rules on the GraphQL rollup fallback for Actions, not third-party checks", async () => {
    const rollupCancelled = mapRollupNode({
      __typename: "CheckRun",
      name: "main",
      status: "COMPLETED",
      conclusion: "CANCELLED",
      detailsUrl: jobLink(48202091121),
      checkSuite: { app: { slug: "github-actions" } },
    });
    const thirdPartyCancelled = mapRollupNode({
      __typename: "CheckRun",
      name: "external",
      status: "COMPLETED",
      conclusion: "CANCELLED",
      detailsUrl: jobLink(48202091121),
      checkSuite: { app: { slug: "third-party-ci" } },
    });
    if (rollupCancelled === null || thirdPartyCancelled === null)
      throw new Error("expected CheckRun nodes");
    const cancelledRun = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const followerRunning = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "in_progress",
      conclusion: null,
    });
    const followerPassed = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "completed",
      conclusion: "success",
    });
    const pendingSnap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
        fastPath: { kind: "unusable", exitCode: 1, stderr: "gh failed" },
        rollupPages: [
          { kind: "contexts", checks: [rollupCancelled], endCursor: null },
        ],
        commitRollups: [{ oid: head, state: "FAILURE" }],
        workflowRuns: [followerRunning, cancelledRun],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(pendingSnap).toMatchObject({
      ci: {
        kind: "ci-pending",
        source: "graphql-rollup",
        pending: [{ kind: "pending", reportedState: "CANCELLED" }],
      },
    });
    const cleanSnap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: { kind: "unusable", exitCode: 1, stderr: "gh failed" },
        rollupPages: [
          {
            kind: "contexts",
            checks: [rollupCancelled, passingCheck("other")],
            endCursor: null,
          },
        ],
        commitRollups: [{ oid: head, state: "SUCCESS" }],
        workflowRuns: [followerPassed, cancelledRun],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(cleanSnap).toMatchObject({
      ci: { kind: "ci-clean", source: "graphql-rollup" },
    });
    const thirdPartySnap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: { kind: "unusable", exitCode: 1, stderr: "gh failed" },
        rollupPages: [
          {
            kind: "contexts",
            checks: [thirdPartyCancelled, passingCheck("other")],
            endCursor: null,
          },
        ],
        commitRollups: [{ oid: head, state: "SUCCESS" }],
        workflowRuns: [followerPassed, cancelledRun],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(thirdPartySnap).toMatchObject({
      ci: { kind: "ci-failing", failed: [thirdPartyCancelled] },
    });
  });

  // Case 3: BLOCKED + FAILURE rollup beside a held-pending cancelled check.
  it("defers BLOCKED + FAILURE rollup refusal while a cancelled check is held pending, unless an independent suite failed or the rollup is ERROR", async () => {
    const cancelled = cancelledCheck(48202091121);
    const cancelledRun = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const followerRunning = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      status: "in_progress",
      conclusion: null,
    });
    const approvalNeeded = {
      kind: "failed",
      source: "check-suites",
      name: "GitHub Actions",
      reportedState: "ACTION_REQUIRED",
      description: "requires approval to run",
      link: "",
      workflow: "",
    } as const;
    const readWithRollup = (
      state: "FAILURE" | "ERROR",
      unsettledSuites: readonly (typeof approvalNeeded)[] = []
    ) =>
      readSnapshot({
        reader: fakeReader({
          facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
          fastPath: { kind: "checks", checks: [cancelled] },
          commitRollups: [{ oid: head, state }],
          workflowRuns: [followerRunning, cancelledRun],
          unsettledSuites,
        }),
        context: context(718),
        pendingHistory: "include",
        allowDraft: false,
      });
    expect(await readWithRollup("FAILURE")).toMatchObject({
      ci: { kind: "ci-pending" },
    });
    expect(await readWithRollup("FAILURE", [approvalNeeded])).toMatchObject({
      ci: { kind: "ci-failing", failed: [approvalNeeded] },
    });
    expect(await readWithRollup("ERROR")).toMatchObject({
      ci: { kind: "ci-github-rejected" },
    });
    // A normal pending check (not a held-pending cancel) still fails fast on BLOCKED + FAILURE.
    const normalPending = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head, mergeStateStatus: "BLOCKED" },
        fastPath: { kind: "checks", checks: [pendingCheck()] },
        commitRollups: [{ oid: head, state: "FAILURE" }],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(normalPending).toMatchObject({
      ci: { kind: "ci-github-rejected" },
    });
  });

  it("reports a workflow that failed to start while a cancel is held, whatever the merge state, the read mode, or the other checks", async () => {
    const cancelledRun = workflowRun({
      id: 48202091121,
      created_at: "2026-12-09T01:07:30Z",
    });
    const followerRunning = workflowRun({
      id: 48202094639,
      created_at: "2026-12-09T01:07:32Z",
      conclusion: null,
      status: "in_progress",
    });
    const failedStart = {
      kind: "failed",
      source: "check-suites",
      name: "Trufflehog workflow",
      reportedState: "STARTUP_FAILURE",
      description: "concluded startup_failure",
      link: "",
      workflow: "Trufflehog",
    } as const;
    const held = cancelledCheck(48202091121);
    for (const mergeStateStatus of ["BLOCKED", "UNSTABLE"] as const)
      for (const pendingHistory of ["include", "omit"] as const)
        for (const others of [[], [pendingCheck()]]) {
          const read = async (unsettledSuites: readonly SuiteCheck[]) => {
            const reader = fakeReader({
              facts: { headRefOid: head, mergeStateStatus },
              fastPath: { kind: "checks", checks: [held, ...others] },
              commitRollups: [{ oid: head, state: "FAILURE" }],
              workflowRuns: [followerRunning, cancelledRun],
              unsettledSuites,
            });
            const snapshot = await readSnapshot({
              reader,
              context: context(718),
              pendingHistory,
              allowDraft: false,
            });
            const suiteReads = reader.calls.filter((call) =>
              call.startsWith("unsettledSuites")
            ).length;
            return {
              mergeStateStatus,
              pendingHistory,
              others: others.length,
              suiteReads,
              ci: snapshot.kind === "open" ? snapshot.ci : null,
            };
          };
          const row = {
            mergeStateStatus,
            pendingHistory,
            others: others.length,
            suiteReads: 1,
          };
          expect(await read([failedStart])).toMatchObject({
            ...row,
            ci: { kind: "ci-failing", failed: [failedStart] },
          });
          expect(await read([])).toMatchObject({
            ...row,
            ci: { kind: "ci-pending" },
          });
        }
  });

  // Case 4: re-running an older run (attempt 2 keeps attempt 1's created_at,
  // e.g. grafana run 48211189115: created 02:12:36Z, started 02:27:07Z).
  it("orders re-run attempts by run_started_at (and updated_at only when queued with null run_started_at)", async () => {
    const newerCancelled = cancelledCheck(48211999999);
    const newerRun = workflowRun({
      id: 48211999999,
      created_at: "2026-12-09T02:20:00Z",
      run_attempt: 1,
      run_started_at: "2026-12-09T02:20:02Z",
      status: "completed",
      conclusion: "cancelled",
    });
    const rerunInProgress = workflowRun({
      id: 48211189115,
      created_at: "2026-12-09T02:12:36Z",
      run_attempt: 2,
      run_started_at: "2026-12-09T02:27:07Z",
      status: "in_progress",
      conclusion: null,
    });
    const rerunQueuedNullStart = workflowRun({
      id: 48211189115,
      created_at: "2026-12-09T02:12:36Z",
      run_attempt: 2,
      run_started_at: null,
      updated_at: "2026-12-09T02:27:07Z",
      status: "queued",
      conclusion: null,
    });
    const rerunSucceeded = workflowRun({
      id: 48211189115,
      created_at: "2026-12-09T02:12:36Z",
      run_attempt: 2,
      run_started_at: "2026-12-09T02:27:07Z",
      updated_at: "2026-12-09T02:31:38Z",
      status: "completed",
      conclusion: "success",
    });
    for (const active of [rerunInProgress, rerunQueuedNullStart]) {
      const pendingSnap = await readSnapshot({
        reader: fakeReader({
          facts: { headRefOid: head },
          fastPath: { kind: "checks", checks: [newerCancelled] },
          commitRollups: [{ oid: head, state: "PENDING" }],
          workflowRuns: [newerRun, active],
        }),
        context: context(718),
        pendingHistory: "include",
        allowDraft: false,
      });
      expect(pendingSnap).toMatchObject({ ci: { kind: "ci-pending" } });
    }
    const cleanSnap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: {
          kind: "checks",
          checks: [newerCancelled, passingCheck("other")],
        },
        commitRollups: [{ oid: head, state: "SUCCESS" }],
        workflowRuns: [newerRun, rerunSucceeded],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(cleanSnap).toMatchObject({ ci: { kind: "ci-clean" } });
    // An older re-run that started at :10 and is still cancelling at :30 must
    // NOT outrank a newer run created at :20 that already succeeded.
    const olderRerunStillCancelling = workflowRun({
      id: 48211189115,
      created_at: "2026-12-09T02:00:00Z",
      run_attempt: 2,
      run_started_at: "2026-12-09T02:10:00Z",
      updated_at: "2026-12-09T02:30:00Z",
      status: "in_progress",
      conclusion: null,
    });
    const newerSucceeded = workflowRun({
      id: 48211999999,
      created_at: "2026-12-09T02:20:00Z",
      run_attempt: 1,
      run_started_at: "2026-12-09T02:20:01Z",
      status: "completed",
      conclusion: "success",
    });
    const replacedRerunSnap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: {
          kind: "checks",
          checks: [cancelledCheck(48211189115), passingCheck("other")],
        },
        commitRollups: [{ oid: head, state: "SUCCESS" }],
        workflowRuns: [olderRerunStillCancelling, newerSucceeded],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(replacedRerunSnap).toMatchObject({ ci: { kind: "ci-clean" } });
    // Same-second tie: whichever run concluded cancelled sorts before the
    // non-cancelled survivor, regardless of run ID or attempt number.
    const sameSecondRerunSurvivor = workflowRun({
      id: 100,
      created_at: "2026-12-09T02:00:00Z",
      run_attempt: 2,
      run_started_at: "2026-12-09T02:20:00Z",
      status: "in_progress",
      conclusion: null,
    });
    const sameSecondNewerCancelled = workflowRun({
      id: 200,
      created_at: "2026-12-09T02:20:00Z",
      run_attempt: 1,
      run_started_at: "2026-12-09T02:20:00Z",
      status: "completed",
      conclusion: "cancelled",
    });
    expect(
      await readSnapshot({
        reader: fakeReader({
          facts: { headRefOid: head },
          fastPath: { kind: "checks", checks: [cancelledCheck(200)] },
          commitRollups: [{ oid: head, state: "PENDING" }],
          workflowRuns: [sameSecondRerunSurvivor, sameSecondNewerCancelled],
        }),
        context: context(718),
        pendingHistory: "include",
        allowDraft: false,
      })
    ).toMatchObject({ ci: { kind: "ci-pending" } });
    // Two attempt-1 runs in the same second stay ordered by id: an older
    // success (id 100) must NOT replace a newer cancelled run (id 101).
    const sameSecondAttempt1Pass = workflowRun({
      id: 100,
      created_at: "2026-12-09T02:20:00Z",
      run_attempt: 1,
      status: "completed",
      conclusion: "success",
    });
    const sameSecondAttempt1Cancel = workflowRun({
      id: 101,
      created_at: "2026-12-09T02:20:00Z",
      run_attempt: 1,
      status: "completed",
      conclusion: "cancelled",
    });
    expect(
      await readSnapshot({
        reader: fakeReader({
          facts: { headRefOid: head },
          fastPath: {
            kind: "checks",
            checks: [cancelledCheck(101), passingCheck("other")],
          },
          commitRollups: [{ oid: head, state: "SUCCESS" }],
          workflowRuns: [sameSecondAttempt1Cancel, sameSecondAttempt1Pass],
        }),
        context: context(718),
        pendingHistory: "include",
        allowDraft: false,
      })
    ).toMatchObject({
      ci: { kind: "ci-failing", failed: [cancelledCheck(101)] },
    });
    // Three runs in the same second (rerun 99 passed, attempt-1 100 passed,
    // attempt-1 101 cancelled) must produce the exact same verdict under all 6
    // input permutations (strict total order, no comparator cycle).
    const sameSecondRerunPass = workflowRun({
      id: 99,
      created_at: "2026-12-09T02:00:00Z",
      run_attempt: 2,
      run_started_at: "2026-12-09T02:20:00Z",
      status: "completed",
      conclusion: "success",
    });
    const perms = [
      [sameSecondRerunPass, sameSecondAttempt1Pass, sameSecondAttempt1Cancel],
      [sameSecondRerunPass, sameSecondAttempt1Cancel, sameSecondAttempt1Pass],
      [sameSecondAttempt1Pass, sameSecondRerunPass, sameSecondAttempt1Cancel],
      [sameSecondAttempt1Pass, sameSecondAttempt1Cancel, sameSecondRerunPass],
      [sameSecondAttempt1Cancel, sameSecondRerunPass, sameSecondAttempt1Pass],
      [sameSecondAttempt1Cancel, sameSecondAttempt1Pass, sameSecondRerunPass],
    ];
    for (const runs of perms) {
      expect(
        await readSnapshot({
          reader: fakeReader({
            facts: { headRefOid: head },
            fastPath: {
              kind: "checks",
              checks: [cancelledCheck(101), passingCheck("other")],
            },
            commitRollups: [{ oid: head, state: "SUCCESS" }],
            workflowRuns: runs,
          }),
          context: context(718),
          pendingHistory: "include",
          allowDraft: false,
        })
      ).toMatchObject({ ci: { kind: "ci-clean" } });
    }
  });

  it("keeps attempt-1 ordering by created_at even when an earlier run started after a later run was queued", async () => {
    const earlierRun = workflowRun({
      id: 100,
      created_at: "2026-12-09T01:07:30Z",
      run_attempt: 1,
      run_started_at: "2026-12-09T01:07:35Z",
      status: "completed",
      conclusion: "cancelled",
    });
    const laterQueued = workflowRun({
      id: 101,
      created_at: "2026-12-09T01:07:32Z",
      run_attempt: 1,
      run_started_at: null,
      status: "queued",
      conclusion: null,
    });
    const snap = await readSnapshot({
      reader: fakeReader({
        facts: { headRefOid: head },
        fastPath: { kind: "checks", checks: [cancelledCheck(100)] },
        commitRollups: [{ oid: head, state: "PENDING" }],
        workflowRuns: [laterQueued, earlierRun],
      }),
      context: context(718),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(snap).toMatchObject({ ci: { kind: "ci-pending" } });
  });
});
