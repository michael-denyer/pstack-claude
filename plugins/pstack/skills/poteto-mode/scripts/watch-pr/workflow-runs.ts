import type { ParsedSuiteRead } from "./check-suites.ts";
import {
  list,
  missing,
  optionalString,
  record,
  string,
} from "./query-error.ts";
import type { SuiteCheck, SuiteRead } from "./types.ts";

interface WorkflowRun {
  readonly id: number;
  readonly workflowId: number;
  readonly checkSuiteId: number;
  readonly event: string;
  readonly headSha: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly createdAt: string;
  readonly runAttempt: number;
  readonly runStartedAt: string | null;
  readonly updatedAt: string | null;
  readonly name: string;
  readonly path: string;
  readonly link: string;
}

// The fields that decide where a run sorts. replay/record.ts builds one from
// raw gh output, so the run histories it prints as evidence use compareRuns.
export type RunOrderKey = Pick<
  WorkflowRun,
  | "id"
  | "status"
  | "conclusion"
  | "createdAt"
  | "runAttempt"
  | "runStartedAt"
  | "updatedAt"
>;

/** The Actions workflow runs of one head, as parseWorkflowRunPages reads them. */
export type HeadRuns = readonly WorkflowRun[];

export interface WorkflowRunResolution {
  readonly checks: readonly SuiteCheck[];
  readonly ownedSuiteIds: ReadonlySet<number>;
}

const STARTUP_FAILURE = "startup_failure";
const KNOWN_COMPLETED_CONCLUSIONS = new Set([
  "success",
  "neutral",
  "skipped",
  "action_required",
  "failure",
  STARTUP_FAILURE,
  "timed_out",
  "cancelled",
  "stale",
]);

function positiveInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    return missing(path, value);
  return value;
}

function optionalPositiveInteger(
  value: unknown,
  path: string,
  fallback: number
): number {
  return value === undefined ? fallback : positiveInteger(value, path);
}

function isoDate(value: unknown, path: string): string {
  const text = string(value, path);
  if (!Number.isFinite(Date.parse(text))) missing(path, text);
  return text;
}

function optionalIsoDate(value: unknown, path: string): string | null {
  return value === undefined || value === null ? null : isoDate(value, path);
}

function workflowDisplayName(run: Record<string, unknown>): string {
  for (const candidate of [run.name, run.display_title, run.path])
    if (typeof candidate === "string" && candidate.trim() !== "")
      return candidate.trim();
  return missing("workflow run.name", run.name);
}

function parseWorkflowRun(run: Record<string, unknown>): WorkflowRun {
  const createdAt = isoDate(run.created_at, "workflow run.created_at");
  const status = string(run.status, "workflow run.status").toLowerCase();
  const conclusion =
    optionalString(run.conclusion, "workflow run.conclusion")?.toLowerCase() ??
    null;
  return {
    id: positiveInteger(run.id, "workflow run.id"),
    workflowId: positiveInteger(run.workflow_id, "workflow run.workflow_id"),
    checkSuiteId: positiveInteger(
      run.check_suite_id,
      "workflow run.check_suite_id"
    ),
    event: string(run.event, "workflow run.event").toLowerCase(),
    headSha: string(run.head_sha, "workflow run.head_sha"),
    status,
    conclusion,
    createdAt,
    runAttempt: optionalPositiveInteger(
      run.run_attempt,
      "workflow run.run_attempt",
      1
    ),
    runStartedAt: optionalIsoDate(
      run.run_started_at,
      "workflow run.run_started_at"
    ),
    updatedAt: optionalIsoDate(run.updated_at, "workflow run.updated_at"),
    name: workflowDisplayName(run),
    path: typeof run.path === "string" ? run.path : "",
    link:
      typeof run.html_url === "string"
        ? run.html_url
        : typeof run.url === "string"
          ? run.url
          : "",
  };
}

// A re-run attempt keeps attempt 1's created_at while advancing run_started_at
// (falling back to updated_at only when run_started_at is null, such as a
// queued re-run or a zero-job startup_failure). Attempt 1 keeps created_at so
// runner scheduling delay does not reorder two initial runs, and updated_at is
// never used once run_started_at is set so late cancel updates cannot move an
// older re-run ahead of the run that cancelled it.
function runOrderTime(run: RunOrderKey): number {
  const created = Date.parse(run.createdAt);
  if (run.runAttempt <= 1) return created;
  if (run.runStartedAt !== null)
    return Math.max(created, Date.parse(run.runStartedAt));
  if (run.updatedAt !== null)
    return Math.max(created, Date.parse(run.updatedAt));
  return created;
}

