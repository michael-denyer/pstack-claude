import { parseWorkflowRunPages, type HeadRuns } from "./workflow-runs.ts";

/** What a reader returns for `head` when REST lists `runs` on one page. */
export const headRuns = (head: string, runs: readonly unknown[]): HeadRuns =>
  parseWorkflowRunPages([{ workflow_runs: runs }], head);

/**
 * A workflow run as the `actions/runs` list gives it. Unless `fields` says
 * otherwise, it is a pull_request run that is in progress while it has no
 * conclusion and completed once it has one.
 */
export const restWorkflowRun = (
  fields: Record<string, unknown> & { readonly conclusion: string | null }
) => ({
  event: "pull_request",
  status: fields.conclusion === null ? "in_progress" : "completed",
  ...fields,
});
