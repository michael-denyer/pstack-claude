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

// No check read shows a suite with no runs, such as a fork workflow waiting for
// maintainer approval, so the head's suites are read before its CI counts as
// clean or absent.
export async function resolveHeadChecks(
  reader: GitHubReader,
  facts: Pick<LandingRevision, "context" | "headRefOid">,
  expectedApps: readonly string[] = []
): Promise<CheckRead & { readonly queuedWithoutRuns: readonly SuiteApp[] }> {
  const read = await withoutReplacedCancels(
    reader,
    facts,
    await resolveChecks(reader, facts.context)
  );
  if (
    read.checks.some(
      (check) => check.kind === "failed" || check.kind === "pending"
    )
  )
    return { ...read, queuedWithoutRuns: [] };
  const suites = await reader.unsettledSuites(
    facts.context,
    facts.headRefOid,
    read.kind,
    expectedApps
  );
  const { queuedWithoutRuns } = suites;
  const checks = nonEmpty(suites.checks);
  if (checks === null) return { ...read, queuedWithoutRuns };
  return read.kind === "reported"
    ? { ...read, checks: [...read.checks, ...checks], queuedWithoutRuns }
    : { kind: "reported", source: "check-suites", checks, queuedWithoutRuns };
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
// run, stays failed. When another check failed, the verdict is already
// decided and the runs go unread.
async function withoutReplacedCancels(
  reader: GitHubReader,
  facts: Pick<LandingRevision, "context" | "headRefOid">,
  read: CheckRead
): Promise<CheckRead> {
  if (
    read.kind !== "reported" ||
    read.checks.every((check) => cancelledRunId(check) === null) ||
    read.checks.some(
      (check) => check.kind === "failed" && cancelledRunId(check) === null
    )
  )
    return read;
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
      return [check];
    })
  );
  return checks === null ? read : { ...read, checks };
}
