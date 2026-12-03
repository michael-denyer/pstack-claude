// A stand-in for `gh` that watch-pr's GhGitHubReader spawns from PATH.
//
// Replay ({ fixture }): answers each request from the fixture and exits 1 for
// a request the fixture does not hold, so a changed read fails the replay and
// never reaches GitHub.
//
// Record ({ gh, log }): passes a read through to the real gh and appends the
// answer to the log. It refuses every request that is not one of READS, so a
// recording cannot change anything on GitHub.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

/** Replay a fixture, or record the real gh's answers into a log. */
export type Transport =
  | { readonly fixture: string }
  | { readonly gh: string; readonly log: string };

export interface RecordedCall {
  readonly code: number;
  /** The parsed standard output, when it was JSON. */
  readonly json?: unknown;
  readonly stdout?: string;
  readonly stderr?: string;
}
export interface Fixture {
  readonly pr: string;
  readonly head: string;
  readonly recorded: string;
  /** Each answer, under its request's name (see requestName). */
  readonly calls: Readonly<Record<string, RecordedCall>>;
}
export interface LoggedCall {
  readonly request: string;
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

// The flags of `gh api` that send a body or pick a method. A REST read
// carries none of them. A GraphQL read carries `-f` and `-F` variables, and
// gh sends every GraphQL request as a POST, so the document tells a GraphQL
// read from a write.
const WRITE_FLAGS = /^(?:-X|--method|-f|-F|--field|--raw-field|--input)(?:=|$)/;
const REST_READS =
  /^repos\/[^/]+\/[^/]+\/(?:commits\/[0-9a-f]+\/check-suites|actions\/runs)\?/;

// What watch-pr reads, and the only requests a recording passes on.
const READS: readonly {
  readonly name: string;
  readonly test: (args: readonly string[]) => boolean;
}[] = [
  {
    name: "a GraphQL query",
    test: (args) =>
      args[0] === "api" && args[1] === "graphql" && operation(args) !== null,
  },
  {
    name: "a REST GET of check suites or workflow runs",
    test: (args) =>
      args[0] === "api" &&
      args[1] !== "graphql" &&
      !args.some((arg) => WRITE_FLAGS.test(arg)) &&
      REST_READS.test(args.at(-1) ?? ""),
  },
  ...["pr checks", "pr view", "pr list", "repo view"].map((command) => ({
    name: `gh ${command}`,
    test: (args: readonly string[]) => `${args[0]} ${args[1]}` === command,
  })),
];

// The name of the one `query` operation a GraphQL request sends, or null for
// a mutation, a subscription, or a document that is not a single query.
function operation(args: readonly string[]): string | null {
  const documents = args.filter((arg) => arg.startsWith("query="));
  if (documents.length !== 1) return null;
  const document = documents[0].slice("query=".length);
  if (/\b(?:mutation|subscription)\b/.test(document)) return null;
  return /^\s*query\s+(\w+)\b/.exec(document)?.[1] ?? null;
}

// One request's name in a fixture. A GraphQL request is named by its
// operation and variables, not its document, so a fixture stays small and a
// reworded query still replays. A query that asks for a field the fixture
// lacks fails watch-pr's own parse, which is the signal to record again.
export function requestName(args: readonly string[]): string {
  if (args[0] !== "api" || args[1] !== "graphql") return args.join(" ");
  const variables = args.filter(
    (arg, index) =>
      /^-[fF]$/.test(args[index - 1] ?? "") && !arg.startsWith("query=")
  );
  return ["graphql", operation(args) ?? "?", ...variables].join(" ");
}

export const isRead = (args: readonly string[]): boolean =>
  READS.some((read) => read.test(args));

function replay(args: readonly string[], fixture: string): number {
  const { calls } = JSON.parse(readFileSync(fixture, "utf8")) as Fixture;
  const request = requestName(args);
  if (!Object.hasOwn(calls, request)) {
    console.error(`replay: the fixture holds no answer for: ${request}`);
    return 1;
  }
  const { code, json, stdout = "", stderr = "" } = calls[request];
  process.stdout.write(
    json === undefined ? stdout : `${JSON.stringify(json)}\n`
  );
  process.stderr.write(stderr);
  return code;
}

function record(args: readonly string[], gh: string, log: string): number {
  if (!isRead(args)) {
    console.error(
      `record: refused, not one of watch-pr's reads (${READS.map((read) => read.name).join(", ")}): gh ${args.join(" ").slice(0, 120)}`
    );
    return 1;
  }
  const result = spawnSync(gh, [...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const call: LoggedCall = {
    request: requestName(args),
    code: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
  appendFileSync(log, `${JSON.stringify(call)}\n`);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  return call.code;
}

// The `gh` on PATH is a short script that calls this with its arguments and
// the transport written into it (see ghOnPath in harness.ts). No environment
// variable picks the mode, and no path through a symlink decides whether this
// file is the main module.
export function main(args: readonly string[], transport: Transport): number {
  return "fixture" in transport
    ? replay(args, transport.fixture)
    : record(args, transport.gh, transport.log);
}
