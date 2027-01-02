#!/usr/bin/env node
import { createReadStream, lstatSync } from "node:fs";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { agyUserPrompt, claudeUserPrompt, isAgyRecord, text } from "./find-transcript.mjs";
import { jsonlLines } from "./script-lib.mjs";

const UNSAFE_TOOL_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;
const MAX_TOOL_NAME_LENGTH = 128;

// Retain one record at a time and one counter per tool. Source line numbers
// include malformed records and blank lines so they still work in the log.
async function* indexTranscript(path) {
  const tools = new Map();
  let lines = 0;
  let malformedLines = 0;

  const countTool = (rawName) => {
    if (typeof rawName !== "string") return;
    const name = rawName.replace(UNSAFE_TOOL_CHARS, "").slice(0, MAX_TOOL_NAME_LENGTH);
    if (!name.trim()) return;
    const totals = tools.get(name) ?? { name, count: 0, firstLine: lines, lastLine: lines };
    totals.count++;
    totals.lastLine = lines;
    tools.set(name, totals);
  };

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

    if (record?.type !== "user" && record?.type !== "assistant" && isAgyRecord(record)) {
      const prompt = agyUserPrompt(record);
      if (prompt) {
        yield `${JSON.stringify({ type: "prompt", line: lines, text: prompt })}\n`;
      } else if (record.source === "SYSTEM" && record.type === "CHECKPOINT") {
        const content = text(record.content);
        if (content?.trim()) yield `${JSON.stringify({ type: "compaction", line: lines, text: content })}\n`;
      } else if (record.source === "MODEL" && record.type === "PLANNER_RESPONSE" && Array.isArray(record.tool_calls)) {
        for (const call of record.tool_calls) countTool(call?.name);
      }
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
      if (block?.type !== "tool_use") continue;
      countTool(block.name);
    }
  }

  yield `${JSON.stringify({ type: "totals", lines, malformedLines, tools: [...tools.values()] })}\n`;
}

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0]) {
  console.error("usage: index-transcript.mjs <transcript.jsonl>");
  process.exitCode = 2;
} else {
  try {
    if (!lstatSync(args[0]).isFile()) {
      console.error(`index-transcript: ${args[0]} is not a regular file`);
      process.exitCode = 1;
    } else {
      await pipeline(Readable.from(indexTranscript(args[0])), process.stdout);
    }
  } catch (error) {
    console.error(`index-transcript: ${error.message}`);
    process.exitCode = 1;
  }
}
