// Runs watch-pr's own CLI over one pull request head, twice, and prints what
// it decided as one JSON object: a status-only read, then a watch that runs to
// its verdict. The reader is the one the CLI builds for itself, so every read
// goes through whichever `gh` is first on PATH. The clock never waits: a sleep
// moves its time forward, so a watch that would wait a minute to confirm a
// head with no checks, or poll until its timeout, ends at once.
//
// Usage: bun watch-pr/replay/watch.ts <owner> <repo> <pr> <head-sha>
import { main, type CliRuntime } from "../cli.ts";
import { CloudSessionReader, FallbackGitHubReader } from "../cloud-reader.ts";
import { WatchDeadline } from "../deadline.ts";
import { GhGitHubReader } from "../github.ts";

// A watch whose head never changes ends at this deadline with what it was
// waiting for. Three polls show that a wait is not a first sighting.
const WATCH_TIMEOUT_SECONDS = 180;

export interface Pass {
  readonly exitCode: number;
  readonly verdicts: readonly Record<string, unknown>[];
}

async function pass(argv: readonly string[], timeout: number): Promise<Pass> {
  let now = 0;
  const printed: string[] = [];
  const deadline = new WatchDeadline(timeout, () => now);
  const gh = new GhGitHubReader(deadline);
  const runtime: CliRuntime = {
    deadline,
    reader: new FallbackGitHubReader(gh, new CloudSessionReader(deadline, gh)),
    clock: {
      now: () => now,
      observedAt: () => new Date(0).toISOString(),
      sleep: async (seconds) => {
        now += seconds;
      },
    },
    stdout: (value) => printed.push(value),
    stderr: (value) => process.stderr.write(value),
  };
  const exitCode = await main(argv, runtime);
  const verdicts = printed
    .join("")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { exitCode, verdicts };
}

const [owner, repo, pr, head] = process.argv.slice(2);
if (!owner || !repo || !pr || !head) {
  console.error(
    "usage: bun watch-pr/replay/watch.ts <owner> <repo> <pr> <head-sha>"
  );
  process.exit(64);
}
const target = ["--owner", owner, "--repo", repo, "--pr", pr, "--head", head];
const status = await pass(
  [...target, "--status-only", "--max-query-errors", "1"],
  0
);
const watch = await pass(
  [
    ...target,
    "--max-query-errors",
    "1",
    "--timeout",
    String(WATCH_TIMEOUT_SECONDS),
  ],
  WATCH_TIMEOUT_SECONDS
);
process.stdout.write(`${JSON.stringify({ status, watch })}\n`);