// Strict total-order tie-break key within the same second: attempt-1 runs
// (and cancelled re-runs) sort by monotonic id in bucket 0; a non-cancelled
// re-run (older id, attempt > 1) sorts in bucket 1 so it follows a same-second
// cancelled attempt-1 run without breaking transitivity or reordering two
// attempt-1 runs.
const sameSecondBucket = (run: RunOrderKey): number =>
  run.runAttempt > 1 &&
  !(run.status === "completed" && run.conclusion === "cancelled")
    ? 1
    : 0;

export function compareRuns(left: RunOrderKey, right: RunOrderKey): number {
  const timeDiff = runOrderTime(left) - runOrderTime(right);
  if (timeDiff !== 0) return timeDiff;
  const bucketDiff = sameSecondBucket(left) - sameSecondBucket(right);
  return bucketDiff !== 0 ? bucketDiff : left.id - right.id;
}

function runIdentity(run: WorkflowRun): string {
  return `${run.workflowId}:${run.event}:${run.headSha}`;
}

function canSupersede(candidate: WorkflowRun): boolean {
  return (
    candidate.status !== "completed" ||
    candidate.conclusion === "success" ||
    candidate.conclusion === STARTUP_FAILURE
  );
}

function ownCorrelatedSuites(
  ownedSuiteIds: Set<number>,
  runs: readonly WorkflowRun[],
  target: WorkflowRun
): void {
  const identity = runIdentity(target);
  for (const run of runs)
    if (runIdentity(run) === identity) ownedSuiteIds.add(run.checkSuiteId);
}

// Every run in the pages of an `actions/runs?head_sha=` read, which must all
// be on `head`.
export function parseWorkflowRunPages(pages: unknown, head: string): HeadRuns {
  if (!Array.isArray(pages) || pages.length === 0)
    missing("workflow run pages", pages);
  const runs: WorkflowRun[] = [];
  for (const page of pages) {
    const rows = record(page, "workflow_runs").workflow_runs;
    for (const value of list(rows, "workflow_runs")) {
      const run = parseWorkflowRun(record(value, "workflow run"));
      if (run.headSha !== head)
        missing(
          "workflow run.head_sha must match the queried head",
          run.headSha
        );
      runs.push(run);
    }
  }
  return runs;
}

export interface HeadRunStates {
  /** Runs a later, finished run of the same workflow and event supersedes. */
  readonly replaced: ReadonlySet<number>;
  /** Runs, not replaced, that have not finished, or that a later, unfinished run of the same workflow and event follows. */
  readonly unfinished: ReadonlySet<number>;
  /** Latest known attempt number for each run ID on the head. */
  readonly attempts: ReadonlyMap<number, number>;
}

// The runs whose outcome a later run of the same workflow and event decides, or
// may still decide. resolveWorkflowRunChecks also counts a run still in progress
// as superseding, and hides a cancelled suite beside an earlier success; this
// does neither.
export function headRunStates(headRuns: HeadRuns): HeadRunStates {
  const runs = headRuns.toSorted(compareRuns);
  const replaced = new Set<number>();
  const unfinished = new Set<number>();
  const attempts = new Map<number, number>();
  runs.forEach((run, index) => {
    attempts.set(run.id, run.runAttempt);
    const later = runs
      .slice(index + 1)
      .filter((candidate) => runIdentity(candidate) === runIdentity(run));
    if (
      later.some(
        (candidate) =>
          candidate.status === "completed" && canSupersede(candidate)
      )
    )
      replaced.add(run.id);
    else if (
      [run, ...later].some((candidate) => candidate.status !== "completed")
    )
      unfinished.add(run.id);
  });
  return { replaced, unfinished, attempts };
}

const isAgentRun = (run: WorkflowRun): boolean =>
  run.path.startsWith("dynamic/agents/");

// The suites of an agent's workflow, such as Copilot's code review, which gh pr
// checks leaves out. A run with no path is not an agent's.
export function agentSuiteIds(headRuns: HeadRuns): ReadonlySet<number> {
  return new Set(headRuns.filter(isAgentRun).map((run) => run.checkSuiteId));
}

// GitHub can list a run seconds after its suite, and until then a later run
// that replaced it may be missing too, so the read is retried. It also stops
// listing some runs for good: of 679 grafana/grafana heads with a cancelled
// run, 29 had a suite that failed to start and no run for it (2026-12-22). Past
// this age the suite is reported by itself.
export const UNLISTED_RUN_GRACE_MS = 120_000;

