import assert from "node:assert/strict";
import { test } from "node:test";
import { humanCaseTag } from "../lean/ir.ts";

test("case tags named after Object.prototype members pass through unchanged", () => {
  assert.equal(humanCaseTag("toString"), "toString");
  assert.equal(humanCaseTag("valueOf"), "valueOf");
  assert.equal(humanCaseTag("mp.toString"), "Forward / toString");
});
