import { describe, expect, it } from "bun:test";
import { unsettledSuiteChecks } from "./check-suites.ts";
import { failedCheck, fakeReader, pendingCheck } from "./fakes.test-helper.ts";
import {
  context,
  dependencies,
  kinds,
  options,
  ticking,
} from "./policy.port.test-helper.ts";
import {
  classifyPr,
  queryBackoffSeconds,
  readSnapshot,
  runQueued,
  runSimple,
  selectTierMajorStackDecision,
} from "./policy.ts";
import type {
  GitHubReader,
  NonEmpty,
  PollingOptions,
  ProgressVerdict,
} from "./types.ts";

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

it("starts retries at a poll interval longer than the floor", () => {
  expect(queryBackoffSeconds(100, 1)).toBe(100);
});
