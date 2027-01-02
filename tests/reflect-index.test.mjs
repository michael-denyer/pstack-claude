import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "./scratch.mjs";

const script = fileURLToPath(new URL("../plugins/pstack/skills/reflect/scripts/index-transcript.mjs", import.meta.url));
const user = (content, fields = {}) => ({ type: "user", message: { role: "user", content }, ...fields });
const assistant = (...content) => ({ type: "assistant", message: { role: "assistant", content } });
const text = (value) => ({ type: "text", text: value });
const tool = (name) => ({ type: "tool_use", name, input: { command: "omit this input" } });

function run(...args) {
  return spawnSync("node", [script, ...args], { encoding: "utf8" });
}

test("indexes prompts, compactions and tool calls by source line", () => {
  const dir = scratch("reflect index ");
  const transcript = join(dir, "session 'notes'.jsonl");
  const records = [
    JSON.stringify({ type: "summary", summary: "session label" }),
    JSON.stringify(user("<local-command-stdout>command output</local-command-stdout>")),
    JSON.stringify(user("Which work should we defer?\u2028Why?")),
    "",
    JSON.stringify(assistant(tool("Bash"), tool("Read"), tool("Bash"))),
    JSON.stringify(user([{ type: "tool_result", content: "omit this result" }])),
    JSON.stringify(user("injected reminder", { isMeta: true })),
    JSON.stringify({ type: "system", subtype: "compact_boundary" }),
    JSON.stringify(user("Earlier work", { isCompactSummary: true })),
    '{"type":',
    JSON.stringify(assistant(text("ordinary reply"), tool("Read"), tool("mcp__notes__search"))),
    JSON.stringify(user([text("<command-message>reflect</command-message>"), text("Decide what comes next.")])),
    JSON.stringify(user("<task-notification>\n<task-id>a1</task-id>\n</task-notification>")),
    JSON.stringify(user("Background agent finished", { origin: { kind: "task-notification" } })),
    JSON.stringify(user([text("[Request interrupted by user for tool use]")])),
  ];
  writeFileSync(transcript, records.join("\r\n"));

  const result = run(transcript);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
    { type: "prompt", line: 3, text: "Which work should we defer?\u2028Why?" },
    { type: "compaction", line: 9, text: "Earlier work" },
    { type: "prompt", line: 12, text: "<command-message>reflect</command-message>\nDecide what comes next." },
    {
      type: "totals",
      lines: 15,
      malformedLines: 1,
      tools: [
        { name: "Bash", count: 2, firstLine: 5, lastLine: 5 },
        { name: "Read", count: 2, firstLine: 5, lastLine: 11 },
        { name: "mcp__notes__search", count: 1, firstLine: 11, lastLine: 11 },
      ],
    },
  ]);
});

test("indexes Antigravity prompts, checkpoints, tool calls, and malformed lines by source line", () => {
  const dir = scratch("reflect-index-agy-");
  const transcript = join(dir, "transcript.jsonl");
  const step = (step_index, source, type, fields = {}) => JSON.stringify({ step_index, source, type, ...fields });
  const records = [
    step(0, "SYSTEM", "SYSTEM_PROMPT", { content: "session instructions" }),
    step(1, "SYSTEM", "USER_INPUT", { content: "injected system notice" }),
    step(2, "USER_EXPLICIT", "USER_INPUT", { content: "Investigate the flaky build\u2028and fix it" }),
    "",
    step(3, "MODEL", "PLANNER_RESPONSE", {
      content: "Reading files",
      tool_calls: [{ name: "read_file" }, { name: "run_command" }, { name: "read_file" }, { name: "" }, {}],
    }),
    step(4, "SYSTEM", "CHECKPOINT", { content: "" }),
    step(5, "SYSTEM", "CHECKPOINT", { content: "Compacted summary of earlier steps" }),
    '{"step_index":',
    step(6, "MODEL", "PLANNER_RESPONSE", {
      content: "Editing and testing",
      tool_calls: [{ name: "edit_file" }, { name: "run_command" }],
    }),
    step(7, "USER_EXPLICIT", "USER_INPUT", { content: [{ text: "Follow-up question" }, { text: "Verify tests pass" }] }),
  ];
  writeFileSync(transcript, records.join("\n"));

  const result = run(transcript);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
    { type: "prompt", line: 3, text: "Investigate the flaky build\u2028and fix it" },
    { type: "compaction", line: 7, text: "Compacted summary of earlier steps" },
    { type: "prompt", line: 10, text: "Follow-up question\nVerify tests pass" },
    {
      type: "totals",
      lines: 10,
      malformedLines: 1,
      tools: [
        { name: "read_file", count: 2, firstLine: 5, lastLine: 5 },
        { name: "run_command", count: 2, firstLine: 5, lastLine: 9 },
        { name: "edit_file", count: 1, firstLine: 9, lastLine: 9 },
      ],
    },
  ]);
});

