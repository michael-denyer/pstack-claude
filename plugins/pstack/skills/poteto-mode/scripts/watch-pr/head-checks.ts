import { resolveChecks } from "./github.ts";
import type { LandingRevision } from "./landing.ts";
import {
  nonEmpty,
  type Check,
  type CheckRead,
  type GitHubReader,
  type SuiteApp,
} from "./types.ts";
import { followedRunIds, replacedRunIds } from "./workflow-runs.ts";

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

// A cancelled run is the newest run of its check for a few seconds after a
// re-trigger cancels it and before the replacement run exists, as when the
// workflow sets cancel-in-progress and the trigger lands right after a push.
// While the head's other checks are still running, that cancelled check is
// not a failure yet: the replacement may still report. Once the rest of the
// head settles, the cancelled check still fails. A cancelled check a later
// run of its workflow already follows stays failed, since the replacement is
// known to be running, and one whose link names no run stays failed, since
// no run can place it.
function pendingWhileHeadRuns(
  read: CheckRead,
  followed: ReadonlySet<number>
): CheckRead {
  if (
    read.kind !== "reported" ||
    !read.checks.some((check) => check.kind === "pending")
  )
    return read;
  const failed = read.checks.filter(
    (check): check is Extract<Check, { readonly kind: "failed" }> =>
      check.kind === "failed"
  );
  if (
    failed.length === 0 ||
    failed.some((check) => {
      const runId = cancelledRunId(check);
      return (
        check.reportedState !== "CANCELLED" ||
        runId === null ||
        followed.has(runId)
      );
    })
  )
    return read;
  const checks = nonEmpty(
    read.checks.map((check): Check =>
      check.kind === "failed" ? { ...check, kind: "pending" } : check
    )
  );
  return checks === null ? read : { ...read, checks };
}

// gh lists a job of a cancelled workflow run when no job of a later run has
// its name, as when the run was cancelled before its matrix expanded. A later
// run of the same workflow and event on the head that finished, by succeeding
// or failing to start, replaces it, and its own checks then decide. A
// cancelled check that is not shown to be replaced stays failed. When another
// check failed, the verdict is already decided and the runs go unread.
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
  const pages = await reader.workflowRunPages(facts.context, facts.headRefOid);
  const replaced = replacedRunIds(pages, facts.headRefOid);
  const checks = nonEmpty(
    read.checks.filter((check) => {
      const runId = cancelledRunId(check);
      return runId === null || !replaced.has(runId);
    })
  );
  const settled = checks === null ? read : { ...read, checks };
  return pendingWhileHeadRuns(settled, followedRunIds(pages, facts.headRefOid));
}
