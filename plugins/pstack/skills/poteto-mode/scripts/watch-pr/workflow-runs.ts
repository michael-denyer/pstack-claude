import type { ParsedSuiteRead } from "./check-suites.ts";
import { isRecord, missing } from "./query-error.ts";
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

function string(value: unknown, path: string): string {
  if (typeof value !== "string") missing(path, value);
  return value;
}

function optionalString(value: unknown, path: string): string | null {
  return value === null ? null : string(value, path);
}

function optionalPositiveInteger(
  value: unknown,
  path: string,
  fallback: number
): number {
  return value === undefined ? fallback : positiveInteger(value, path);
}

function optionalIsoDate(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  const text = string(value, path);
  if (!Number.isFinite(Date.parse(text))) missing(path, text);
  return text;
}

function workflowDisplayName(run: Record<string, unknown>): string {
  for (const candidate of [run.name, run.display_title, run.path])
    if (typeof candidate === "string" && candidate.trim() !== "")
      return candidate.trim();
  return missing("workflow run.name", run.name);
}

function parseWorkflowRun(run: Record<string, unknown>): WorkflowRun {
  const createdAt = string(run.created_at, "workflow run.created_at");
  if (!Number.isFinite(Date.parse(createdAt)))
    missing("workflow run.created_at", createdAt);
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
function runsOnHead(pages: unknown, head: string): WorkflowRun[] {
  if (!Array.isArray(pages) || pages.length === 0)
    missing("workflow run pages", pages);
  const runs: WorkflowRun[] = [];
  for (const page of pages) {
    if (!isRecord(page)) missing("workflow_runs", page);
    if (!("workflow_runs" in page)) missing("workflow_runs");
    if (!Array.isArray(page.workflow_runs))
      missing("workflow_runs", page.workflow_runs);
    for (const value of page.workflow_runs) {
      if (!isRecord(value)) missing("workflow run", value);
      const run = parseWorkflowRun(value);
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

// The runs on `head` whose outcome a later run of the same workflow and event
// decides, or may still decide. resolveWorkflowRunChecks also counts a run
// still in progress as superseding, and hides a cancelled suite beside an
// earlier success; this does neither.
export function headRunStates(pages: unknown, head: string): HeadRunStates {
  const runs = runsOnHead(pages, head).sort(compareRuns);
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

// The suites on `head` of an agent's workflow, such as Copilot's code review,
// which gh pr checks leaves out. A run with no path is not an agent's.
export function agentSuiteIds(
  pages: unknown,
  head: string
): ReadonlySet<number> {
  return new Set(
    runsOnHead(pages, head)
      .filter((run) => run.path.startsWith("dynamic/agents/"))
      .map((run) => run.checkSuiteId)
  );
}

// Check suites with a zero-run startup_failure cannot name the workflow or
// event, so Actions workflow runs supply the identity while the already-parsed
// suite evidence proves the zero-run case. Sorting runs chronologically makes
// superseding independent of the API's newest-first order: only a later
// pending run, success, or startup_failure supersedes an earlier run for the
// same workflow, event, and head.
export function resolveWorkflowRunChecks(
  pages: unknown,
  suites: ParsedSuiteRead,
  head: string
): WorkflowRunResolution {
  if (!Array.isArray(pages) || pages.length === 0)
    missing("workflow run pages", pages);
  const startupSuiteIds: number[] = [];
  for (const suite of suites.startupFailureSuites) {
    if (suite.latestCheckRunsCount === null)
      missing("check suite.latest_check_runs_count", suite.rawRunsCount);
    if (suite.id === null) missing("check suite.id", suite.rawId);
    startupSuiteIds.push(suite.id);
  }
  const runs: WorkflowRun[] = [];
  for (const run of runsOnHead(pages, head)) {
    if (!suites.actionsSuites.has(run.checkSuiteId)) continue;
    if (run.status === "completed") {
      if (run.conclusion === null)
        missing("workflow run.conclusion of a completed run", run.conclusion);
      if (!KNOWN_COMPLETED_CONCLUSIONS.has(run.conclusion))
        missing("workflow run.conclusion", run.conclusion);
    }
    runs.push(run);
  }
  const matchedSuiteIds = new Set(runs.map((run) => run.checkSuiteId));
  for (const suiteId of startupSuiteIds)
    if (!matchedSuiteIds.has(suiteId))
      missing("workflow runs for failed check suite", suiteId);
  runs.sort(compareRuns);
  const latest = new Map<string, WorkflowRun>();
  for (const run of runs) {
    const identity = runIdentity(run);
    if (!latest.has(identity) || canSupersede(run)) latest.set(identity, run);
  }
  const checks: SuiteCheck[] = [];
  const ownedSuiteIds = new Set<number>();
  for (const run of latest.values()) {
    const details = {
      source: "check-suites" as const,
      name: `${run.name} workflow`,
      description: "",
      link: run.link,
      workflow: run.name,
    };
    if (canSupersede(run)) ownCorrelatedSuites(ownedSuiteIds, runs, run);
    if (run.status !== "completed") {
      checks.push({
        ...details,
        kind: "pending",
        reportedState: run.status.toUpperCase(),
        description: "has not finished",
      });
      continue;
    }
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
