import { expect, it } from "bun:test";
import { context } from "./policy.port.test-helper.ts";
import { noChecksConfirmer } from "./snapshot-guards.ts";

type Read = readonly [
  now: number,
  pr: number,
  head: string,
  confirmed: boolean,
];

const sequences: readonly (readonly [behavior: string, reads: Read[]])[] = [
  [
    "stays confirmed on every read after the first confirmed one",
    [
      [0, 1, "A", false],
      [59, 1, "A", false],
      [60, 1, "A", true],
      [61, 1, "A", true],
    ],
  ],
  [
    "never confirms on repeated reads while the clock stands still",
    [
      [5, 1, "A", false],
      [5, 1, "A", false],
      [5, 1, "A", false],
      [5, 1, "A", false],
    ],
  ],
  [
    "restarts the wait when a push brings an earlier head back",
    [
      [0, 1, "A", false],
      [10, 1, "B", false],
      [100, 1, "A", false],
      [159, 1, "A", false],
      [160, 1, "A", true],
    ],
  ],
  [
    "counts from the first sighting when the clock runs backwards",
    [
      [100, 1, "A", false],
      [50, 1, "A", false],
      [110, 1, "A", false],
      [160, 1, "A", true],
    ],
  ],
  [
    "keeps one PR's wait when another PR's head changes",
    [
      [0, 1, "A", false],
      [60, 2, "A", false],
      [60, 1, "B", false],
      [120, 2, "A", true],
      [120, 1, "B", true],
    ],
  ],
];

for (const [behavior, reads] of sequences) {
  it(behavior, () => {
    let now = 0;
    const confirm = noChecksConfirmer({ now: () => now });
    const answers = reads.map(([at, pr, headRefOid]) => {
      now = at;
      return confirm({ context: context(pr), headRefOid });
    });
    expect(answers).toEqual(reads.map(([, , , confirmed]) => confirmed));
  });
}
