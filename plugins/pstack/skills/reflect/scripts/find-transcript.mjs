#!/usr/bin/env node
// Locate the transcript whose opening user prompt carries a fragment.
//
//   node find-transcript.mjs <transcripts-dir> <opening-prompt-fragment> [workspace]
//
// Prints the newest matching path, or exits 1 with "no transcript". Covers
// Claude Code's three layouts under one per-project directory (flat
// <id>.jsonl, nested <id>/<id>.jsonl, subagent <id>/subagents/<child>.jsonl),
// Pi's <iso>_<id>.jsonl under its per-cwd sessions directory, GitHub
// Copilot's <id>/events.jsonl under its session-state directory, and
// Antigravity's <id>/.system_generated/logs/transcript.jsonl under its brain
// directory, told apart by Pi's session header line, Copilot's session.start
// event, and Antigravity's step_index/source/type envelope. Each candidate is
// streamed line by line; a Claude Code, Copilot, or Antigravity transcript is
// abandoned at its first typed user record. Copilot searches compare the
// session header's cwd with the workspace (the current directory by default)
// before reading user messages. A Pi session is read to its last entry to find
// the active branch. A Codex rollout is refused by name rather than read as an
// empty Claude transcript.
import { createReadStream, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import process from "node:process";

import { candidates, invokedDirectly, isAgyLogsDir, jsonlLines, rethrowUnlessRemoved } from "./script-lib.mjs";

export function text(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((block) => typeof block?.text === "string")
      .map((block) => block.text)
      .join("\n");
  }
  return null;
}

// `user` records Claude Code writes for a local command (/clear, !cmd) and its
// output, not a prompt the user typed. A skill invocation leads with
// <command-message> and is kept: its <command-args> carry what the user typed.
const LOCAL_COMMAND = /^\s*<(?:command-name|local-command-stdout|bash-input)>/u;

// A Pi session opens with this header line; Claude Code transcripts never do.
const isPiHeader = (record) =>
  record?.type === "session" && Number.isInteger(record.version) && typeof record.cwd === "string";
// A Codex rollout opens with its session metadata.
const isCodexHeader = (record) => record?.type === "session_meta";

// A Copilot events.jsonl opens with this event and records each prompt the
// user typed as a `user.message` event.
const isCopilotHeader = (record) => record?.type === "session.start" && typeof record.data === "object";

// Antigravity transcripts record each step with non-negative integer step_index, non-empty source, and non-empty type.
export const isAgyRecord = (record) =>
  Number.isInteger(record?.step_index) &&
  record.step_index >= 0 &&
  typeof record?.source === "string" &&
  record.source.length > 0 &&
  typeof record?.type === "string" &&
  record.type.length > 0;

export function agyUserPrompt(record) {
  if (record?.source !== "USER_EXPLICIT" || record?.type !== "USER_INPUT") return null;
  const prompt = text(record.content);
  return prompt?.trim() ? prompt : null;
}

const hasTruncatedField = (record) =>
  Array.isArray(record?.truncated_fields) &&
  record.truncated_fields.some((field) => field === "content" || field === "tool_calls");

async function agyOpening(records) {
  let truncated = false;
  for await (const record of records) {
    if (hasTruncatedField(record)) truncated = true;
    const prompt = agyUserPrompt(record);
    if (prompt) return { prompt, truncated };
  }
  return { prompt: null, truncated };
}

async function copilotOpening(head, records, workspace) {
  if (workspace !== undefined) {
    const cwd = head.data?.context?.cwd;
    if (typeof cwd !== "string" || !isAbsolute(cwd)) return null;
    try {
      if (realpathSync(cwd) !== realpathSync(workspace)) return null;
    } catch {
      // A removed or inaccessible workspace cannot identify this session.
      return null;
    }
  }
  for await (const record of records) {
    if (record?.type !== "user.message") continue;
    const prompt = text(record.data?.content);
    if (prompt) return prompt;
  }
  return null;
}

async function* parsed(lines) {
  for await (const line of lines) {
    try {
      yield JSON.parse(line);
    } catch {}
  }
}

async function* prepend(head, rest) {
  yield head;
  yield* rest;
}

