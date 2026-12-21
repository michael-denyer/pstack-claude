import { describe, expect, it } from "bun:test";
import { CANCEL_CONFIRM_SECONDS, cancelConfirmer } from "./cancel-confirm.ts";
import { unsettledSuiteChecks } from "./check-suites.ts";
import { WatchDeadline } from "./deadline.ts";
import {
  classifyPr,
  readSnapshot,
  runQueued,
  runSimple,
  selectTierMajorStackDecision,
} from "./policy.ts";
import { noChecksConfirmer } from "./snapshot-guards.ts";
import {
  fakeReader,
  failedCheck,
  passingCheck,
  pendingCheck,
} from "./fakes.test-helper.ts";
import { mapRollupNode, parseFastCheck } from "./github.ts";
import type {
  Check,
  GitHubReader,
  NonEmpty,
  PollingOptions,
  PrContext,
  ProgressVerdict,
} from "./types.ts";
import { parsePrNumber } from "./types.ts";

const context = (number: number): PrContext => ({
  owner: "owner",
  repo: "repo",
  number: parsePrNumber(number),
});
const options = {
  interval: 10,
  sweepInterval: 300,
  timeout: 0,
  maxQueryErrors: 5,
  allowDraft: false,
} satisfies PollingOptions;

describe("review gate", () => {
  it("blocks on a required review instead of reporting a blocked PR ready", async () => {
    const snapshot = await readSnapshot({
      reader: fakeReader({
        facts: {
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "BLOCKED",
        },
      }),
      context: context(23),
      pendingHistory: "omit",
      allowDraft: false,
    });
    expect(classifyPr(snapshot)).toEqual({
      kind: "blocker",
      blocker: {
        kind: "merge-gate",
        pr: context(23),
        reason: "review-required",
      },
    });
    expect(
      selectTierMajorStackDecision([snapshot] as NonEmpty<typeof snapshot>)
    ).toMatchObject({
      kind: "blocker",
      blocker: { kind: "merge-gate", reason: "review-required" },
    });
  });

  it("blocks when branch protection holds an approved PR with clean CI", async () => {
    const snapshot = await readSnapshot({
      reader: fakeReader({ facts: { mergeStateStatus: "BLOCKED" } }),
      context: context(24),
      pendingHistory: "omit",
      allowDraft: false,
    });
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "blocker",
      blocker: { kind: "merge-gate", reason: "merge-blocked" },
    });
  });

  it("waits for pending checks before reporting the review gate", async () => {
    const snapshot = await readSnapshot({
      reader: fakeReader({
        facts: {
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "BLOCKED",
        },
        fastPath: { kind: "checks", checks: [pendingCheck()] },
      }),
      context: context(26),
      pendingHistory: "omit",
      allowDraft: false,
    });
    expect(classifyPr(snapshot)).toMatchObject({ kind: "waiting" });
  });

  it("still reports changes requested as a merge-gate blocker", async () => {
    const snapshot = await readSnapshot({
      reader: fakeReader({
        facts: {
          reviewDecision: "CHANGES_REQUESTED",
          mergeStateStatus: "BLOCKED",
        },
      }),
      context: context(25),
      pendingHistory: "omit",
      allowDraft: false,
    });
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "blocker",
      blocker: { kind: "merge-gate", reason: "changes-requested" },
    });
  });
});

