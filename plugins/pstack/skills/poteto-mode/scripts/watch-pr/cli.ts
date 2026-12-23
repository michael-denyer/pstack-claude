import { setTimeout as delay } from "node:timers/promises";
import { loadCommander } from "../bootstrap.ts";
import { DeadlineExceeded, WatchDeadline } from "./deadline.ts";
import {
  GhGitHubReader,
  WatcherQueryError,
  discoverStack,
  resolveContext,
} from "./github.ts";
import { CloudSessionReader, FallbackGitHubReader } from "./cloud-reader.ts";
import {
  runQueued,
  deadlineVerdict,
  runSimple,
  statusQueryVerdict,
  verdictFactory,
  type WatchClock,
} from "./policy.ts";
import { renderJson, renderPretty } from "./render.ts";
import { NO_CHECKS_CONFIRM_SECONDS } from "./snapshot-guards.ts";
import type * as T from "./types.ts";
import { nonEmpty, parsePrNumber } from "./types.ts";

const { Command, CommanderError, InvalidArgumentError, Option } =
  await loadCommander();

export interface CliOptions {
  readonly owner: string | null;
  readonly repo: string | null;
  readonly pr: T.PrNumber | null;
  readonly mode: T.WatchMode;
  readonly stackPrs: readonly T.PrNumber[];
  readonly statusOnly: boolean;
  readonly pretty: boolean;
  readonly polling: T.PollingOptions;
}
function positiveNumber(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0)
    throw new InvalidArgumentError("must be greater than zero");
  return parsed;
}
// A timer delay above 2^31 - 1 ms is replaced with 1 ms, so a longer sleep
// would return at once and the loop would poll without pause.
const MAX_SLEEP_SECONDS = (2 ** 31 - 1) / 1_000;
function sleepSeconds(value: string): number {
  const parsed = positiveNumber(value);
  if (parsed > MAX_SLEEP_SECONDS)
    throw new InvalidArgumentError(`must be at most ${MAX_SLEEP_SECONDS}`);
  return parsed;
}
function nonNegativeNumber(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0)
    throw new InvalidArgumentError("must be zero or greater");
  return parsed;
}
function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new InvalidArgumentError("must be a positive integer");
  return parsed;
}
function prNumber(value: string): T.PrNumber {
  try {
    return parsePrNumber(Number(value.replace(/^#/, "")));
  } catch {
    throw new InvalidArgumentError("must be a positive integer");
  }
}
function stackPrList(value: string): T.NonEmpty<T.PrNumber> {
  const numbers = value.split(",").map((part) => prNumber(part.trim()));
  if (new Set(numbers).size !== numbers.length)
    throw new InvalidArgumentError("contains a duplicate PR");
  const parsed = nonEmpty(numbers);
  if (parsed === null) throw new InvalidArgumentError("cannot be empty");
  return parsed;
}
function appSlugs(
  value: string,
  previous: readonly string[] | undefined
): readonly string[] {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value))
    throw new InvalidArgumentError(
      "must be a GitHub App slug, such as azure-pipelines"
    );
  return [...(previous ?? []), value];
}
function commitSha(value: string): string {
  if (!/^[0-9a-f]{7,40}$/i.test(value))
    throw new InvalidArgumentError(
      "must be a commit SHA of 7 to 40 hex digits"
    );
  return value.toLowerCase();
}
interface RawOptions {
  readonly owner?: string;
  readonly repo?: string;
  readonly pr?: T.PrNumber;
  readonly stack: boolean;
  readonly queuedStack: boolean;
  readonly stackPrs?: T.NonEmpty<T.PrNumber>;
  readonly interval: number;
  readonly sweepInterval: number;
  readonly timeout: number;
  readonly maxQueryErrors: number;
  readonly statusOnly: boolean;
  readonly allowDraft: boolean;
  readonly expectApp?: readonly string[];
  readonly head?: string;
  readonly pretty: boolean;
}
export function parseArgs(
  argv: readonly string[],
  io: Pick<CliRuntime, "stdout" | "stderr">
): CliOptions {
  const program = new Command("watch-pr")
    .description(
      "Watch one pull request, a connected stack, or an immutable queued stack.\nJSON (NDJSON while polling) is the default; --pretty renders human text."
    )
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
    .exitOverride()
    .option("--owner <owner>", "GitHub repository owner")
    .option("--repo <repo>", "GitHub repository name")
    .option("--pr <number>", "pull request number", prNumber)
    .addOption(
      new Option("--stack", "watch the connected open stack")
        .default(false)
        .conflicts("queuedStack")
    )
    .option(
      "--queued-stack",
      "watch the captured stack until all PRs merge",
      false
    )
    .option(
      "--stack-prs <n,...>",
      "frozen bottom-to-top queue (queued mode only)",
      stackPrList
    )
    .option(
      "--interval <seconds>",
      `poll interval; a PR with no checks takes ${NO_CHECKS_CONFIRM_SECONDS} seconds to confirm whatever this is`,
      sleepSeconds,
      60
    )
    .option(
      "--sweep-interval <seconds>",
      "whole-stack sweep interval",
      positiveNumber,
      300
    )
    .option(
      "--timeout <seconds>",
      "deadline; 0 disables it",
      nonNegativeNumber,
      0
    )
    .option(
      "--max-query-errors <count>",
      "consecutive query-error budget",
      positiveInteger,
      5
    )
    .option(
      "--status-only",
      "print one status table and exit; exit 0 means the table was read, not that the PR is ready",
      false
    )
    .option("--allow-draft", "do not treat a draft as a merge gate", false)
    .option(
      "--expect-app <slug>",
      "a GitHub App that runs CI here; a suite it has queued on the head with no runs counts as pending, and an app that never runs waits until --timeout, which is off by default (repeatable)",
      appSlugs
    )
    .option(
      "--head <sha>",
      "the commit just pushed to the PR's branch; reads retry until GitHub first reports it",
      commitSha
    )
    .option("--pretty", "render human text instead of JSON", false);
  program.parse(argv, { from: "user" });
  const raw = program.opts<RawOptions>();
  if (raw.stackPrs !== undefined && !raw.queuedStack)
    program.error("error: --stack-prs requires --queued-stack");
  if (raw.head !== undefined && (raw.stack || raw.queuedStack))
    program.error(
      "error: --head watches one PR, so it cannot be used with --stack or --queued-stack"
    );
  return {
    owner: raw.owner ?? null,
    repo: raw.repo ?? null,
    pr: raw.pr ?? null,
    mode: raw.queuedStack ? "queued-stack" : raw.stack ? "stack" : "single",
    stackPrs: raw.stackPrs ?? [],
    statusOnly: raw.statusOnly,
    pretty: raw.pretty,
    polling: {
      interval: raw.interval,
      sweepInterval: raw.sweepInterval,
      timeout: raw.timeout,
      maxQueryErrors: raw.maxQueryErrors,
      allowDraft: raw.allowDraft,
      expectedApps: raw.expectApp,
      expectedHead: raw.head,
    },
  };
}
export interface CliRuntime {
  readonly deadline: WatchDeadline;
  readonly reader: T.GitHubReader;
  readonly clock: WatchClock;
  readonly stdout: (value: string) => void;
  readonly stderr: (value: string) => void;
}
function realRuntime(timeout: number): CliRuntime {
  const deadline = new WatchDeadline(timeout, () => performance.now() / 1_000);
  const gh = new GhGitHubReader(deadline);
  return {
    deadline,
    reader: new FallbackGitHubReader(gh, new CloudSessionReader(deadline, gh)),
    clock: {
      now: () => performance.now() / 1_000,
      observedAt: () => new Date().toISOString(),
      sleep: async (seconds) => {
        await delay(seconds * 1_000);
      },
    },
    stdout: (value) => process.stdout.write(value),
    stderr: (value) => process.stderr.write(value),
  };
}
export async function main(
  argv: readonly string[],
  supplied?: CliRuntime
): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(
      argv,
      supplied ?? {
        stdout: (value) => process.stdout.write(value),
        stderr: (value) => process.stderr.write(value),
      }
    );
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    return error.exitCode === 0 ? 0 : 64;
  }
  const runtime = supplied ?? realRuntime(options.polling.timeout);
  const render = options.pretty ? renderPretty : renderJson;
  const emit = (verdict: T.ProgressVerdict): void =>
    runtime.stdout(render(verdict));
  let contexts: T.NonEmpty<T.PrContext>;
  try {
    const seed = await resolveContext({
      reader: runtime.reader,
      owner: options.owner,
      repo: options.repo,
      pr: options.pr ?? options.stackPrs[0] ?? null,
    });
    contexts =
      nonEmpty(options.stackPrs.map((number) => ({ ...seed, number }))) ??
      (options.mode === "single"
        ? [seed]
        : await discoverStack(runtime.reader, seed));
  } catch (error) {
    if (
      !(error instanceof WatcherQueryError) &&
      !(error instanceof DeadlineExceeded)
    )
      throw error;
    const verdict =
      error instanceof DeadlineExceeded
        ? deadlineVerdict(verdictFactory(runtime.clock, options.mode))
        : statusQueryVerdict(
            verdictFactory(runtime.clock, options.mode),
            1,
            error.failure
          );
    runtime.stdout(render(verdict));
    return verdict.exitCode;
  }
  const dependencies = {
    reader: runtime.reader,
    clock: runtime.clock,
    emit,
    deadline: runtime.deadline,
  };
  const verdict =
    options.mode === "queued-stack" && !options.statusOnly
      ? await runQueued({ dependencies, contexts, options: options.polling })
      : await runSimple({
          dependencies,
          contexts,
          mode: options.mode,
          statusOnly: options.statusOnly,
          options: options.polling,
        });
  runtime.stdout(render(verdict));
  return verdict.exitCode;
}
