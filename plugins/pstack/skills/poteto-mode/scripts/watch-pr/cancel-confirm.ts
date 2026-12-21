import type { HeadChecks } from "./head-checks.ts";
import type { LandingRevision } from "./landing.ts";
import type * as T from "./types.ts";
import { nonEmpty } from "./types.ts";

type Head = Pick<LandingRevision, "context" | "headRefOid">;

/** A cancelled run attempt that no later run follows, or a commit rollup that still counts a replaced cancel. */
export type CancelId = `unfollowed:${number}:${number}` | "replaced-rollup";

export interface CancelConfirmer {
  /** Pure check: true while `cancelId` has already been observed on `head` in an accepted snapshot. */
  isActive(head: Head, cancelId: CancelId): boolean;
  /** Pure check: true once `cancelId` has persisted on `head` for the confirmation window across accepted snapshots. */
  isConfirmed(head: Head, cancelId: CancelId): boolean;
  /** Commit the active confirmation IDs of an accepted snapshot, clearing any that are no longer active. */
  observe(head: Head, activeCancelIds: ReadonlySet<CancelId>): void;
}

export const alwaysConfirmsCancel: CancelConfirmer = {
  isActive: () => false,
  isConfirmed: () => true,
  observe: () => {},
};

// GitHub's actions/runs?head_sha= listing can lag several seconds behind a new
// cancel-in-progress replacement run (#718). Hold an unfollowed cancelled run
// pending across polls for this window before failing the watch on it.
export const CANCEL_CONFIRM_SECONDS = 15;
export function cancelConfirmer(clock: {
  readonly now: () => number;
}): CancelConfirmer {
  const firstSeen = new Map<
    T.PrNumber,
    {
      readonly headRefOid: string;
      readonly entries: ReadonlyMap<CancelId, number>;
    }
  >();
  return {
    isActive(head, cancelId) {
      const prior = firstSeen.get(head.context.number);
      return (
        prior?.headRefOid === head.headRefOid && prior.entries.has(cancelId)
      );
    },
    isConfirmed(head, cancelId) {
      const prior = firstSeen.get(head.context.number);
      if (prior?.headRefOid !== head.headRefOid) return false;
      const seenAt = prior.entries.get(cancelId);
      return (
        seenAt !== undefined && clock.now() - seenAt >= CANCEL_CONFIRM_SECONDS
      );
    },
    observe(head, activeCancelIds) {
      if (activeCancelIds.size === 0) {
        firstSeen.delete(head.context.number);
        return;
      }
      const now = clock.now();
      const prior = firstSeen.get(head.context.number);
      const entries = new Map<CancelId, number>();
      for (const cancelId of activeCancelIds) {
        const seenAt =
          prior?.headRefOid === head.headRefOid
            ? prior.entries.get(cancelId)
            : undefined;
        entries.set(cancelId, seenAt ?? now);
      }
      firstSeen.set(head.context.number, {
        headRefOid: head.headRefOid,
        entries,
      });
    },
  };
}

/** CI decided by a cancel that GitHub's FAILURE rollup may still count, and the IDs to observe. */
export interface CancelLag {
  readonly ci: T.CiState;
  readonly activeCancelIds: ReadonlySet<CancelId>;
}

/** Reads a head with no failed check. Null when no cancel explains the rollup. */
export async function readCancelLag(args: {
  readonly reader: T.GitHubReader;
  readonly facts: Head;
  readonly checks: Extract<HeadChecks, { readonly kind: "reported" }>;
  readonly pending: T.NonEmpty<T.PendingCheck> | null;
  readonly github: T.GitHubMergeAssessment;
  readonly hadPreviousPassingCi: boolean;
  readonly confirmCancel: CancelConfirmer;
  readonly expectedApps?: readonly string[];
}): Promise<CancelLag | null> {
  const { facts, checks, pending, github, confirmCancel } = args;
  if (github.kind !== "refused" || github.headRollupState !== "FAILURE")
    return null;
  const base = {
    source: checks.source,
    all: checks.checks,
    hadPreviousPassingCi: args.hadPreviousPassingCi,
  };
  if (pending !== null) {
    if (!pending.some((check) => check.reportedState === "CANCELLED"))
      return null;
    // A held-pending cancelled check can itself make the rollup FAILURE,
    // but check zero-run suites before deferring so an independent approval
    // gate or startup_failure is not masked behind a stuck follower.
    const suites = await args.reader.unsettledSuites(
      facts.context,
      facts.headRefOid,
      checks.kind,
      args.expectedApps ?? []
    );
    const failed = nonEmpty(
      suites.checks.filter(
        (check): check is T.FailedCheck & T.SuiteCheck =>
          check.kind === "failed"
      )
    );
    return {
      ci:
        failed === null
          ? { ...base, kind: "ci-pending", failed: [], pending }
          : {
              ...base,
              all: [...checks.checks, ...suites.checks],
              kind: "ci-failing",
              failed,
              pending,
              github,
            },
      activeCancelIds: checks.unfollowedCancelIds,
    };
  }
  // A replaced cancel dropped beside an unrelated passing check can still
  // lag in GitHub's commit rollup even after the cancelled row disappears
  // from gh pr checks. Confirm across polls before failing as
  // ci-github-rejected (suites were already read by resolveHeadChecks).
  if (
    checks.replacedCancels.length === 0 &&
    !confirmCancel.isActive(facts, "replaced-rollup")
  )
    return null;
  const waiting = nonEmpty(
    checks.replacedCancels.map(
      (check): T.PendingCheck => ({
        ...check,
        kind: "pending",
        description:
          "cancelled check replaced; waiting for commit rollup to update",
      })
    )
  ) ?? [
    {
      kind: "pending" as const,
      name: "commit rollup",
      reportedState: "CANCELLED",
      description: "waiting for commit rollup to update after replaced cancel",
      link: "",
      workflow: "",
    },
  ];
  return {
    ci: confirmCancel.isConfirmed(facts, "replaced-rollup")
      ? {
          ...base,
          kind: "ci-github-rejected",
          failed: [],
          pending: [],
          github,
        }
      : { ...base, kind: "ci-pending", failed: [], pending: waiting },
    activeCancelIds: new Set([
      ...checks.unfollowedCancelIds,
      "replaced-rollup",
    ]),
  };
}