describe("facts that change while the snapshot is read", () => {
  const read = (options: Parameters<typeof fakeReader>[0]) =>
    readSnapshot({
      reader: fakeReader(options),
      context: context(29),
      pendingHistory: "include",
      allowDraft: false,
    });

  it("retries instead of reporting a merge gate the checks read has already cleared", async () => {
    await expect(
      read({
        facts: { mergeStateStatus: "BLOCKED" },
        factsOnReread: { mergeStateStatus: "CLEAN" },
      })
    ).rejects.toMatchObject({
      failure: { kind: "snapshot-changed", retryable: true },
    });
  });

  it("retries instead of reporting ready when a review lands after the facts read", async () => {
    for (const factsOnReread of [
      { reviewDecision: "CHANGES_REQUESTED" },
      { mergeable: "CONFLICTING" },
      { mergeable: "UNKNOWN" },
      { isDraft: true },
    ] as const)
      await expect(read({ factsOnReread })).rejects.toMatchObject({
        failure: { kind: "snapshot-changed", retryable: true },
      });
  });

  it("retries when the PR closes, merges, or renames its head branch between the two reads", async () => {
    for (const factsOnReread of [
      { state: "CLOSED" },
      { mergedAt: "2026-07-26T00:00:00Z" },
      { headRefName: "renamed" },
    ] as const)
      await expect(read({ factsOnReread })).rejects.toMatchObject({
        failure: { kind: "snapshot-changed", retryable: true },
      });
  });

  it.each([
    [
      { mergeable: "UNKNOWN", mergeStateStatus: "DIRTY" },
      "mergeStateStatus DIRTY -> CLEAN",
    ],
    [
      { mergeable: "CONFLICTING", mergeStateStatus: "UNKNOWN" },
      "mergeable CONFLICTING -> MERGEABLE",
    ],
  ] as const)(
    "retries when one merge field is unknown and the other clears a known conflict (%j)",
    async (facts, detail) => {
      await expect(
        read({
          facts,
          factsOnReread: { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" },
          fastPath: { kind: "none-reported" },
          rollupPages: [{ kind: "no-rollup" }],
          commitRollups: [
            { oid: "earlier", state: "SUCCESS" },
            { oid: "head", state: null },
          ],
        })
      ).rejects.toMatchObject({
        failure: {
          kind: "snapshot-changed",
          retryable: true,
          detail: expect.stringContaining(detail),
        },
      });
    }
  );

  it("keeps an unknown first read when GitHub computes mergeability before the re-read", async () => {
    const unknown = {
      mergeable: "UNKNOWN",
      mergeStateStatus: "UNKNOWN",
    } as const;
    for (const facts of [
      unknown,
      { mergeable: "UNKNOWN", mergeStateStatus: "CLEAN" },
      { mergeable: "MERGEABLE", mergeStateStatus: "UNKNOWN" },
    ] as const)
      expect(
        await read({
          facts,
          factsOnReread: { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" },
        })
      ).toMatchObject({ kind: "open", facts });
    await expect(
      read({
        facts: unknown,
        factsOnReread: { reviewDecision: "CHANGES_REQUESTED" },
      })
    ).rejects.toMatchObject({ failure: { kind: "snapshot-changed" } });
  });
});

const ticking = (onSleep = () => {}) => {
  let now = 0;
  return {
    now: () => now,
    async sleep(seconds: number) {
      now += seconds;
      // A wait that never ends would spin on this clock without yielding to
      // the test runner's own timeout.
      if (now > 3600) throw new Error("no verdict within an hour of polling");
      onSleep();
    },
  };
};
const dependencies = (
  reader: GitHubReader,
  clock: { now: () => number; sleep: (seconds: number) => Promise<void> },
  emitted: ProgressVerdict[],
  timeout = 0
) => ({
  reader,
  emit: (verdict: ProgressVerdict) => {
    emitted.push(verdict);
  },
  clock: { ...clock, observedAt: () => "2026-07-26T00:00:00.000Z" },
  deadline: new WatchDeadline(timeout, clock.now),
});
const kinds = (emitted: readonly ProgressVerdict[]) =>
  emitted.map((verdict) =>
    verdict.kind === "WAITING"
      ? `${verdict.kind}:${verdict.reason.kind}`
      : verdict.kind
  );

describe("mergeability", () => {
  const unknown = {
    mergeable: "UNKNOWN",
    mergeStateStatus: "UNKNOWN",
  } as const;
  const read = (options: Parameters<typeof fakeReader>[0]) =>
    readSnapshot({
      reader: fakeReader(options),
      context: context(27),
      pendingHistory: "include",
      allowDraft: false,
    });
  // One query error ends the run, so a wait that spent the budget would exit 7.
  const watch = async (
    reader: GitHubReader,
    polling: Partial<PollingOptions> = {},
    statusOnly = false
  ) => {
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(reader, clock, emitted, polling.timeout),
      contexts: [context(27)],
      mode: "single",
      statusOnly,
      options: { ...options, maxQueryErrors: 1, ...polling },
    });
    return { verdict, emitted: kinds(emitted), elapsed: clock.now() };
  };

  it("waits while GitHub has not computed mergeability instead of reporting ready", async () => {
    for (const facts of [
      { mergeable: "UNKNOWN" },
      { mergeStateStatus: "UNKNOWN" },
    ] as const) {
      const snapshot = await read({ facts });
      const waiting = {
        kind: "waiting",
        frontier: context(27),
        reason: { kind: "mergeability-unknown" },
      } as const;
      expect(classifyPr(snapshot)).toEqual(waiting);
      expect(selectTierMajorStackDecision([snapshot])).toEqual(waiting);
    }
  });

  it("re-polls at the interval after an unknown first read, without spending the query-error budget", async () => {
    const { verdict, emitted, elapsed } = await watch(
      fakeReader({
        facts: unknown,
        factsOnReread: { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" },
      })
    );
    expect(emitted).toEqual(["WAITING:mergeability-unknown"]);
    expect(elapsed).toBe(options.interval);
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  it("times out at the caller's deadline when GitHub never computes it", async () => {
    const { verdict, emitted, elapsed } = await watch(
      fakeReader({ facts: unknown }),
      { timeout: 25 }
    );
    expect(emitted).toEqual([
      "WAITING:mergeability-unknown",
      "WAITING:mergeability-unknown",
      "WAITING:mergeability-unknown",
    ]);
    expect(elapsed).toBe(25);
    expect(verdict).toMatchObject({
      kind: "TIMEOUT",
      exitCode: 5,
      reason: { kind: "mergeability-unknown" },
    });
  });

  it("reports an unknown row on a status-only pass and exits 0 without waiting", async () => {
    const { verdict, emitted, elapsed } = await watch(
      fakeReader({ facts: unknown }),
      {},
      true
    );
    expect(emitted).toEqual([]);
    expect(elapsed).toBe(0);
    expect(verdict).toMatchObject({
      kind: "STATUS",
      exitCode: 0,
      rows: [{ kind: "open", facts: unknown, ci: { kind: "ci-clean" } }],
    });
  });

  it("still stops at once on a blocker that does not depend on mergeability", async () => {
    const thread = {
      id: "thread",
      firstComment: null,
      isBugbot: false,
      bugbotReviewPasses: 0,
    };
    const cases = [
      [{ threads: [thread] }, { kind: "review-threads" }],
      [
        {
          fastPath: { kind: "checks", checks: [failedCheck()] },
          commitRollups: [{ oid: "head", state: "FAILURE" }],
        },
        { kind: "failing-checks" },
      ],
      [
        { facts: { ...unknown, reviewDecision: "CHANGES_REQUESTED" } },
        { kind: "merge-gate", reason: "changes-requested" },
      ],
    ] as const;
    for (const [overrides, blocker] of cases)
      expect(
        classifyPr(await read({ facts: unknown, ...overrides }))
      ).toMatchObject({ kind: "blocker", blocker });
  });

  it("defers a required review, and names pending checks first, while mergeability is unknown", async () => {
    expect(
      classifyPr(
        await read({ facts: { ...unknown, reviewDecision: "REVIEW_REQUIRED" } })
      )
    ).toMatchObject({
      kind: "waiting",
      reason: { kind: "mergeability-unknown" },
    });
    expect(
      classifyPr(
        await read({
          facts: unknown,
          fastPath: { kind: "checks", checks: [pendingCheck()] },
        })
      )
    ).toMatchObject({ kind: "waiting", reason: { kind: "pending-checks" } });
  });

  it("does not report a queued frontier blocker-free while its mergeability is unknown", async () => {
    let sleeps = 0;
    const emitted: ProgressVerdict[] = [];
    const running = runQueued({
      dependencies: dependencies(
        fakeReader({ facts: unknown }),
        ticking(() => {
          if (++sleeps === 2) throw new Error("stop after two polls");
        }),
        emitted
      ),
      contexts: [context(27)],
      options,
    });
    await expect(running).rejects.toThrow("stop after two polls");
    expect(kinds(emitted)).toEqual([
      "QUEUE",
      "STATUS",
      "WAITING:mergeability-unknown",
    ]);
  });

  it("gates a branch that is behind its base instead of reporting it ready", async () => {
    const snapshot = await readSnapshot({
      reader: fakeReader({ facts: { mergeStateStatus: "BEHIND" } }),
      context: context(28),
      pendingHistory: "include",
      allowDraft: false,
    });
    expect(classifyPr(snapshot)).toEqual({
      kind: "blocker",
      blocker: { kind: "merge-gate", pr: context(28), reason: "behind-base" },
    });
  });

  it("stops at once on a branch behind its base, without waiting for checks that are pending or unreported", async () => {
    for (const checks of [
      { fastPath: { kind: "checks", checks: [pendingCheck()] } },
      {
        fastPath: { kind: "none-reported" },
        rollupPages: [{ kind: "no-rollup" }],
        commitRollups: [{ oid: "head", state: null }],
      },
    ] as const)
      expect(
        classifyPr(
          await read({ facts: { mergeStateStatus: "BEHIND" }, ...checks })
        )
      ).toEqual({
        kind: "blocker",
        blocker: { kind: "merge-gate", pr: context(27), reason: "behind-base" },
      });
  });

  it("reports requested changes before a behind base, and a behind base before a required review", async () => {
    for (const [reviewDecision, reason] of [
      ["CHANGES_REQUESTED", "changes-requested"],
      ["REVIEW_REQUIRED", "behind-base"],
    ] as const)
      expect(
        classifyPr(
          await read({
            facts: { mergeStateStatus: "BEHIND", reviewDecision },
            fastPath: { kind: "checks", checks: [pendingCheck()] },
          })
        )
      ).toMatchObject({ kind: "blocker", blocker: { reason } });
  });
});

describe("a PR with no checks configured", () => {
  const noChecks = {
    fastPath: { kind: "none-reported" },
    rollupPages: [{ kind: "no-rollup" }],
    commitRollups: [{ oid: "head", state: null }],
  } as const;
  const read = (
    overrides: Parameters<typeof fakeReader>[0] = {},
    confirmNoChecks = () => true
  ) =>
    readSnapshot({
      reader: fakeReader({ ...noChecks, ...overrides }),
      context: context(30),
      pendingHistory: "omit",
      allowDraft: false,
      confirmNoChecks,
    });
  const run = (...args: Parameters<typeof dependencies>) =>
    runSimple({
      dependencies: dependencies(...args),
      contexts: [context(30)],
      mode: "single",
      statusOnly: false,
      options,
    });
  // The suite polls every 10 seconds, so the 60 second floor is six polls.
  const sixPolls = (...perPoll: string[]) =>
    Array.from({ length: 6 }, () => perPoll).flat();

  it("is ready once the no-checks reading is confirmed and GitHub reports it mergeable", async () => {
    const snapshot = await read({ facts: { reviewDecision: null } });
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "ready",
      pr: { proof: { ci: { kind: "ci-none" } } },
    });
  });

  it("waits on a first sighting instead of reporting ready or a merge gate", async () => {
    for (const facts of [
      { reviewDecision: null },
      { mergeStateStatus: "BLOCKED" },
      { reviewDecision: "REVIEW_REQUIRED" },
    ] as const) {
      const snapshot = await read({ facts }, () => false);
      expect(snapshot).toMatchObject({
        kind: "open",
        ci: { kind: "ci-unreported" },
      });
      expect(classifyPr(snapshot)).toEqual({
        kind: "waiting",
        frontier: context(30),
        reason: { kind: "checks-unreported" },
      });
    }
  });

  it("confirms no checks only once the same head has shown none for 60 seconds", () => {
    let now = 0;
    const confirm = noChecksConfirmer({ now: () => now });
    const head = { context: context(30), headRefOid: "head" };
    expect(confirm(head)).toBe(false);
    now = 59;
    expect(confirm(head)).toBe(false);
    now = 60;
    expect(confirm(head)).toBe(true);
    expect(confirm({ ...head, headRefOid: "pushed" })).toBe(false);
    now = 119;
    expect(confirm({ ...head, headRefOid: "pushed" })).toBe(false);
    now = 120;
    expect(confirm({ ...head, headRefOid: "pushed" })).toBe(true);
  });

  it("times each PR from its own first sighting, not from another PR's", () => {
    let now = 0;
    const confirm = noChecksConfirmer({ now: () => now });
    const first = { context: context(30), headRefOid: "head" };
    const second = { context: context(31), headRefOid: "head" };
    expect(confirm(first)).toBe(false);
    now = 60;
    expect(confirm(second)).toBe(false);
    expect(confirm(first)).toBe(true);
    now = 120;
    expect(confirm(second)).toBe(true);
  });

  it("reads no checks as unreported when the caller supplies no confirmation", async () => {
    expect(
      await readSnapshot({
        reader: fakeReader(noChecks),
        context: context(30),
        pendingHistory: "omit",
        allowDraft: false,
      })
    ).toMatchObject({ kind: "open", ci: { kind: "ci-unreported" } });
  });

  it("reports a repository with no CI ready 60 seconds after the first sighting, however short the interval", async () => {
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await run(
      fakeReader({ ...noChecks, facts: { reviewDecision: null } }),
      clock,
      emitted
    );
    expect(kinds(emitted)).toEqual(sixPolls("WAITING:checks-unreported"));
    expect(clock.now()).toBe(60);
    expect(verdict).toMatchObject({
      kind: "READY",
      scope: { pr: { proof: { ci: { kind: "ci-none" } } } },
    });
  });

  it("stops at the merge gate only once a blocked PR has shown no checks for 60 seconds", async () => {
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await run(
      fakeReader({
        ...noChecks,
        facts: { mergeStateStatus: "BLOCKED", reviewDecision: null },
      }),
      clock,
      emitted
    );
    expect(kinds(emitted)).toEqual(sixPolls("WAITING:checks-unreported"));
    expect(clock.now()).toBe(60);
    expect(verdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 6,
      blocker: { kind: "merge-gate", reason: "merge-blocked" },
    });
  });

  it("waits through a first sighting and honours checks that register on the next poll", async () => {
    const base = fakeReader({
      ...noChecks,
      facts: { mergeStateStatus: "BLOCKED", reviewDecision: null },
    });
    let polls = 0;
    const reader = {
      ...base,
      async checksFastPath() {
        polls += 1;
        return polls === 1
          ? { kind: "none-reported" as const }
          : { kind: "checks" as const, checks: [pendingCheck("required-ci")] };
      },
    } satisfies GitHubReader;
    let sleeps = 0;
    const emitted: ProgressVerdict[] = [];
    const running = run(
      reader,
      ticking(() => {
        if (++sleeps === 2) throw new Error("stop after two polls");
      }),
      emitted
    );
    await expect(running).rejects.toThrow("stop after two polls");
    expect(kinds(emitted)).toEqual([
      "WAITING:checks-unreported",
      "WAITING:pending-checks",
    ]);
  });

  it("times out unconfirmed when the deadline is shorter than the interval or than the 60 seconds", async () => {
    for (const [timeout, polls] of [
      [options.interval / 2, 1],
      [30, 3],
    ] as const) {
      const emitted: ProgressVerdict[] = [];
      const verdict = await run(
        fakeReader({ ...noChecks, facts: { reviewDecision: null } }),
        ticking(),
        emitted,
        timeout
      );
      expect(kinds(emitted)).toEqual(
        Array.from({ length: polls }, () => "WAITING:checks-unreported")
      );
      expect(verdict).toMatchObject({
        kind: "TIMEOUT",
        exitCode: 5,
        reason: { kind: "checks-unreported" },
      });
    }
  });

  it("confirms each PR of a stack on its own sightings", async () => {
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(
        fakeReader({ ...noChecks, facts: { reviewDecision: null } }),
        clock,
        emitted
      ),
      contexts: [context(30), context(31)],
      mode: "stack",
      statusOnly: false,
      options,
    });
    expect(kinds(emitted)).toEqual([
      ...sixPolls("STATUS", "WAITING:checks-unreported"),
      "STATUS",
    ]);
    expect(clock.now()).toBe(60);
    expect(verdict).toMatchObject({
      kind: "READY",
      scope: {
        kind: "stack",
        prs: [
          { context: context(30), proof: { ci: { kind: "ci-none" } } },
          { context: context(31), proof: { ci: { kind: "ci-none" } } },
        ],
      },
    });
  });

  it("holds a queued frontier for the 60 seconds before reporting it blocker-free", async () => {
    const emitted: ProgressVerdict[] = [];
    const emittedAt: number[] = [];
    const clock = ticking(() => {
      if (clock.now() > 60) throw new Error("stop after the confirmation");
    });
    const queued = dependencies(
      fakeReader({ ...noChecks, facts: { reviewDecision: null } }),
      clock,
      emitted
    );
    const running = runQueued({
      dependencies: {
        ...queued,
        emit(verdict) {
          emittedAt.push(clock.now());
          queued.emit(verdict);
        },
      },
      contexts: [context(30)],
      options,
    });
    await expect(running).rejects.toThrow("stop after the confirmation");
    expect(kinds(emitted)).toEqual([
      "QUEUE",
      "STATUS",
      "WAITING:checks-unreported",
      "WAITING:merge-queue",
    ]);
    expect(emittedAt).toEqual([0, 0, 0, 60]);
  });

  it("still stops on conflicts, review threads, and merge gates", async () => {
    const thread = {
      id: "thread",
      firstComment: null,
      isBugbot: false,
      bugbotReviewPasses: 0,
    };
    const cases = [
      [{ facts: { mergeable: "CONFLICTING" } }, { kind: "merge-conflicts" }],
      [{ threads: [thread] }, { kind: "review-threads" }],
      [
        { facts: { reviewDecision: "REVIEW_REQUIRED" } },
        { kind: "merge-gate", reason: "review-required" },
      ],
      [
        { facts: { mergeStateStatus: "BLOCKED" } },
        { kind: "merge-gate", reason: "merge-blocked" },
      ],
      [
        { facts: { isDraft: true } },
        { kind: "merge-gate", reason: "draft-pr" },
      ],
    ] as const;
    for (const [overrides, blocker] of cases)
      expect(classifyPr(await read(overrides))).toMatchObject({
        kind: "blocker",
        blocker,
      });
  });

  it("keeps earlier passing CI in a conflicting head's unreported status", async () => {
    const snapshot = await read({
      facts: { mergeStateStatus: "DIRTY" },
      commitRollups: [
        { oid: "earlier", state: "SUCCESS" },
        { oid: "head", state: null },
      ],
    });
    expect(snapshot).toMatchObject({
      kind: "open",
      ci: { kind: "ci-unreported", hadPreviousPassingCi: true },
    });
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "blocker",
      blocker: { kind: "merge-conflicts" },
    });
  });

  it("fails closed while the head may not have reported yet", async () => {
    const unsettled = [
      {
        commitRollups: [
          { oid: "earlier", state: "SUCCESS" },
          { oid: "head", state: null },
        ],
      },
      { commitRollups: [{ oid: "head", state: "PENDING" }] },
    ] as const;
    for (const overrides of unsettled)
      await expect(read(overrides)).rejects.toMatchObject({
        failure: { kind: "checks-unavailable", retryable: true },
      });
  });
});

