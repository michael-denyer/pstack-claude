import { isRecord, missing } from "./query-error.ts";
import { nonEmptyText } from "./landing.ts";
import type {
  CheckRead,
  PrContext,
  SuiteApp,
  SuiteCheck,
  SuiteRead,
} from "./types.ts";
import {
  agentSuiteIds,
  mergeWorkflowRunChecks,
  resolveWorkflowRunChecks,
  type HeadRuns,
} from "./workflow-runs.ts";

export interface ActionsSuiteEvidence {
  readonly id: number;
  readonly latestCheckRunsCount: number;
  readonly conclusion: string | null;
}

export interface StartupFailureSuite {
  readonly id: number | null;
  readonly rawId: unknown;
  readonly latestCheckRunsCount: number | null;
  readonly rawRunsCount: unknown;
  readonly rawUpdatedAt: unknown;
}

export interface SuiteCheckEntry {
  readonly suiteId: number | null;
  readonly check: SuiteCheck;
}

export interface RunningActionsSuite {
  readonly id: number;
  readonly status: string;
}

export interface ParsedSuiteRead {
  readonly entries: readonly SuiteCheckEntry[];
  readonly queuedWithoutRuns: readonly SuiteApp[];
  readonly actionsSuites: ReadonlyMap<number, ActionsSuiteEvidence>;
  readonly startupFailureSuites: readonly StartupFailureSuite[];
  /** Unfinished Actions suites with runs beside reported checks. */
  readonly runningActionsSuites: readonly RunningActionsSuite[];
}

// Between two jobs of a workflow run, gh can list only passed jobs while the
// run's suite is unfinished. The next job was created at most 11 s after the
// job it waited on finished, over 158 such jobs on grafana, n8n and pytorch
// (2026-12-04). GitHub can also
// leave a suite unfinished long after its last run: on 8 such suites the
// newest run had finished 6 to 116 days before.
export const BETWEEN_JOBS_MS = 120_000;

