// What must hold before and after readSnapshot reads a PR's CI, for its verdict
// to describe one state of the PR.
import { ChecksUnavailable } from "./github.ts";
import { WatcherQueryError } from "./query-error.ts";
import type * as T from "./types.ts";

type OpenFacts = Extract<T.PullRequestFacts, { readonly state: "OPEN" }>;
// conflictBlocker in policy.ts keeps upstream's copy of this test.
function hasMergeConflict(facts: OpenFacts): boolean {
  return (
    facts.mergeable === "CONFLICTING" ||
    facts.mergeStateStatus === "DIRTY" ||
    facts.mergeStateStatus === "CONFLICTING"
  );
}

export type NoChecksConfirmer = (
  head: Pick<OpenFacts, "context" | "headRefOid">
) => boolean;
// GitHub registers a fresh head's checks seconds after the push, during which
// every read matches a repository with no CI. Across 67 pushes measured in six
// repositories the first check appeared within 9 seconds.
export const NO_CHECKS_CONFIRM_SECONDS = 60;
export function noChecksConfirmer(clock: {
  readonly now: () => number;
}): NoChecksConfirmer {
  const firstSeen = new Map<
    T.PrNumber,
    { readonly headRefOid: string; readonly at: number }
  >();
  return (head) => {
    const now = clock.now();
    const prior = firstSeen.get(head.context.number);
    if (prior?.headRefOid === head.headRefOid)
      return now - prior.at >= NO_CHECKS_CONFIRM_SECONDS;
    firstSeen.set(head.context.number, {
      headRefOid: head.headRefOid,
      at: now,
    });
    return false;
  };
}
const neverConfirms: NoChecksConfirmer = () => false;

export function noChecksCi(
  merge: {
    readonly anyCommitReported: boolean;
    readonly hadPreviousPassingCi: boolean;
    readonly github: T.GitHubMergeAssessment;
  },
  facts: OpenFacts,
  queuedWithoutRuns: readonly T.SuiteApp[],
  confirmNoChecks = neverConfirms
): T.CiNone | T.CiUnreported {
  const none = {
    failed: [],
    pending: [],
    hadPreviousPassingCi: false,
  } as const;
  if (merge.anyCommitReported || merge.github.kind === "refused") {
    if (merge.github.headRollupState === null && hasMergeConflict(facts))
      return {
        ...none,
        kind: "ci-unreported",
        hadPreviousPassingCi: merge.hadPreviousPassingCi,
      };
    throw new ChecksUnavailable(
      `no checks reported on head ${facts.headRefOid}, but a commit on this PR has reported checks`
    );
  }
  return confirmNoChecks(facts)
    ? { ...none, kind: "ci-none", github: merge.github, queuedWithoutRuns }
    : { ...none, kind: "ci-unreported" };
}

const snapshotChanged = (detail: string): WatcherQueryError =>
  new WatcherQueryError({ kind: "snapshot-changed", retryable: true, detail });

// For about 2 s after a push, GitHub still reports the previous head with
// that head's merge state and checks.
export function assertExpectedHead(
  facts: OpenFacts,
  expectedHead: string | undefined
): void {
  if (expectedHead !== undefined && !facts.headRefOid.startsWith(expectedHead))
    throw snapshotChanged(
      `GitHub reports head ${facts.headRefOid}, not the expected head ${expectedHead}`
    );
}

export const mergeabilityUnknown = (facts: T.PullRequestFacts): boolean =>
  facts.mergeable === "UNKNOWN" || facts.mergeStateStatus === "UNKNOWN";

const VERDICT_FACTS: Record<
  Exclude<keyof T.PullRequestFacts, "context">,
  true
> = {
  state: true,
  mergedAt: true,
  isDraft: true,
  mergeable: true,
  mergeStateStatus: true,
  reviewDecision: true,
  headRefOid: true,
  headRefName: true,
  baseRefName: true,
  baseRefOid: true,
};
// GitHub may compute either field between reads. Ignore only the field
// whose original value was unknown.
const COMPUTED_ON_DEMAND: ReadonlySet<string> = new Set([
  "mergeable",
  "mergeStateStatus",
]);
export function assertUnchanged(
  before: OpenFacts,
  after: T.PullRequestFacts
): void {
  const changed = (Object.keys(VERDICT_FACTS) as (keyof typeof VERDICT_FACTS)[])
    .filter((fact) => before[fact] !== after[fact])
    .filter(
      (fact) => !(before[fact] === "UNKNOWN" && COMPUTED_ON_DEMAND.has(fact))
    )
    .map((fact) => `${fact} ${before[fact]} -> ${after[fact]}`);
  if (changed.length > 0)
    throw snapshotChanged(
      `PR changed while collecting ${before.headRefOid} against ${before.baseRefName}: ${changed.join(", ")}`
    );
}
