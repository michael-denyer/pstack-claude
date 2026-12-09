// Records, and refreshes, the replay corpus: for each head in heads.json it
// runs watch-pr against GitHub through the recording `gh` (gh.ts), which
// passes on reads only, and writes fixtures/<name>.json.
//
//   bun watch-pr/replay/record.ts            every head in heads.json
//   bun watch-pr/replay/record.ts <name>...  only these
//
// A fixture holds each answer once, cut down to the fields watch-pr parses,
// with review comment text and reviewer names removed. Beside the answers it
// holds `evidence`: the head's facts read straight from GitHub, which no
// watch-pr code touches.
// The `expected` verdict in heads.json is set by hand from that evidence.
//
// A fixture is written only when all of these hold, and the script exits 1
// otherwise:
// - No answer changed mid-run.
// - GitHub's answer names the recorded head as the PR's head (movedHead).
// - The evidence shows the head's `property`, the reason it is in the corpus.
// - The cut-down fixture replays to the verdict the live run gave.
// It then says whether that verdict is the `expected` one. When it is not,
// read the evidence it prints and set `expected` and `because` by hand.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Fixture, LoggedCall, RecordedCall } from "./gh.ts";
import {
  dig,
  fixturePath,
  ghOnPath,
  heads,
  movedHead,
  outcomeOf,
  runWatch,
  type Head,
  type Property,
} from "./harness.ts";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const pick = (value: unknown, keys: readonly string[]): Json =>
  Object.fromEntries(
    keys
      .filter((name) => isObject(value) && name in value)
      .map((name) => [name, (value as Json)[name]])
  );
const rows = (pages: unknown, name: string): Json[] =>
  (Array.isArray(pages) ? pages : []).flatMap((page) =>
    isObject(page) && Array.isArray(page[name]) ? (page[name] as Json[]) : []
  );

const SUITE_FIELDS = [
  "id",
  "head_sha",
  "status",
  "conclusion",
  "latest_check_runs_count",
];
const RUN_FIELDS = [
  "id",
  "workflow_id",
  "check_suite_id",
  "event",
  "head_sha",
  "status",
  "conclusion",
  "created_at",
  "run_attempt",
  "run_started_at",
  "updated_at",
  "name",
];
const pruneSuites = (pages: unknown): unknown => [
  {
    check_suites: rows(pages, "check_suites").map((suite) => ({
      ...pick(suite, SUITE_FIELDS),
      app: pick(suite.app, ["slug", "name"]),
    })),
  },
];
const pruneRuns = (pages: unknown): unknown => [
  {
    workflow_runs: rows(pages, "workflow_runs").map((run) =>
      pick(run, RUN_FIELDS)
    ),
  },
];
// A review comment's text and its author's name are someone's, and no
// fixture needs them. watch-pr tells a review bot by a login that contains
// "bugbot" or is "cursor", so those two stay and every other login becomes
// "someone".
const reviewBot = (login: string): boolean =>
  /bugbot/i.test(login) || login.toLowerCase() === "cursor";
const anonymous = (name: string, item: unknown): unknown =>
  typeof item !== "string"
    ? withoutPeople(item)
    : name === "body"
      ? ""
      : name === "login" && !reviewBot(item)
        ? "someone"
        : item;
const withoutPeople = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(withoutPeople)
    : isObject(value)
      ? Object.fromEntries(
          Object.entries(value).map(([name, item]) => [
            name,
            anonymous(name, item),
          ])
        )
      : value;

