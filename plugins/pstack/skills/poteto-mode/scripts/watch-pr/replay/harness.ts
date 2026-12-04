// What the replay test and the recorder share: the list of recorded heads, a
// `gh` on PATH that is the stand-in in gh.ts, and one run of watch.ts over a
// head with that `gh` first on PATH.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { RecordedCall, Transport } from "./gh.ts";
import type { Pass } from "./watch.ts";

export const REPLAY_DIR = import.meta.dir;
export const fixturePath = (name: string): string =>
  join(REPLAY_DIR, "fixtures", `${name}.json`);

/** What one head's raw recorded facts must show, checked when recording. */
export type Property =
  | "cancelled-suite-beside-green-checks"
  | "cancelled-check-beside-green-checks"
  | "approval-gated-suites-beside-pending-checks"
  | "no-checks-and-no-suites";

/** What watch-pr decided, cut down to the parts a verdict is judged by. */
export interface Outcome {
  readonly status: {
    readonly exitCode: number;
    readonly kind: string;
    /** `rows[0].ci.kind` of the status table. */
    readonly ci: string | null;
  };
  readonly watch: {
    readonly exitCode: number;
    readonly kind: string;
    /** The blocker's kind, or what a watch that timed out was waiting for. */
    readonly detail: string | null;
    /** The checks a failing-checks blocker names, as `STATE: name`, sorted. */
    readonly failed: readonly string[];
  };
}

export interface Head {
  /** The fixture's file name, without `.json`. */
  readonly name: string;
  readonly owner: string;
  readonly repo: string;
  readonly pr: number;
  readonly head: string;
  readonly property: Property;
  /** Set by hand from the recorded facts. `because` gives the reasoning. */
  readonly expected: Outcome;
  readonly because: string;
}

export const heads = (): readonly Head[] =>
  JSON.parse(readFileSync(join(REPLAY_DIR, "heads.json"), "utf8")) as Head[];

// A `gh` for PATH that hands its arguments to gh.ts, with the transport
// written into it. Returns the directory to put on PATH.
export function ghOnPath(bin: string, transport: Transport): string {
  mkdirSync(bin, { recursive: true });
  const gh = join(bin, "gh");
  writeFileSync(
    gh,
    `#!${process.execPath}\nimport { main } from ${JSON.stringify(join(REPLAY_DIR, "gh.ts"))};\nprocess.exitCode = main(process.argv.slice(2), ${JSON.stringify(transport)});\n`
  );
  chmodSync(gh, 0o755);
  return bin;
}

export const dig = (
  value: unknown,
  ...path: readonly (string | number)[]
): unknown =>
  path.reduce<unknown>(
    (current, step) =>
      typeof current === "object" && current !== null
        ? (current as Record<string | number, unknown>)[step]
        : undefined,
    value
  );
const kindOf = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

// Why a recording is not of `head`, or null when it is: GitHub's
// PullRequestFacts answer names the PR's head at the time of the read, which
// is a newer one once the PR has moved on.
export function movedHead(
  head: Pick<Head, "head">,
  calls: Readonly<Record<string, RecordedCall>>
): string | null {
  const facts = Object.keys(calls).find((name) =>
    name.startsWith("graphql PullRequestFacts ")
  );
  const answered = dig(
    facts === undefined ? undefined : calls[facts].json,
    "data",
    "repository",
    "pullRequest",
    "headRefOid"
  );
  if (answered === head.head) return null;
  return typeof answered === "string"
    ? `GitHub answered for head ${answered}, not ${head.head}, so the pull request has moved on. Pick another head for heads.json`
    : `no PullRequestFacts answer names a head, so nothing shows the recording is of ${head.head}`;
}

const failedChecks = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [])
    .map((check) => `${dig(check, "reportedState")}: ${dig(check, "name")}`)
    .sort();

export function outcomeOf(passes: {
  readonly status: Pass;
  readonly watch: Pass;
}): Outcome {
  const table = passes.status.verdicts.at(-1);
  const last = passes.watch.verdicts.at(-1);
  // A watch that times out says so without the reason, which is in the
  // WAITING line before it.
  const waiting = passes.watch.verdicts.findLast(
    (verdict) => verdict.kind === "WAITING"
  );
  return {
    status: {
      exitCode: passes.status.exitCode,
      kind: kindOf(table?.kind) ?? "none",
      ci: kindOf(dig(table, "rows", 0, "ci", "kind")),
    },
    watch: {
      exitCode: passes.watch.exitCode,
      kind: kindOf(last?.kind) ?? "none",
      detail:
        kindOf(dig(last, "blocker", "kind")) ??
        kindOf(
          dig(last?.kind === "TIMEOUT" ? waiting : last, "reason", "kind")
        ),
      failed: failedChecks(dig(last, "blocker", "ci", "failed")),
    },
  };
}

// Runs watch.ts over `head`. Given `bin`, the child gets one variable, a PATH
// with that directory first, which is all a replay needs. Given none, the
// child inherits this process's environment as it stands: a recording needs
// gh's sign-in, and the recorder puts its stand-in first on its own PATH.
export function runWatch(
  head: Pick<Head, "owner" | "repo" | "pr" | "head">,
  bin?: string
): { readonly status: Pass; readonly watch: Pass } {
  const result = spawnSync(
    process.execPath,
    [
      join(REPLAY_DIR, "watch.ts"),
      head.owner,
      head.repo,
      String(head.pr),
      head.head,
    ],
    {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
      ...(bin === undefined
        ? {}
        : { env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` } }),
    }
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `watch.ts exited ${result.status}: ${result.stderr.trim().slice(0, 2000)}`
    );
  return JSON.parse(result.stdout) as { status: Pass; watch: Pass };
}
