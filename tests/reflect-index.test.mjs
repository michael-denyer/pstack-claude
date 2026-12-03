import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../plugins/pstack/skills/reflect/scripts/index-transcript.mjs", import.meta.url));
const user = (content, fields = {}) => ({ type: "user", message: { role: "user", content }, ...fields });
const assistant = (...content) => ({ type: "assistant", message: { role: "assistant", content } });
const text = (value) => ({ type: "text", text: value });
const tool = (name) => ({ type: "tool_use", name, input: { command: "omit this input" } });

function run(...args) {
  return spawnSync("node", [script, ...args], { encoding: "utf8" });
}

test("indexes prompts, compactions and tool calls by source line", () => {
  const dir = mkdtempSync(join(tmpdir(), "reflect index "));
  try {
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reports usage and unreadable transcripts without a successful index", () => {
  const usage = run();
  expect(usage.status).toBe(2);
  expect(usage.stderr).toContain("usage: index-transcript.mjs");
  expect(usage.stdout).toBe("");

  const dir = mkdtempSync(join(tmpdir(), "reflect-index-missing-"));
  try {
    const missing = run(join(dir, "missing.jsonl"));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("missing.jsonl");
    expect(missing.stdout).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
