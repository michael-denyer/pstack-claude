import { parseWorkflowRunPages, type HeadRuns } from "./workflow-runs.ts";

/** What a reader returns for `head` when REST lists `runs` on one page. */
export const headRuns = (head: string, runs: readonly unknown[]): HeadRuns =>
  parseWorkflowRunPages([{ workflow_runs: runs }], head);