// Harness messages Claude Code also writes as plain `user` records: background
// task completion notices and the marker left when the user interrupts a turn.
const HARNESS_MESSAGE = /^\s*(?:<task-notification>|\[Request interrupted)/u;

export function claudeUserPrompt(record) {
  if (record?.type !== "user" || record.isMeta || record.isCompactSummary) return null;
  if (record.origin?.kind === "task-notification") return null;
  const prompt = text(record.message?.content);
  return prompt && !LOCAL_COMMAND.test(prompt) && !HARNESS_MESSAGE.test(prompt) ? prompt : null;
}

// A Claude Code transcript opens with the first prompt the user typed.
async function claudeOpening(records) {
  for await (const record of records) {
    const prompt = claudeUserPrompt(record);
    if (prompt) return prompt;
  }
  return null;
}

// Pi branches in place: every entry is appended to one file and linked to its
// parent by id, and the last entry is the current leaf. The opening prompt is
// the first user message on the path from that leaf to its root, which may not
// be the first one in file order.
async function piOpening(records) {
  const entries = new Map();
  let leaf = null;
  for await (const record of records) {
    if (typeof record?.id !== "string") continue;
    const isUser = record.type === "message" && record.message?.role === "user";
    entries.set(record.id, { parentId: record.parentId ?? null, prompt: isUser ? text(record.message.content) || null : null });
    leaf = record.id;
  }
  let prompt = null;
  const seen = new Set();
  for (let id = leaf; entries.has(id) && !seen.has(id); id = entries.get(id).parentId) {
    seen.add(id);
    prompt = entries.get(id).prompt ?? prompt;
  }
  return prompt;
}

// Readers by opening record. Claude Code writes no header, so its row is last
// and takes every file the others do not claim.
const READERS = [
  [isPiHeader, (head, rest) => piOpening(rest)],
  [isCopilotHeader, (head, rest, path, workspace) => copilotOpening(head, rest, workspace)],
  [isCodexHeader, (head, rest, path) => {
    throw new Error(`${path} is a Codex rollout, which find-transcript does not read; pass the session digest instead`);
  }],
  [isAgyRecord, (head, rest) => agyOpening(prepend(head, rest))],
  [() => true, (head, rest) => claudeOpening(prepend(head, rest))],
];

async function readOpening(path, workspace) {
  const stream = createReadStream(path, { encoding: "utf8" });
  try {
    const records = parsed(jsonlLines(stream));
    const { value: head, done } = await records.next();
    if (done) return { prompt: null, truncated: false };
    const [, read] = READERS.find(([matches]) => matches(head));
    const result = await read(head, records, path, workspace);
    return result && typeof result === "object" ? result : { prompt: result, truncated: false };
  } finally {
    stream.destroy();
  }
}

export async function openingPrompt(path, workspace) {
  return (await readOpening(path, workspace)).prompt;
}

export async function findTranscript(projectsDir, fragment, workspace = process.cwd()) {
  for (const { path } of candidates(projectsDir, 2, { preferCompact: true })) {
    try {
      const { prompt, truncated } = await readOpening(path, workspace);
      if (prompt?.includes(fragment)) return path;
      if ((prompt === null || truncated) && basename(path) === "transcript.jsonl" && isAgyLogsDir(dirname(path))) {
        const full = join(dirname(path), "transcript_full.jsonl");
        if (lstatSync(full, { throwIfNoEntry: false })?.isFile()) {
          try {
            const fullOpening = await readOpening(full, workspace);
            if (fullOpening.prompt?.includes(fragment)) return full;
          } catch (error) {
            rethrowUnlessRemoved(error);
          }
        }
      }
    } catch (error) {
      rethrowUnlessRemoved(error);
    }
  }
  return null;
}

async function main(argv) {
  const [projectsDir, fragment, workspace] = argv;
  if (!projectsDir || !fragment || argv.length > 3) {
    console.error("usage: find-transcript.mjs <transcripts-dir> <opening-prompt-fragment> [workspace]");
    return 2;
  }
  const path = await findTranscript(projectsDir, fragment, workspace);
  if (!path) {
    console.error(`no transcript under ${projectsDir} opens with ${JSON.stringify(fragment)}`);
    return 1;
  }
  console.log(path);
  return 0;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