// Check suites with a zero-run startup_failure cannot name the workflow or
// event, so Actions workflow runs supply the identity while the already-parsed
// suite evidence proves the zero-run case. Sorting runs chronologically makes
// superseding independent of the API's newest-first order: only a later
// pending run, success, or startup_failure supersedes an earlier run for the
// same workflow, event, and head. now is the local clock against GitHub's
// timestamps: a clock fast by more than UNLISTED_RUN_GRACE_MS reports an
// unlisted run without a retry, and a slow one retries that much longer, which
// can use up the watch's query-error limit.
export function resolveWorkflowRunChecks(
  headRuns: HeadRuns,
  suites: ParsedSuiteRead,
  now: number
): WorkflowRunResolution {
  const startupSuites = new Map<number, unknown>();
  for (const suite of suites.startupFailureSuites) {
    if (suite.latestCheckRunsCount === null)
      missing("check suite.latest_check_runs_count", suite.rawRunsCount);
    if (suite.id === null) missing("check suite.id", suite.rawId);
    startupSuites.set(suite.id, suite.rawUpdatedAt);
  }
  const ownedSuiteIds = new Set<number>();
  const runs: WorkflowRun[] = [];
  for (const run of headRuns) {
    if (!suites.actionsSuites.has(run.checkSuiteId)) continue;
    if (isAgentRun(run)) {
      ownedSuiteIds.add(run.checkSuiteId);
      continue;
    }
    if (run.status === "completed") {
      if (run.conclusion === null)
        missing("workflow run.conclusion of a completed run", run.conclusion);
      if (!KNOWN_COMPLETED_CONCLUSIONS.has(run.conclusion))
        missing("workflow run.conclusion", run.conclusion);
    }
    runs.push(run);
  }
  const checks: SuiteCheck[] = [];
  const matchedSuiteIds = new Set(runs.map((run) => run.checkSuiteId));
  for (const suiteId of ownedSuiteIds) matchedSuiteIds.add(suiteId);
  for (const [suiteId, rawUpdatedAt] of startupSuites) {
    if (matchedSuiteIds.has(suiteId)) continue;
    const updatedAt = isoDate(rawUpdatedAt, "check suite.updated_at");
    if (now - Date.parse(updatedAt) <= UNLISTED_RUN_GRACE_MS)
      missing("workflow runs for failed check suite", suiteId);
    ownedSuiteIds.add(suiteId);
    checks.push({
      source: "check-suites",
      name: "GitHub Actions check suite",
      kind: "failed",
      reportedState: STARTUP_FAILURE.toUpperCase(),
      description:
        "failed to start; GitHub does not list its workflow run, so a later run may have replaced it",
      link: "",
      workflow: "",
    });
  }
  const startupIdentities = new Set<string>();
  for (const run of runs)
    if (startupSuites.has(run.checkSuiteId))
      startupIdentities.add(runIdentity(run));
  runs.sort(compareRuns);
  const latest = new Map<string, WorkflowRun>();
  for (const run of runs) {
    const identity = runIdentity(run);
    if (!latest.has(identity) || canSupersede(run)) latest.set(identity, run);
  }
  for (const [identity, run] of latest) {
    const details = {
      source: "check-suites" as const,
      name: `${run.name} workflow`,
      description: "",
      link: run.link,
      workflow: run.name,
    };
    if (run.status !== "completed") {
      const zeroRuns =
        suites.actionsSuites.get(run.checkSuiteId)?.latestCheckRunsCount === 0;
      if (!startupIdentities.has(identity) && !zeroRuns) continue;
      ownCorrelatedSuites(ownedSuiteIds, runs, run);
      checks.push({
        ...details,
        kind: "pending",
        reportedState: run.status.toUpperCase(),
        description: "has not finished",
      });
      continue;
    }
    if (canSupersede(run)) ownCorrelatedSuites(ownedSuiteIds, runs, run);
    if (run.conclusion !== STARTUP_FAILURE) continue;
    checks.push({
      ...details,
      kind: "failed",
      reportedState: run.conclusion.toUpperCase(),
      description: `concluded ${run.conclusion}`,
    });
  }
  return { checks, ownedSuiteIds };
}

export function mergeWorkflowRunChecks(
  suites: ParsedSuiteRead,
  workflowResolution: WorkflowRunResolution
): SuiteRead {
  return {
    checks: [
      ...suites.entries
        .filter(
          (entry) =>
            entry.suiteId === null ||
            !workflowResolution.ownedSuiteIds.has(entry.suiteId)
        )
        .map((entry) => entry.check),
      ...workflowResolution.checks,
    ],
    queuedWithoutRuns: suites.queuedWithoutRuns,
  };
}
