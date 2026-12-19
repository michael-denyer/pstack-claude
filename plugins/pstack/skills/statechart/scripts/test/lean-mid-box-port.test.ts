import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Event,
  type Facts,
  FORMAT_VERSION,
  type Goal,
  type Script,
  type Step,
  SUPPORTED_LEAN,
} from "../lean/ir.ts";
import { compileLean } from "../lean/pipeline.ts";

const goal = (id: number, hyps: number[], target: string, tag?: string): Goal => ({
  id,
  tag,
  hyps,
  target,
  final: "assigned",
  closedBy: "proof",
});

const step = (id: number, text: string): Step => ({
  id,
  kind: "Lean.Parser.Tactic.tactic",
  text,
  span: { line: id + 2, column: 2, endLine: id + 2, endColumn: 2 + text.length },
  names: [],
});

const ev = (id: number, before: number, after: number[]): Event => ({
  step: id,
  before: [before],
  after,
  assigned: [before],
  declared: after,
  reach: [[before, after]],
  children: [],
});

const facts = (script: Script): Facts => ({
  format: FORMAT_VERSION,
  lean: SUPPORTED_LEAN,
  file: "T.lean",
  module: "T",
  package: "pkg",
  target: "T.thm",
  targetSpan: { line: 1, column: 0, endLine: 20, endColumn: 1 },
  axioms: [],
  decls: [
    {
      name: "T.thm",
      userName: "T.thm",
      kind: "theorem",
      visible: true,
      isUserDef: false,
      module: "T",
      line: 1,
      doc: undefined,
      statement: "n + 0 = m ∨ m = 0 → n = m ∨ m = 0",
      group: ["T.thm"],
      uses: [],
      sorries: [],
    },
  ],
  outside: [],
  script,
  messages: [],
});

// `cases h` adds `h` to each case's entry. In the inl case, `simp at h` then
// rebinds `h` to a new type, and in the inr case `simp` changes only the target.
const script: Script = {
  bodyText: "by intro h; cases h; simp at h; exact .inl h; simp; exact h",
  roots: [{ goal: 0, where: "body" }],
  goals: [
    goal(0, [], "n + 0 = m ∨ m = 0 → n = m ∨ m = 0"),
    goal(1, [0], "n = m ∨ m = 0"),
    goal(2, [1], "n = m ∨ m = 0", "inl"),
    goal(3, [2], "n = m ∨ m = 0", "inr"),
    goal(4, [3], "n = m ∨ m = 0", "inl"),
    goal(5, [2], "m = 0", "inr"),
  ],
  hyps: [
    { name: "h", type: "n + 0 = m ∨ m = 0", value: undefined },
    { name: "h", type: "n + 0 = m", value: undefined },
    { name: "h", type: "m = 0", value: undefined },
    { name: "h", type: "n = m", value: undefined },
  ],
  steps: [
    step(0, "intro h"),
    step(1, "cases h"),
    step(2, "simp at h"),
    step(3, "exact .inl h"),
    step(4, "simp"),
    step(5, "exact h"),
  ],
  events: [
    ev(0, 0, [1]),
    ev(1, 1, [2, 3]),
    ev(2, 2, [4]),
    ev(3, 4, []),
    ev(4, 3, [5]),
    ev(5, 5, []),
  ],
};

const box = (mmd: string, tactics: string): string => {
  const node = mmd.split("\n").find((line) => line.includes(`<br/>${tactics}")`));
  assert.ok(node, `no box ends with ${tactics}:\n${mmd}`);
  return node;
};

test("a hypothesis rebound inside a box shows its new type below the entry one", () => {
  const mmd = compileLean(facts(script), { tactics: true }).files.get("proof.mmd") ?? "";
  assert.match(
    box(mmd, "simp at h<br/>exact .inl h"),
    /\("\+ h : n \+ 0 = m<br\/>\+ h : n = m<br\/>────────<br\/>/,
  );
});

test("an entry hypothesis that a box leaves alone shows once", () => {
  const mmd = compileLean(facts(script), { tactics: true }).files.get("proof.mmd") ?? "";
  assert.match(box(mmd, "simp<br/>exact h"), /\("\+ h : m = 0<br\/>────────<br\/>/);
});
