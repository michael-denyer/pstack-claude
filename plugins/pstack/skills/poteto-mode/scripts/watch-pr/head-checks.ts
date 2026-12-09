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
  /** Pure check: true once `runId` has stayed unfollowed on `head` for the confirmation window across accepted snapshots. */
  isConfirmed(
    head: Pick<LandingRevision, "context" | "headRefOid">,
    runId: number
  ): boolean;
  /** Commit the unfollowed cancelled run IDs of an accepted snapshot, clearing runs that are no longer unfollowed. */
  observe(
    head: Pick<LandingRevision, "context" | "headRefOid">,
    unfollowedRunIds: ReadonlySet<number>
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
    readonly unfollowedCancelRunIds: ReadonlySet<number>;
  }
> {
  const { read, unfollowedCancelRunIds } = await withoutReplacedCancels(
    reader,
    facts,
    await resolveChecks(reader, facts.context),
    confirmCancel
  );
  if (
    read.checks.some(
      (check) => check.kind === "failed" || check.kind === "pending"
    )
  )
    return { ...read, queuedWithoutRuns: [], unfollowedCancelRunIds };
  const suites = await reader.unsettledSuites(
    facts.context,
    facts.headRefOid,
    read.kind,
    expectedApps
  );
  const { queuedWithoutRuns } = suites;
  const checks = nonEmpty(suites.checks);
  if (checks === null)
    return { ...read, queuedWithoutRuns, unfollowedCancelRunIds };
  return read.kind === "reported"
    ? {
        ...read,
        checks: [...read.checks, ...checks],
        queuedWithoutRuns,
        unfollowedCancelRunIds,
      }
    : {
        kind: "reported",
        source: "check-suites",
        checks,
        queuedWithoutRuns,
        unfollowedCancelRunIds,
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
// replaced and the replacement's jobs are not listed yet, hold them pending
// rather than restoring the stale failures. When another check failed, the
// verdict is already decided and the runs go unread.
async function withoutReplacedCancels(
  reader: GitHubReader,
  facts: Pick<LandingRevision, "context" | "headRefOid">,
  read: CheckRead,
  confirmCancel: CancelConfirmer
): Promise<{
  readonly read: CheckRead;
  readonly unfollowedCancelRunIds: ReadonlySet<number>;
}> {
  const unfollowedCancelRunIds = new Set<number>();
  if (
    read.kind !== "reported" ||
    read.checks.every((check) => cancelledRunId(check) === null) ||
    read.checks.some(
      (check) => check.kind === "failed" && cancelledRunId(check) === null
    )
  )
    return { read, unfollowedCancelRunIds };
  const { replaced, unfinished } = headRunStates(
    await reader.workflowRunPages(facts.context, facts.headRefOid),
    facts.headRefOid
  );
  const checks = nonEmpty(
    read.checks.flatMap((check): Check[] => {
      const runId = cancelledRunId(check);
      if (runId === null) return [check];
      if (replaced.has(runId)) return [];
      if (unfinished.has(runId))
        return [
          {
            ...check,
            kind: "pending",
            description: "cancelled while its workflow is still running",
          },
        ];
      unfollowedCancelRunIds.add(runId);
      if (!confirmCancel.isConfirmed(facts, runId))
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
    return { read: { ...read, checks }, unfollowedCancelRunIds };
  // Every listed check was replaced by a newer finished run whose jobs have
  // not appeared in the check read yet: wait instead of restoring stale fails.
  const waiting = nonEmpty(
    read.checks.map(
      (check): Check => ({
        ...check,
        kind: "pending",
        description: "cancelled check replaced by a newer run not yet listed",
      })
    )
  );
  return {
    read: waiting === null ? read : { ...read, checks: waiting },
    unfollowedCancelRunIds,
  };
}