describe("check suites that no check read shows", () => {
  const gated = {
    source: "check-suites",
    kind: "failed",
    name: "GitHub Actions check suite",
    reportedState: "ACTION_REQUIRED",
    description:
      "waits for maintainer approval to run; approve the workflows on the pull request",
    link: "",
    workflow: "",
  } as const;
  const noChecks = {
    fastPath: { kind: "none-reported" },
    rollupPages: [{ kind: "no-rollup" }],
    commitRollups: [{ oid: "head", state: null }],
  } as const;
  const read = (options: Parameters<typeof fakeReader>[0]) =>
    readSnapshot({
      reader: fakeReader(options),
      context: context(40),
      pendingHistory: "include",
      allowDraft: false,
      confirmNoChecks: () => true,
    });

  it("blocks on approval-gated Actions beside another app's passing check", async () => {
    const snapshot = await read({ unsettledSuites: [gated] });
    expect(snapshot).toMatchObject({
      kind: "open",
      ci: { kind: "ci-failing", source: "gh-pr-checks", failed: [gated] },
    });
    expect(classifyPr(snapshot)).toMatchObject({
      kind: "blocker",
      blocker: { kind: "failing-checks" },
    });
  });

  it("blocks on approval-gated Actions when no check is reported", async () => {
    const snapshot = await read({ ...noChecks, unsettledSuites: [gated] });
    expect(snapshot).toMatchObject({
      kind: "open",
      ci: { kind: "ci-failing", source: "check-suites", failed: [gated] },
    });
  });

  it("waits on an Actions suite that has not started its runs", async () => {
    const queued = {
      ...gated,
      kind: "pending",
      reportedState: "QUEUED",
      description: "has not finished",
    } as const;
    for (const options of [{}, noChecks])
      expect(
        await read({ ...options, unsettledSuites: [queued] })
      ).toMatchObject({ ci: { kind: "ci-pending", pending: [queued] } });
  });

  it("keeps clean CI and no CI when the head has no unsettled suite", async () => {
    expect(await read({ unsettledSuites: [] })).toMatchObject({
      ci: { kind: "ci-clean" },
    });
    expect(await read({ ...noChecks, unsettledSuites: [] })).toMatchObject({
      ci: { kind: "ci-none" },
    });
  });

  it("reads suites while review threads are outstanding and rereads facts after both", async () => {
    const reader = fakeReader();
    const threads = Promise.withResolvers<void>();
    reader.reviewThreadPage = async () => {
      await threads.promise;
      return { threads: [], endCursor: null };
    };
    const snapshot = readSnapshot({
      reader,
      context: context(40),
      pendingHistory: "include",
      allowDraft: false,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const beforeRelease = [...reader.calls];
    threads.resolve();
    await snapshot;
    expect(beforeRelease).toContain("unsettledSuites:head:reported");
    expect(beforeRelease.filter((call) => call === "pullRequest")).toHaveLength(
      1
    );
    expect(reader.calls.at(-1)).toBe("pullRequest");
  });

  it("reads the head's suites only when no check has failed or is pending", async () => {
    const suiteReads = async (options: Parameters<typeof fakeReader>[0]) => {
      const reader = fakeReader(options);
      await readSnapshot({
        reader,
        context: context(40),
        pendingHistory: "include",
        allowDraft: false,
      });
      return reader.calls.filter((call) => call.startsWith("unsettledSuites"));
    };
    expect(await suiteReads({})).toEqual(["unsettledSuites:head:reported"]);
    expect(await suiteReads(noChecks)).toEqual([
      "unsettledSuites:head:no-checks",
    ]);
    for (const check of [pendingCheck(), failedCheck()])
      expect(
        await suiteReads({ fastPath: { kind: "checks", checks: [check] } })
      ).toEqual([]);
  });
});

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

describe("apps named with --expect-app", () => {
  const queuedSuite = (slug: string, name: string) => ({
    head_sha: "head",
    status: "queued",
    conclusion: null,
    app: { slug, name },
    latest_check_runs_count: 0,
  });
  const azure = queuedSuite("azure-pipelines", "Azure Pipelines");
  const noChecks = {
    fastPath: { kind: "none-reported" },
    rollupPages: [{ kind: "no-rollup" }],
    commitRollups: [{ oid: "head", state: null }],
  } as const;
  // The suite read goes through the real parser, so the slugs travel from
  // the polling options to the classification.
  const headWith = (
    reported: Parameters<typeof fakeReader>[0],
    ...suites: unknown[]
  ): GitHubReader => {
    const reader = fakeReader({ ...reported, facts: { reviewDecision: null } });
    reader.unsettledSuites = async (_context, head, checksRead, expectedApps) =>
      unsettledSuiteChecks(
        [{ total_count: suites.length, check_suites: suites }],
        head,
        checksRead,
        expectedApps
      );
    return reader;
  };
  const watch = async (
    reader: GitHubReader,
    expectedApps?: readonly string[]
  ) => {
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(reader, ticking(), emitted, 120),
      contexts: [context(50)],
      mode: "single",
      statusOnly: false,
      options: { ...options, expectedApps },
    });
    return { verdict, emitted: kinds(emitted) };
  };

  it("waits on a named app's queued suite with no runs, with or without another app's check", async () => {
    for (const reported of [{}, noChecks]) {
      const { verdict, emitted } = await watch(headWith(reported, azure), [
        "azure-pipelines",
      ]);
      expect(new Set(emitted)).toEqual(new Set(["WAITING:pending-checks"]));
      expect(verdict).toMatchObject({
        kind: "TIMEOUT",
        exitCode: 5,
        reason: { kind: "pending-checks" },
      });
    }
  });

  it("waits on a named app's queued suite in a queued stack too", async () => {
    const waits = async (expectedApps?: readonly string[]) => {
      const emitted: ProgressVerdict[] = [];
      await runQueued({
        dependencies: dependencies(
          headWith({}, azure),
          ticking(),
          emitted,
          120
        ),
        contexts: [context(50)],
        options: { ...options, expectedApps },
      });
      return kinds(emitted);
    };
    expect(await waits(["azure-pipelines"])).toContain(
      "WAITING:pending-checks"
    );
    expect(await waits()).not.toContain("WAITING:pending-checks");
  });

  it("names each app whose suite it did not count in the ready proof", async () => {
    const claude = queuedSuite("claude", "Claude");
    for (const [reported, ci] of [
      [{}, "ci-clean"],
      [noChecks, "ci-none"],
    ] as const) {
      expect(
        (await watch(headWith(reported, azure, claude))).verdict
      ).toMatchObject({
        kind: "READY",
        scope: {
          pr: {
            proof: {
              ci: {
                kind: ci,
                queuedWithoutRuns: [
                  { name: "Azure Pipelines", slug: "azure-pipelines" },
                  { name: "Claude", slug: "claude" },
                ],
              },
            },
          },
        },
      });
      expect(
        (await watch(headWith(reported, claude), ["azure-pipelines"])).verdict
      ).toMatchObject({
        kind: "READY",
        scope: {
          pr: {
            proof: {
              ci: {
                kind: ci,
                queuedWithoutRuns: [{ name: "Claude", slug: "claude" }],
              },
            },
          },
        },
      });
    }
  });
});

