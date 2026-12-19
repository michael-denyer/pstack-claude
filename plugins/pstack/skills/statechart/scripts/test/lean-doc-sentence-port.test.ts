import assert from "node:assert/strict";
import { test } from "node:test";
import { firstSentence, summarizeDoc } from "../lean/ir.ts";

test("firstSentence reads past the period of an abbreviation", () => {
  for (const doc of [
    "Holds for small inputs, e.g. n < 3.",
    "Holds for the empty list, i.e. when n = 0.",
    "E.g. a singleton holds.",
    "Monotone (resp. antitone) in its first argument.",
    "Continuous w.r.t. the order topology.",
    "Unlike `simp`, cf. the norm_num extension, it never loops.",
    "Fast vs. exhaustive search agree.",
    "Holds for every name, viz. each declared constant.",
  ])
    assert.equal(firstSentence(`${doc} Second sentence.`), doc);
});

test("firstSentence still cuts at the first sentence end", () => {
  assert.equal(firstSentence("First part. Second part."), "First part.");
  assert.equal(firstSentence("Is it true? Yes."), "Is it true?");
  assert.equal(firstSentence("It holds! Always."), "It holds!");
  assert.equal(firstSentence("Uses Nat.succ here. Then more."), "Uses Nat.succ here.");
  assert.equal(firstSentence("No terminator at all"), "No terminator at all");
  assert.equal(firstSentence("Ends on an abbreviation, e.g."), "Ends on an abbreviation, e.g.");
});

test("summarizeDoc keeps an abbreviation's sentence whole", () => {
  assert.equal(
    summarizeDoc("Holds for small inputs, e.g. n < 3. The bound is tight."),
    "Holds for small inputs, e.g. n < 3.",
  );
});
