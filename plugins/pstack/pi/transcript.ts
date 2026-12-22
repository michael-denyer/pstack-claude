// The session file a child pi writes, and what a run's reply is in it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Value } from "typebox/value";

import type { ChildExit } from "./agent-child.ts";

const textPart = Type.Object({ type: Type.Literal("text"), text: Type.String() });
const transcriptReply = Type.Object({
  type: Type.Literal("message"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    content: Type.Array(Type.Unknown()),
    stopReason: Type.Optional(Type.Unknown()),
    errorMessage: Type.Optional(Type.String()),
  }),
});

// Pi names the file <timestamp>_<session id>.jsonl, reopens it on a resume,
// and writes it only once the first message is in.
export function sessionFile({ sessionDir, sessionId }: { sessionDir: string; sessionId: string }): string | undefined {
  try {
    const name = readdirSync(sessionDir).find((n) => n.endsWith(`_${sessionId}.jsonl`));
    return name && join(sessionDir, name);
  } catch {
    return undefined;
  }
}

export function sizeOf(file: string | undefined): number {
  return file ? statSync(file).size : 0;
}

// What was written past `from`, the file's size when the run began.
export function entriesFrom(file: string | undefined, from: number): unknown[] {
  if (!file) return [];
  const lines = readFileSync(file).subarray(from).toString("utf8").split("\n");
  return lines.flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

// An assistant message's text, and the error a run that ends on it has. A
// tool-call-only message is normal mid-run and the next text clears the note; a
// run that ends on one has no answer, only earlier text.
export function readMessage({ content, stopReason, errorMessage }: { content: unknown[]; stopReason?: unknown; errorMessage?: string }): { text: string; errorMessage: string } {
  const text = content
    .filter((part) => Value.Check(textPart, part))
    .map((part) => part.text)
    .join("\n")
    .trim();
  return { text, errorMessage: errorMessage ?? (text ? "" : `(the last assistant message had no text; stop reason: ${String(stopReason)})`) };
}

export function replyOf(entries: unknown[]): Pick<ChildExit, "finalText" | "errorMessage"> {
  const reply = { finalText: "", errorMessage: "" };
  for (const entry of entries) {
    if (!Value.Check(transcriptReply, entry)) continue;
    const { text, errorMessage } = readMessage(entry.message);
    if (text) reply.finalText = text;
    reply.errorMessage = errorMessage;
  }
  return reply;
}

export function replyIn(file: string | undefined, from: number): Pick<ChildExit, "finalText" | "errorMessage"> {
  return replyOf(entriesFrom(file, from));
}
