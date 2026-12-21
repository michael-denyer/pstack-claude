import { describe, expect, it } from "bun:test";
import { fakeReader, pendingCheck } from "./fakes.test-helper.ts";
import {
  context,
  dependencies,
  kinds,
  options,
  ticking,
} from "./policy.port.test-helper.ts";
import { classifyPr, readSnapshot, runQueued, runSimple } from "./policy.ts";
import { noChecksConfirmer } from "./snapshot-guards.ts";
import type { GitHubReader, PollingOptions, ProgressVerdict } from "./types.ts";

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