describe("the head pushed just before the watch", () => {
  const pushed = "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222";
  const previous = "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111";
  // For about 2 s after a push, GitHub still reports the previous head and
  // that head's merge state; both reads of the first snapshot see it.
  const lagging = (): GitHubReader => {
    const reader = fakeReader({
      facts: { headRefOid: pushed },
      commitRollups: [
        { oid: previous, state: null },
        { oid: pushed, state: "SUCCESS" },
      ],
    });
    let reads = 0;
    return {
      ...reader,
      async pullRequest(requested) {
        reads += 1;
        const facts = await reader.pullRequest(requested);
        return reads <= 2
          ? {
              ...facts,
              headRefOid: previous,
              mergeable: "CONFLICTING",
              mergeStateStatus: "DIRTY",
            }
          : facts;
      },
    };
  };
  const watch = async (
    polling: Partial<PollingOptions>,
    statusOnly = false
  ) => {
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(lagging(), clock, emitted),
      contexts: [context(41)],
      mode: "single",
      statusOnly,
      options: { ...options, ...polling },
    });
    return { verdict, emitted: kinds(emitted) };
  };

  it("retries until GitHub reports the pushed head, instead of reporting the previous head's conflict", async () => {
    const { verdict, emitted } = await watch({ expectedHead: pushed });
    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted.every((kind) => kind === "RETRY")).toBe(true);
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  it("matches the pushed head by a short SHA", async () => {
    const { verdict } = await watch({ expectedHead: pushed.slice(0, 7) });
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  it("follows a later push once GitHub has reported the pushed head", async () => {
    const later = "cccc3333cccc3333cccc3333cccc3333cccc3333";
    const base = fakeReader({
      facts: { headRefOid: later },
      commitRollups: [
        { oid: pushed, state: null },
        { oid: later, state: "SUCCESS" },
      ],
    });
    let reads = 0;
    // The first snapshot sees the pushed head before GitHub has computed its
    // mergeability; a later push lands before the next poll.
    const moving: GitHubReader = {
      ...base,
      async pullRequest(requested) {
        reads += 1;
        const facts = await base.pullRequest(requested);
        return reads <= 2
          ? {
              ...facts,
              headRefOid: pushed,
              mergeable: "UNKNOWN",
              mergeStateStatus: "UNKNOWN",
            }
          : facts;
      },
    };
    const clock = ticking();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runSimple({
      dependencies: dependencies(moving, clock, emitted),
      contexts: [context(41)],
      mode: "single",
      statusOnly: false,
      options: { ...options, expectedHead: pushed },
    });
    expect(kinds(emitted)).toEqual(["WAITING:mergeability-unknown"]);
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
  });

  it("gives a status-only read the pushed head's row", async () => {
    const { verdict, emitted } = await watch({ expectedHead: pushed }, true);
    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted.every((kind) => kind === "RETRY")).toBe(true);
    expect(verdict).toMatchObject({
      kind: "STATUS",
      rows: [
        {
          kind: "open",
          facts: { headRefOid: pushed, mergeStateStatus: "CLEAN" },
        },
      ],
    });
  });

  it("names both heads in the retry", async () => {
    await expect(
      readSnapshot({
        reader: lagging(),
        context: context(41),
        pendingHistory: "include",
        allowDraft: false,
        expectedHead: pushed,
      })
    ).rejects.toMatchObject({
      failure: {
        kind: "snapshot-changed",
        retryable: true,
        detail: `GitHub reports head ${previous}, not the expected head ${pushed}`,
      },
    });
  });
});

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
  ) => ({
    workflow_id: 16241122,
    check_suite_id: overrides.id + 1000,
    event: "pull_request",
    head_sha: head,
    status: "completed",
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
        return poll === 1
          ? [{ workflow_runs: [alone] }]
          : [{ workflow_runs: [followerDone, alone] }];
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
        if (poll === 1) return [{ workflow_runs: [attempt1] }];
        if (poll === 2) return [{ workflow_runs: [attempt2] }];
        return [{ workflow_runs: [followerPassed, attempt2] }];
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
