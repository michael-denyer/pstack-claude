// What the replay test and the recorder share: the list of recorded heads, a
// `gh` on PATH that is the stand-in in gh.ts, and one run of watch.ts over a
// head with that `gh` first on PATH.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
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

// A `gh` for PATH that hands its arguments to gh.ts. Returns its directory.
export function ghOnPath(dir: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const gh = join(bin, "gh");
  writeFileSync(
    gh,
    `#!${process.execPath}\nimport { main } from ${JSON.stringify(join(REPLAY_DIR, "gh.ts"))};\nprocess.exitCode = main(process.argv.slice(2), process.env);\n`
  );
  chmodSync(gh, 0o755);
  return bin;
}

const at = (value: unknown, ...path: readonly (string | number)[]): unknown =>
  path.reduce<unknown>(
    (current, key) =>
      typeof current === "object" && current !== null
        ? (current as Record<string | number, unknown>)[key]
        : undefined,
    value
  );
const kindOf = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

const failedChecks = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [])
    .map((check) => `${at(check, "reportedState")}: ${at(check, "name")}`)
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
      ci: kindOf(at(table, "rows", 0, "ci", "kind")),
    },
    watch: {
      exitCode: passes.watch.exitCode,
      kind: kindOf(last?.kind) ?? "none",
      detail:
        kindOf(at(last, "blocker", "kind")) ??
        kindOf(at(last?.kind === "TIMEOUT" ? waiting : last, "reason", "kind")),
      failed: failedChecks(at(last, "blocker", "ci", "failed")),
    },
  };
}

/** Replay a fixture, or record the real gh's answers into a log. */
export type Transport =
  | { readonly fixture: string }
  | { readonly gh: string; readonly log: string };

// Runs watch.ts over `head` with the stand-in `gh` in `bin` first on PATH.
export function runWatch(
  head: Pick<Head, "owner" | "repo" | "pr" | "head">,
  bin: string,
  transport: Transport
): { readonly status: Pass; readonly watch: Pass } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    WATCH_REPLAY_FIXTURE: "fixture" in transport ? transport.fixture : "",
    WATCH_REPLAY_GH: "gh" in transport ? transport.gh : "",
    WATCH_REPLAY_LOG: "log" in transport ? transport.log : "",
  };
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
      env,
    }
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `watch.ts exited ${result.status}: ${result.stderr.trim().slice(0, 2000)}`
    );
  return JSON.parse(result.stdout) as { status: Pass; watch: Pass };
}
