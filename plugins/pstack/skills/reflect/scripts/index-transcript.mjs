#!/usr/bin/env node
import { createReadStream } from "node:fs";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { claudeUserPrompt, text } from "./find-transcript.mjs";
import { jsonlLines } from "./script-lib.mjs";

// Retain one record at a time and one counter per tool. Source line numbers
// include malformed records and blank lines so they still work in the log.
async function* indexTranscript(path) {
  const tools = new Map();
  let lines = 0;
  let malformedLines = 0;

  for await (const line of jsonlLines(createReadStream(path, { encoding: "utf8" }))) {
    lines++;
    if (!line.trim()) continue;

    let record;
    try {
      record = JSON.parse(line);
    } catch {
      malformedLines++;
      continue;
    }

    if (record?.type === "user") {
      const compaction = record.isCompactSummary === true;
      const content = compaction ? text(record.message?.content) : claudeUserPrompt(record);
      if (content) {
        const type = compaction ? "compaction" : "prompt";
        yield `${JSON.stringify({ type, line: lines, text: content })}\n`;
      }
    }

    if (record?.type !== "assistant" || !Array.isArray(record.message?.content)) continue;
    for (const block of record.message.content) {
      if (block?.type !== "tool_use" || typeof block.name !== "string" || !block.name) continue;
      const totals = tools.get(block.name) ?? { name: block.name, count: 0, firstLine: lines, lastLine: lines };
      totals.count++;
      totals.lastLine = lines;
      tools.set(block.name, totals);
    }
  }

  yield `${JSON.stringify({ type: "totals", lines, malformedLines, tools: [...tools.values()] })}\n`;
}

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0]) {
  console.error("usage: index-transcript.mjs <claude-transcript.jsonl>");
  process.exitCode = 2;
} else {
  try {
    await pipeline(Readable.from(indexTranscript(args[0])), process.stdout);
  } catch (error) {
    console.error(`index-transcript: ${error.message}`);
    process.exitCode = 1;
  }
}
