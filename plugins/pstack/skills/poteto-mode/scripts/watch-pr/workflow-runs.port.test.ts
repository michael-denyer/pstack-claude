import { expect, it } from "bun:test";
import { compareRuns, type RunOrderKey } from "./workflow-runs.ts";

const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 11, 9, 12, 0, seconds)).toISOString();

const run = (
  overrides: Partial<RunOrderKey> & { id: number }
): RunOrderKey => ({
  status: "completed",
  conclusion: "success",
  createdAt: at(0),
  runAttempt: 1,
  runStartedAt: null,
  updatedAt: null,
  ...overrides,
});

const ids = (runs: readonly RunOrderKey[]): number[] =>
  runs.toSorted(compareRuns).map((entry) => entry.id);

// Sorting is stable, so a comparator that calls two runs equal keeps their
// input order. The reversed input must sort the same way, or a case whose
// input is already in the expected order would pass on that alone.
const order = (runs: readonly RunOrderKey[]): number[] => {
  const sorted = ids(runs);
  expect(ids(runs.toReversed())).toEqual(sorted);
  return sorted;
};

const permutations = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
          (rest) => [item, ...rest]
        )
      );

it("orders first attempts by creation time, then by id within the same second", () => {
  // The earliest run has the highest id, so an id-only order would differ.
  expect(
    order([
      run({ id: 7, createdAt: at(5) }),
      run({ id: 9, createdAt: at(0) }),
      run({ id: 8, createdAt: at(0) }),
    ])
  ).toEqual([8, 9, 7]);
});

it("places a re-run where it started, not where its first attempt was created", () => {
  expect(
    order([
      run({ id: 2, createdAt: at(5) }),
      run({
        id: 1,
        createdAt: at(0),
        runAttempt: 2,
        runStartedAt: at(9),
      }),
    ])
  ).toEqual([2, 1]);
});

it("uses updated_at for a re-run only while run_started_at is null", () => {
  const later = run({ id: 2, createdAt: at(10) });
  expect(
    order([
      run({
        id: 1,
        runAttempt: 2,
        runStartedAt: at(2),
        updatedAt: at(30),
      }),
      later,
    ])
  ).toEqual([1, 2]);
  expect(
    order([
      run({ id: 3, runAttempt: 2, runStartedAt: null, updatedAt: at(30) }),
      later,
    ])
  ).toEqual([2, 3]);
});

it("never sorts a re-run before its own creation time", () => {
  const first = run({ id: 2, createdAt: at(5) });
  expect(
    order([
      first,
      run({ id: 1, createdAt: at(10), runAttempt: 2, runStartedAt: at(1) }),
    ])
  ).toEqual([2, 1]);
  expect(
    order([
      first,
      run({
        id: 1,
        createdAt: at(10),
        runAttempt: 2,
        runStartedAt: null,
        updatedAt: at(1),
      }),
    ])
  ).toEqual([2, 1]);
});

it("puts a live re-run after a same-second cancelled run, even with a lower id", () => {
  const cancelled = run({ id: 5, conclusion: "cancelled" });
  const rerun = run({
    id: 3,
    status: "in_progress",
    conclusion: null,
    runAttempt: 2,
    runStartedAt: at(0),
  });
  expect(order([rerun, cancelled])).toEqual([5, 3]);
});

it("does not treat a cancelled conclusion as a finished cancel unless the run completed", () => {
  const cancelled = run({ id: 5, conclusion: "cancelled" });
  const stillRunning = run({
    id: 3,
    status: "in_progress",
    conclusion: "cancelled",
    runAttempt: 2,
    runStartedAt: at(0),
  });
  expect(order([stillRunning, cancelled])).toEqual([5, 3]);
});

it("keeps a cancelled re-run beside first attempts, by id", () => {
  const cancelledRerun = run({
    id: 3,
    conclusion: "cancelled",
    runAttempt: 2,
    runStartedAt: at(0),
  });
  expect(order([run({ id: 5 }), cancelledRerun])).toEqual([3, 5]);
});

it("sorts same-second runs one way whatever order they arrive in", () => {
  const sameSecond = [
    run({ id: 5, conclusion: "cancelled" }),
    run({ id: 6 }),
    run({
      id: 3,
      status: "in_progress",
      conclusion: null,
      runAttempt: 2,
      runStartedAt: at(0),
    }),
    run({
      id: 4,
      conclusion: "cancelled",
      runAttempt: 2,
      runStartedAt: at(0),
    }),
  ];
  for (const arrival of permutations(sameSecond))
    expect(order(arrival)).toEqual([4, 5, 6, 3]);
});