test("does not let isAgyRecord preempt Claude records, verifies Agy sources, and sanitizes tool names", () => {
  const dir = scratch("reflect-index-guards-");
  const transcript = join(dir, "transcript.jsonl");
  const longName = `tool_${"x".repeat(200)}`;
  const records = [
    // Claude user/assistant records carrying Agy-like fields must still be indexed as Claude records.
    JSON.stringify({ type: "user", step_index: 0, source: "cli", message: { role: "user", content: "CLAUDE USER PROMPT" } }),
    JSON.stringify({
      type: "assistant",
      step_index: 1,
      source: "cli",
      message: { role: "assistant", content: [tool("Bash")] },
    }),
    // Spoofed/invalid Agy records must be ignored.
    JSON.stringify({ step_index: 2, source: "USER_EXPLICIT", type: "CHECKPOINT", content: "spoofed compaction" }),
    JSON.stringify({
      step_index: 3,
      source: "USER_EXPLICIT",
      type: "PLANNER_RESPONSE",
      tool_calls: [{ name: "spoofed_tool" }],
    }),
    JSON.stringify({ step_index: -1, source: "SYSTEM", type: "CHECKPOINT", content: "negative index" }),
    JSON.stringify({ step_index: 4, source: "", type: "CHECKPOINT", content: "empty source" }),
    JSON.stringify({ step_index: 5, source: "USER_EXPLICIT", type: "USER_INPUT", content: "   \t\n" }),
    JSON.stringify({ step_index: 6, source: "SYSTEM", type: "CHECKPOINT", content: "   " }),
    // Valid Agy record testing tool name sanitization and length cap.
    JSON.stringify({
      step_index: 7,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      tool_calls: [
        { name: "   " },
        { name: "\u200b\u0000\t" },
        { name: "\u202e\u001b\u0085\ufeff\u200bread_file" },
        { name: longName },
        { name: " ".repeat(140) + "late" },
      ],
    }),
  ];
  writeFileSync(transcript, records.join("\n"));

  const result = run(transcript);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
    { type: "prompt", line: 1, text: "CLAUDE USER PROMPT" },
    {
      type: "totals",
      lines: 9,
      malformedLines: 0,
      tools: [
        { name: "Bash", count: 1, firstLine: 2, lastLine: 2 },
        { name: "read_file", count: 1, firstLine: 9, lastLine: 9 },
        { name: longName.slice(0, 128), count: 1, firstLine: 9, lastLine: 9 },
      ],
    },
  ]);
});

test("reports usage and unreadable transcripts without a successful index", () => {
  const usage = run();
  expect(usage.status).toBe(2);
  expect(usage.stderr).toContain("usage: index-transcript.mjs");
  expect(usage.stdout).toBe("");

  const dir = scratch("reflect-index-missing-");
  const missing = run(join(dir, "missing.jsonl"));
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("missing.jsonl");
  expect(missing.stdout).toBe("");

  const real = join(dir, "real.jsonl");
  writeFileSync(real, "");
  const link = join(dir, "link.jsonl");
  symlinkSync(real, link);
  const sym = run(link);
  expect(sym.status).toBe(1);
  expect(sym.stderr).toContain("not a regular file");
  expect(sym.stdout).toBe("");

  const subdir = join(dir, "subdir");
  mkdirSync(subdir);
  const dirRun = run(subdir);
  expect(dirRun.status).toBe(1);
  expect(dirRun.stderr).toContain("not a regular file");
  expect(dirRun.stdout).toBe("");

  const fifo = join(dir, "pipe.jsonl");
  if (spawnSync("mkfifo", [fifo]).status === 0) {
    const fifoRun = run(fifo);
    expect(fifoRun.status).toBe(1);
    expect(fifoRun.stderr).toContain("not a regular file");
    expect(fifoRun.stdout).toBe("");
  }
});
