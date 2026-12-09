import { resolveChecks } from "./github.ts";
import type { LandingRevision } from "./landing.ts";
import {
  nonEmpty,
  type Check,
  type CheckRead,
  type GitHubReader,
  type SuiteApp,
} from "./types.ts";
import { headRunStates } from "./workflow-runs.ts";

export interface CancelConfirmer {
  /** Pure check: true once `cancelId` has persisted on `head` for the confirmation window across accepted snapshots. */
  isConfirmed(
    head: Pick<LandingRevision, "context" | "headRefOid">,
    cancelId: string
  ): boolean;
  /** Commit the active confirmation IDs of an accepted snapshot, clearing any that are no longer active. */
  observe(
    head: Pick<LandingRevision, "context" | "headRefOid">,
    activeCancelIds: ReadonlySet<string>
  ): void;
}

const alwaysConfirmsCancel: CancelConfirmer = {
  isConfirmed: () => true,
  observe: () => {},
};

// No check read shows a suite with no runs, such as a fork workflow waiting for
// maintainer approval, so the head's suites are read before its CI counts as
// clean or absent.
export async function resolveHeadChecks(
  reader: GitHubReader,
  facts: Pick<LandingRevision, "context" | "headRefOid">,
  expectedApps: readonly string[] = [],
  confirmCancel: CancelConfirmer = alwaysConfirmsCancel
): Promise<
  CheckRead & {
    readonly queuedWithoutRuns: readonly SuiteApp[];
    readonly unfollowedCancelIds: ReadonlySet<string>;
    readonly replacedCancels: readonly Check[];
    readonly replacedCancelIds: ReadonlySet<string>;
  }
> {
  const {
    read,
    unfollowedCancelIds,
    replacedCancels,
    replacedCancelIds,
    allReplaced,
  } = await withoutReplacedCancels(
    reader,
    facts,
    await resolveChecks(reader, facts.context),
    confirmCancel
  );
  if (
    !allReplaced &&
    read.checks.some(
      (check) => check.kind === "failed" || check.kind === "pending"
    )
  )
    return {
      ...read,
      queuedWithoutRuns: [],
      unfollowedCancelIds,
      replacedCancels,
      replacedCancelIds,
    };
  const suites = await reader.unsettledSuites(
    facts.context,
    facts.headRefOid,
    read.kind,
    expectedApps
  );
  const { queuedWithoutRuns } = suites;
  const suiteChecks = nonEmpty(suites.checks);
  if (allReplaced) {
    // If every listed check was replaced by a newer run, prefer any suite
    // check (such as a zero-job startup_failure) before falling back to
    // synthetic pending while a successful replacement's jobs appear.
    if (suiteChecks !== null)
      return {
        kind: "reported",
        source: "check-suites",
        checks: suiteChecks,
        queuedWithoutRuns,
        unfollowedCancelIds,
        replacedCancels,
        replacedCancelIds,
      };
    const waiting = nonEmpty(
      replacedCancels.map(
        (check): Check => ({
          ...check,
          kind: "pending",
          description: "cancelled check replaced by a newer run not yet listed",
        })
      )
    );
    return {
      ...(waiting === null || read.kind !== "reported"
        ? read
        : { ...read, checks: waiting }),
      queuedWithoutRuns,
      unfollowedCancelIds,
      replacedCancels,
      replacedCancelIds,
    };
  }
  if (suiteChecks === null)
    return {
      ...read,
      queuedWithoutRuns,
      unfollowedCancelIds,
      replacedCancels,
      replacedCancelIds,
    };
  return read.kind === "reported"
    ? {
        ...read,
        checks: [...read.checks, ...suiteChecks],
        queuedWithoutRuns,
        unfollowedCancelIds,
        replacedCancels,
        replacedCancelIds,
      }
    : {
        kind: "reported",
        source: "check-suites",
        checks: suiteChecks,
        queuedWithoutRuns,
        unfollowedCancelIds,
        replacedCancels,
        replacedCancelIds,
      };
}

const RUN_ID = /\/actions\/runs\/(\d+)(?:\/|$)/;
const cancelledRunId = (check: Check): number | null => {
  if (check.kind !== "failed" || check.reportedState !== "CANCELLED")
    return null;
  const match = RUN_ID.exec(check.link);
  return match === null ? null : Number(match[1]);
};

// gh lists a job of a cancelled workflow run when no job of a later run has
// its name, as when the run was cancelled before its matrix expanded, or when
// cancel-in-progress cancelled it and the later run has not started that job
// yet. A later run of the same workflow and event on the head that finished,
// by succeeding or failing to start, replaces it, and its own checks then
// decide. While the cancelled run or a later run is still going, the check is
// pending: cancel-in-progress cancels jobs before the runs list shows the
// later run, and gh lists only the jobs a run has started. A cancelled check
// whose run finished with nothing following it, as when someone cancelled the
// run, stays failed once confirmed across polls. When every listed check was
// replaced, the caller checks suites first (so a zero-job startup_failure
// still fails) and otherwise holds them pending rather than restoring stale
// failures. When another check failed, the verdict is already decided and the
// runs go unread.
async function withoutReplacedCancels(
  reader: GitHubReader,
  facts: Pick<LandingRevision, "context" | "headRefOid">,
  read: CheckRead,
  confirmCancel: CancelConfirmer
): Promise<{
  readonly read: CheckRead;
  readonly unfollowedCancelIds: ReadonlySet<string>;
  readonly replacedCancels: readonly Check[];
  readonly replacedCancelIds: ReadonlySet<string>;
  readonly allReplaced: boolean;
}> {
  const unfollowedCancelIds = new Set<string>();
  const replacedCancels: Check[] = [];
  const replacedCancelIds = new Set<string>();
  if (
    read.kind !== "reported" ||
    read.checks.every((check) => cancelledRunId(check) === null) ||
    read.checks.some(
      (check) => check.kind === "failed" && cancelledRunId(check) === null
    )
  )
    return {
      read,
      unfollowedCancelIds,
      replacedCancels,
      replacedCancelIds,
      allReplaced: false,
    };
  const { replaced, unfinished, attempts } = headRunStates(
    await reader.workflowRunPages(facts.context, facts.headRefOid),
    facts.headRefOid
  );
  const checks = nonEmpty(
    read.checks.flatMap((check): Check[] => {
      const runId = cancelledRunId(check);
      if (runId === null) return [check];
      const attempt = attempts.get(runId) ?? 0;
      if (replaced.has(runId)) {
        replacedCancels.push(check);
        replacedCancelIds.add(`replaced:${runId}:${attempt}`);
        return [];
      }
      if (unfinished.has(runId))
        return [
          {
            ...check,
            kind: "pending",
            description: "cancelled while its workflow is still running",
          },
        ];
      const cancelId = `unfollowed:${runId}:${attempt}`;
      unfollowedCancelIds.add(cancelId);
      if (!confirmCancel.isConfirmed(facts, cancelId))
        return [
          {
            ...check,
            kind: "pending",
            description:
              "cancelled check waiting to confirm no replacement run",
          },
        ];
      return [check];
    })
  );
  if (checks !== null)
    return {
      read: { ...read, checks },
      unfollowedCancelIds,
      replacedCancels,
      replacedCancelIds,
      allReplaced: false,
    };
  return {
    read,
    unfollowedCancelIds,
    replacedCancels,
    replacedCancelIds,
    allReplaced: replacedCancels.length > 0,
  };
}