// One answer, cut down to what watch-pr parses out of it.
function prune(name: string, json: unknown): unknown {
  if (name.startsWith("pr checks ") && Array.isArray(json))
    return json.map((check) =>
      pick(check, ["name", "state", "bucket", "workflow", "link"])
    );
  if (name.includes("/check-suites?")) return pruneSuites(json);
  if (name.includes("/actions/runs?")) return pruneRuns(json);
  if (name.startsWith("graphql ReviewThreads ")) return withoutPeople(json);
  return json;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// A read of GitHub that watch-pr may not have made, for the evidence.
function ghJson(gh: string, args: readonly string[]): unknown {
  const result = spawnSync(gh, [...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(
      `gh ${args.join(" ")}: ${result.stderr.trim().split("\n")[0]}`
    );
  return JSON.parse(result.stdout);
}
const tally = (names: readonly string[]): Record<string, number> =>
  Object.fromEntries(
    [...new Set(names)]
      .sort()
      .map((name) => [name, names.filter((other) => other === name).length])
  );

// The head's facts as GitHub states them: nothing here goes through watch-pr.
function evidenceOf(
  head: Head,
  gh: string,
  calls: Readonly<Record<string, RecordedCall>>
): Json {
  const answer = (prefix: string): RecordedCall | undefined =>
    calls[Object.keys(calls).find((name) => name.startsWith(prefix)) ?? ""];
  const facts = dig(
    answer("graphql PullRequestFacts ")?.json,
    "data",
    "repository",
    "pullRequest"
  );
  const commits = dig(
    answer("graphql PrCommitStatuses ")?.json,
    "data",
    "repository",
    "pullRequest",
    "commits",
    "nodes"
  );
  const threads = dig(
    answer("graphql ReviewThreads ")?.json,
    "data",
    "repository",
    "pullRequest",
    "reviewThreads",
    "nodes"
  );
  const checks = answer("pr checks ");
  const listed = Array.isArray(checks?.json) ? (checks.json as Json[]) : [];
  const repo = `repos/${head.owner}/${head.repo}`;
  const suites = rows(
    ghJson(gh, [
      "api",
      "--paginate",
      "--slurp",
      `${repo}/commits/${head.head}/check-suites?per_page=100`,
    ]),
    "check_suites"
  );
  const runs = rows(
    ghJson(gh, [
      "api",
      "--paginate",
      "--slurp",
      `${repo}/actions/runs?head_sha=${head.head}&per_page=100`,
    ]),
    "workflow_runs"
  );
  const byWorkflow = Map.groupBy(
    runs,
    (run) => `${run.workflow_id}:${run.event}`
  );
  const histories = [...byWorkflow.values()]
    .filter((history) =>
      history.some(
        (run) =>
          run.conclusion === "cancelled" || run.conclusion === "startup_failure"
      )
    )
    .map((history) => {
      const parseTime = (value: unknown): number | null => {
        if (typeof value !== "string") return null;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : null;
      };
      const orderTime = (run: Json): number => {
        const created = parseTime(run.created_at) ?? 0;
        const attempt =
          typeof run.run_attempt === "number" ? run.run_attempt : 1;
        if (attempt <= 1) return created;
        const started = parseTime(run.run_started_at);
        if (started !== null) return Math.max(created, started);
        const updated = parseTime(run.updated_at);
        if (updated !== null) return Math.max(created, updated);
        return created;
      };
      const sameSecondBucket = (run: Json): number =>
        (typeof run.run_attempt === "number" ? run.run_attempt : 1) > 1 &&
        !(run.status === "completed" && run.conclusion === "cancelled")
          ? 1
          : 0;
      const runId = (run: Json): number => {
        const id = Number(run.id);
        return Number.isFinite(id) ? id : 0;
      };
      const ordered = history.toSorted(
        (left, right) =>
          orderTime(left) - orderTime(right) ||
          sameSecondBucket(left) - sameSecondBucket(right) ||
          runId(left) - runId(right)
      );
      return `${ordered[0].name} (${ordered[0].event}): ${ordered.map((run) => run.conclusion ?? run.status).join(", then ")}`;
    });
  return {
    pullRequest: pick(facts, [
      "state",
      "isDraft",
      "mergeable",
      "mergeStateStatus",
      "reviewDecision",
    ]),
    headRollup: Array.isArray(commits)
      ? (dig(commits.at(-1), "commit", "statusCheckRollup", "state") ?? null)
      : "not read",
    unresolvedThreads: Array.isArray(threads)
      ? threads.filter((thread) => !dig(thread, "isResolved")).length
      : "not read",
    checks:
      checks?.code === 0 || listed.length > 0
        ? tally(listed.map((check) => String(check.bucket)))
        : (checks?.stderr ?? "").trim().split("\n")[0],
    checksNotPassing: listed
      .filter((check) => !["pass", "skipping"].includes(String(check.bucket)))
      .map(
        (check) =>
          `${check.bucket} ${check.state}: ${check.workflow ? `${check.workflow} / ` : ""}${check.name}`
      ),
    suites: tally(
      suites.map(
        (suite) =>
          `${dig(suite, "app", "slug")} ${suite.conclusion ?? suite.status}, ${Number(suite.latest_check_runs_count) > 0 ? "with" : "no"} check runs`
      )
    ),
    workflowsWithACancelledOrStartupFailedRun: histories.sort(),
  };
}

const count = (evidence: Json, pattern: RegExp): number =>
  Object.entries((evidence.suites ?? {}) as Record<string, number>)
    .filter(([name]) => pattern.test(name))
    .reduce((sum, [, n]) => sum + n, 0);
const bucket = (evidence: Json, name: string): number =>
  isObject(evidence.checks) ? Number(evidence.checks[name] ?? 0) : 0;

// What the evidence must show for a head to stay in the corpus.
const PROPERTIES: Record<Property, (evidence: Json) => boolean> = {
  "cancelled-suite-beside-green-checks": (evidence) =>
    count(evidence, / cancelled, with check runs$/) > 0 &&
    count(evidence, / success, with check runs$/) > 0 &&
    bucket(evidence, "pass") > 0 &&
    bucket(evidence, "fail") +
      bucket(evidence, "cancel") +
      bucket(evidence, "pending") ===
      0,
  "cancelled-check-beside-green-checks": (evidence) =>
    bucket(evidence, "cancel") > 0 &&
    bucket(evidence, "pass") > 0 &&
    bucket(evidence, "fail") + bucket(evidence, "pending") === 0,
  "approval-gated-suites-beside-pending-checks": (evidence) =>
    count(evidence, / action_required, no check runs$/) > 0 &&
    bucket(evidence, "pending") > 0,
  "no-checks-and-no-suites": (evidence) =>
    typeof evidence.checks === "string" &&
    evidence.checks.startsWith("no checks reported on the ") &&
    evidence.headRollup === null &&
    Object.keys((evidence.suites ?? {}) as Json).length === 0,
};

// Objects and arrays that fit on one line stay on one, so a fixture reads as
// one check, suite, or run per line.
function format(value: unknown, indent = ""): string {
  const flat = JSON.stringify(value);
  if (
    flat === undefined ||
    flat.length <= 200 - indent.length ||
    typeof value !== "object" ||
    value === null
  )
    return flat;
  const inner = `${indent}  `;
  const items = Array.isArray(value)
    ? value.map((item) => format(item, inner))
    : Object.entries(value).map(
        ([name, item]) => `${JSON.stringify(name)}: ${format(item, inner)}`
      );
  const [open, close] = Array.isArray(value) ? "[]" : "{}";
  return `${open}\n${items.map((item) => `${inner}${item}`).join(",\n")}\n${indent}${close}`;
}

// One live run of watch-pr with the recording gh first on PATH. The run keeps
// this process's environment, which holds gh's sign-in.
function recording(
  bin: string,
  transport: { readonly gh: string; readonly log: string },
  head: Head
): ReturnType<typeof runWatch> {
  const path = process.env.PATH ?? "";
  process.env.PATH = `${ghOnPath(bin, transport)}${delimiter}${path}`;
  try {
    return runWatch(head);
  } finally {
    process.env.PATH = path;
  }
}

function recordHead(head: Head, gh: string): string[] {
  const problems: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "watch-replay-record-"));
  try {
    const log = join(dir, "log.jsonl");
    writeFileSync(log, "");
    const live = outcomeOf(recording(join(dir, "record"), { gh, log }, head));
    const calls: Record<string, RecordedCall> = {};
    for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
      const call = JSON.parse(line) as LoggedCall;
      const json = parsed(call.stdout);
      const kept: RecordedCall = {
        code: call.code,
        ...(json === undefined
          ? call.stdout === ""
            ? {}
            : { stdout: call.stdout }
          : { json: prune(call.request, json) }),
        // gh's stderr matters only when it failed, and then by its first line.
        ...(call.code === 0
          ? {}
          : { stderr: `${call.stderr.trim().split("\n")[0]}\n` }),
      };
      if (!(call.request in calls)) calls[call.request] = kept;
      else if (JSON.stringify(calls[call.request]) !== JSON.stringify(kept))
        problems.push(
          `GitHub's answer changed while recording: ${call.request}: ${JSON.stringify(calls[call.request]).slice(0, 400)} then ${JSON.stringify(kept).slice(0, 400)}`
        );
    }
    const moved = movedHead(head, calls);
    if (moved !== null) problems.push(moved);
    const evidence = evidenceOf(head, gh, calls);
    console.log(`${head.name}: evidence\n${format(evidence, "  ")}`);
    console.log(`${head.name}: watch-pr decided ${JSON.stringify(live)}`);
    if (!PROPERTIES[head.property](evidence))
      problems.push(
        `the evidence no longer shows "${head.property}", so this head has moved on. Pick another head for heads.json`
      );
    const fixture: Fixture & { readonly evidence: Json } = {
      pr: `${head.owner}/${head.repo}#${head.pr}`,
      head: head.head,
      recorded: new Date().toISOString().slice(0, 10),
      evidence,
      calls,
    };
    const candidate = join(dir, "fixture.json");
    writeFileSync(candidate, `${format(fixture)}\n`);
    const replayed = outcomeOf(
      runWatch(head, ghOnPath(join(dir, "replay"), { fixture: candidate }))
    );
    if (JSON.stringify(replayed) !== JSON.stringify(live))
      problems.push(
        `the cut-down fixture replays to ${JSON.stringify(replayed)}, not to the live verdict`
      );
    if (problems.length > 0) return problems;
    writeFileSync(fixturePath(head.name), readFileSync(candidate, "utf8"));
    console.log(`${head.name}: wrote ${fixturePath(head.name)}`);
    if (JSON.stringify(live) !== JSON.stringify(head.expected))
      problems.push(
        `the verdict is not the expected ${JSON.stringify(head.expected)}. Read the evidence, then set expected and because in heads.json by hand`
      );
    return problems;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const names = process.argv.slice(2);
const unknown = names.filter(
  (name) => !heads().some((head) => head.name === name)
);
if (unknown.length > 0) {
  console.error(`no such head in heads.json: ${unknown.join(", ")}`);
  process.exit(64);
}
const gh = Bun.which("gh");
if (gh === null) {
  console.error("record: gh is not on PATH");
  process.exit(69);
}
let failed = false;
for (const head of heads().filter(
  (item) => names.length === 0 || names.includes(item.name)
)) {
  for (const problem of recordHead(head, gh)) {
    failed = true;
    console.error(`FAIL: ${head.name}: ${problem}`);
  }
}
process.exit(failed ? 1 : 0);
