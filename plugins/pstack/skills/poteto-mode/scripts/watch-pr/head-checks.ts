import { resolveChecks } from "./github.ts";
import type { LandingRevision } from "./landing.ts";
import {
  nonEmpty,
  type Check,
  type CheckRead,
  type GitHubReader,
  type SuiteApp,
} from "./types.ts";
import { replacedRunIds } from "./workflow-runs.ts";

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
const runIdOf = (check: Check): number | null => {
  const match = RUN_ID.exec(check.link);
  return match === null ? null : Number(match[1]);
};

// gh lists a job of a cancelled workflow run when no job of a later run has
// its name, as when the run was cancelled before its matrix expanded. A later
// run of the same workflow and event on the head that succeeded or is still
// running replaces it, as it replaces a cancelled suite, and its own checks
// then decide. A cancelled check that is not shown to be replaced stays failed.
async function withoutReplacedCancels(
  reader: GitHubReader,
  facts: Pick<LandingRevision, "context" | "headRefOid">,
  read: CheckRead
): Promise<CheckRead> {
  const cancelled = read.checks.filter(
    (check) =>
      check.kind === "failed" &&
      check.reportedState === "CANCELLED" &&
      runIdOf(check) !== null
  );
  if (read.kind !== "reported" || cancelled.length === 0) return read;
  const replaced = replacedRunIds(
    await reader.workflowRunPages(facts.context, facts.headRefOid),
    facts.headRefOid
  );
  const checks = nonEmpty(
    read.checks.filter(
      (check) =>
        !cancelled.includes(check) || !replaced.has(runIdOf(check) ?? 0)
    )
  );
  return checks === null ? read : { ...read, checks };
}