// A suite is still pending while its newest finish, or the start of a run
// still going, falls within BETWEEN_JOBS_MS. A queued run gets started_at
// when it is created. A suite with no finished run counts only while some
// run has not started, such as a queued run or one held by an environment or
// a concurrency group: the first jobs of a new or re-run workflow, created
// between the two reads. Once every run has started, status cannot tell that
// race from Copilot's code review, which gh does not list either, so such a
// suite is left out. Copilot's job also starts queued, so the reader drops
// its suite by workflow path. now is the local clock against GitHub's
// timestamps: a clock fast by more than BETWEEN_JOBS_MS reads every such
// suite clean, and a slow one holds a stuck suite pending that much longer.
export function betweenJobsCheck(
  suite: RunningActionsSuite,
  pages: unknown,
  now: number
): SuiteCheck | null {
  if (!Array.isArray(pages)) missing("check run pages", pages);
  let finished = false;
  let unstarted = false;
  let newest = -Infinity;
  for (const page of pages) {
    if (!isRecord(page) || !Array.isArray(page.check_runs))
      missing("check_runs", page);
    for (const run of page.check_runs) {
      if (!isRecord(run)) missing("check run", run);
      const status = nonEmptyText(run.status, "check run.status").toLowerCase();
      const done = status === "completed";
      finished ||= done;
      unstarted ||= !done && status !== "in_progress";
      const field = done ? "completed_at" : "started_at";
      const at = nonEmptyText(
        run[field],
        `check run.${field} of ${done ? "a completed" : "an unfinished"} run`
      );
      const time = Date.parse(at);
      if (!Number.isFinite(time)) missing(`check run.${field}`, at);
      newest = Math.max(newest, time);
    }
  }
  if ((!finished && !unstarted) || now - newest > BETWEEN_JOBS_MS) return null;
  return {
    kind: "pending",
    source: "check-suites",
    name: "GitHub Actions check suite",
    reportedState: suite.status.toUpperCase(),
    description: "has not finished",
    link: "",
    workflow: "",
  };
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

// Suites with runs have already been removed beside reported checks. With a
// null rollup, even a suite with runs can be the only visible evidence of CI.
// "uncounted" marks an unfinished suite with no runs from an app that may
// never run, which the caller lists rather than waits on.
export function classifySuite(
  state: { readonly conclusion: string } | { readonly status: string },
  app: { readonly name: string; readonly slug: string | null },
  zeroRuns: boolean,
  checksRead: CheckRead["kind"],
  expected: boolean
): SuiteCheck | "uncounted" | null {
  const actions = app.slug === "github-actions";
  const details = {
    source: "check-suites",
    name: `${app.name} check suite`,
    link: "",
    workflow: "",
  } as const;
  if ("status" in state) {
    // Apps such as Claude queue a suite on every push and may never run it;
    // apps such as Azure Pipelines can take hours to start. Only --expect-app
    // tells them apart.
    if (
      !actions &&
      !expected &&
      (checksRead === "reported" ||
        (zeroRuns && app.slug !== null && state.status === "queued"))
    )
      return "uncounted";
    return {
      ...details,
      kind: "pending",
      reportedState: state.status.toUpperCase(),
      description: "has not finished",
    };
  }
  const { conclusion } = state;
  if (["success", "neutral", "skipped"].includes(conclusion)) return null;
  if (checksRead === "reported" && conclusion !== "action_required")
    return null;
  const description =
    conclusion !== "action_required"
      ? `concluded ${conclusion}`
      : actions && zeroRuns
        ? "waits for maintainer approval to run; approve the workflows on the pull request"
        : `requires action; review the check details for ${app.name} on the pull request`;
  return {
    ...details,
    kind: "failed",
    reportedState: conclusion.toUpperCase(),
    description,
  };
}

export function parseSuiteRead(
  pages: unknown,
  head: string,
  checksRead: CheckRead["kind"],
  expectedApps: readonly string[] = []
): ParsedSuiteRead {
  if (!Array.isArray(pages)) missing("check suite pages", pages);
  if (pages.length === 0) missing("check suite pages", pages);
  const entries: SuiteCheckEntry[] = [];
  const queuedWithoutRuns: SuiteApp[] = [];
  const actionsSuites = new Map<number, ActionsSuiteEvidence>();
  const startupFailureSuites: StartupFailureSuite[] = [];
  const runningActionsSuites: RunningActionsSuite[] = [];
  for (const page of pages) {
    if (!isRecord(page)) missing("check_suites", page);
    if (!("check_suites" in page)) missing("check_suites");
    const suites = page.check_suites;
    if (!Array.isArray(suites)) missing("check_suites", suites);
    for (const value of suites) {
      if (!isRecord(value)) missing("check suite", value);
      if (typeof value.head_sha !== "string")
        missing("check suite.head_sha", value.head_sha);
      if (value.head_sha !== head)
        missing(
          "check suite.head_sha must match the queried head",
          value.head_sha
        );
      const runs = nonNegativeInteger(value.latest_check_runs_count);
      const app = isRecord(value.app) ? value.app : {};
      const suiteApp: SuiteApp = {
        name: typeof app.name === "string" ? app.name : "Unknown app",
        slug: typeof app.slug === "string" ? app.slug.toLowerCase() : null,
      };
      const isActions = suiteApp.slug === "github-actions";
      const suiteId = positiveInteger(value.id);
      if (checksRead === "reported") {
        if (runs === null)
          missing(
            "check suite.latest_check_runs_count",
            value.latest_check_runs_count
          );
        // Reported checks already cover these runs, including superseded ones,
        // but workflow-run correlation still needs their suite IDs.
        if (runs > 0) {
          if (isActions && suiteId !== null)
            actionsSuites.set(suiteId, {
              id: suiteId,
              latestCheckRunsCount: runs,
              conclusion:
                typeof value.conclusion === "string"
                  ? value.conclusion.toLowerCase()
                  : null,
            });
          if (
            isActions &&
            suiteId !== null &&
            typeof value.status === "string" &&
            value.status.toLowerCase() !== "completed"
          )
            runningActionsSuites.push({
              id: suiteId,
              status: value.status.toLowerCase(),
            });
          continue;
        }
      }
      const status = nonEmptyText(
        value.status,
        "check suite.status"
      ).toLowerCase();
      const conclusion =
        status === "completed"
          ? nonEmptyText(
              value.conclusion,
              "check suite.conclusion of a completed suite"
            ).toLowerCase()
          : null;
      const state = conclusion !== null ? { conclusion } : { status };
      if (isActions) {
        if (suiteId !== null && runs !== null)
          actionsSuites.set(suiteId, {
            id: suiteId,
            latestCheckRunsCount: runs,
            conclusion,
          });
        if (conclusion === "startup_failure" && (runs === 0 || runs === null))
          startupFailureSuites.push({
            id: suiteId,
            rawId: value.id,
            latestCheckRunsCount: runs,
            rawRunsCount: value.latest_check_runs_count,
            rawUpdatedAt: value.updated_at,
          });
      }
      const check = classifySuite(
        state,
        suiteApp,
        runs === 0,
        checksRead,
        suiteApp.slug !== null && expectedApps.includes(suiteApp.slug)
      );
      if (check === "uncounted") queuedWithoutRuns.push(suiteApp);
      else if (check !== null) entries.push({ suiteId, check });
    }
  }
  return {
    entries,
    queuedWithoutRuns,
    actionsSuites,
    startupFailureSuites,
    runningActionsSuites,
  };
}

export function unsettledSuiteChecks(
  pages: unknown,
  head: string,
  checksRead: CheckRead["kind"],
  expectedApps: readonly string[] = []
): SuiteRead {
  return suiteReadOf(parseSuiteRead(pages, head, checksRead, expectedApps));
}

export function suiteReadOf(parsed: ParsedSuiteRead): SuiteRead {
  return {
    checks: parsed.entries.map((entry) => entry.check),
    queuedWithoutRuns: parsed.queuedWithoutRuns,
  };
}

export async function readUnsettledSuites(args: {
  /** Every page of a REST list, parsed. `label` names the read in an error. */
  readonly slurp: (path: string, label?: string) => Promise<unknown>;
  readonly workflowRunPages: () => Promise<HeadRuns>;
  readonly now: () => number;
  readonly context: PrContext;
  readonly head: string;
  readonly checksRead: CheckRead["kind"];
  readonly expectedApps: readonly string[];
}): Promise<SuiteRead> {
  const { slurp, workflowRunPages, head } = args;
  const repo = `repos/${args.context.owner}/${args.context.repo}`;
  const read = parseSuiteRead(
    await slurp(
      `${repo}/commits/${head}/check-suites?per_page=100`,
      "gh api check-suites"
    ),
    head,
    args.checksRead,
    args.expectedApps
  );
  const betweenJobs: SuiteCheckEntry[] = [];
  for (const suite of read.runningActionsSuites) {
    const check = betweenJobsCheck(
      suite,
      await slurp(
        `${repo}/check-suites/${suite.id}/check-runs?filter=latest&per_page=100`
      ),
      args.now()
    );
    if (check !== null) betweenJobs.push({ suiteId: suite.id, check });
  }
  // gh does not list Copilot's code review, whose job starts queued.
  let headRuns = betweenJobs.length > 0 ? await workflowRunPages() : null;
  const agents: ReadonlySet<number | null> =
    headRuns === null ? new Set() : agentSuiteIds(headRuns);
  const parsed = {
    ...read,
    entries: [
      ...read.entries,
      ...betweenJobs.filter((entry) => !agents.has(entry.suiteId)),
    ],
  };
  if (parsed.startupFailureSuites.length === 0) return suiteReadOf(parsed);
  headRuns ??= await workflowRunPages();
  return mergeWorkflowRunChecks(
    parsed,
    resolveWorkflowRunChecks(headRuns, parsed, args.now())
  );
}
