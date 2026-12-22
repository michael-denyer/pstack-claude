import { type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { RpcCommand } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import type { RunningRecord } from "./agents.ts";

const STDERR_CAP = 8 * 1024;
const CLOSE_AFTER_EXIT_MS = 2000;
// How often terminateGroup checks whether the group's leader is gone.
const EXIT_POLL_MS = 50;

// What this reader takes from pi's stdout. The stream is pi's, but a line, or
// the part of one a field comes from, is checked against these before the
// field is read, and a line that fits none is skipped: one that lacks a field
// must not end the agent.
const answerLine = Type.Object({ type: Type.Literal("response"), id: Type.String() });
const responseSchema = Type.Object({ success: Type.Boolean(), error: Type.Optional(Type.String()) });
type Answer = Static<typeof responseSchema>;
const handledPrompt = Type.Object({ command: Type.Literal("prompt"), data: Type.Object({ disposition: Type.Literal("handled") }) });
const assistantEndLine = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({ role: Type.Literal("assistant"), content: Type.Array(Type.Unknown()), stopReason: Type.Optional(Type.Unknown()) }),
});
const textPart = Type.Object({ type: Type.Literal("text"), text: Type.String() });
const failedMessage = Type.Object({ errorMessage: Type.String() });
const settledLine = Type.Object({ type: Type.Literal("agent_settled") });
const toolStartLine = Type.Object({ type: Type.Literal("tool_execution_start"), toolCallId: Type.String(), toolName: Type.String(), args: Type.Unknown() });
const toolEndLine = Type.Object({ type: Type.Literal("tool_execution_end"), toolCallId: Type.String() });
// Dialogs block the child until the client answers; a notify or status needs none.
const dialogLine = Type.Object({
  type: Type.Literal("extension_ui_request"),
  id: Type.String(),
  method: Type.Union([Type.Literal("select"), Type.Literal("confirm"), Type.Literal("input"), Type.Literal("editor")]),
});

export interface ChildExit {
  exitCode: number | null;
  // Whether the run reached agent_settled, which is when its work was done.
  settled: boolean;
  finalText: string;
  // "" when the run ended cleanly.
  errorMessage: string;
  stderr: string;
  interruption?: string;
}

export interface HostCheckout {
  id?: string;
  path: string;
  branch?: string;
}

// What a running child is doing, last event wins. It lives only in this
// process's memory: nothing appends it to the session or sends it as a message,
// and the model sees it only in a list_agents result.
export interface Activity {
  // The tool call in flight, or the last one once it ended.
  tool?: { name: string; args: string; running: boolean };
  said?: string;
  // ISO time of the last activity event.
  at: string;
}

const TOOL_ARGS_CAP = 80;
const SAID_CAP = 120;

const cap = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function summarizeArgs(args: unknown): string {
  const fields = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const named = ["command", "pattern", "path", "file_path"].map((name) => fields[name]).find((value) => typeof value === "string");
  return cap(oneLine(named ?? JSON.stringify(args) ?? ""), TOOL_ARGS_CAP);
}

export function assistantText(content: unknown[]): string {
  return content
    .filter((part) => Value.Check(textPart, part))
    .map((part) => part.text)
    .join("\n")
    .trim();
}

// One `pi --mode rpc` process: the parent's only handle on its stdin and the
// only reader of its stdout. The prompt goes in as a command, so argv never
// caps it and a leading @ is never a file. A rejected prompt, or one an
// extension command consumed, starts no run and so brings no agent_settled;
// stdin closes at once then, and otherwise at the first agent_settled, after
// which pi exits on its own.
export class PiChild {
  readonly pid: number | undefined;
  readonly exited: Promise<ChildExit>;
  private readonly proc: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly exitGraceMs: number;
  private readonly onActivity?: () => void;
  private readonly pending = new Map<string, (response: Answer | undefined) => void>();
  private nextId = 0;
  private open = true;
  private closeTimer?: NodeJS.Timeout;
  private settled = false;
  private finalText = "";
  private errorMessage = "";
  private stderr = "";
  private latest?: Activity;
  // Tool calls from one message can run in parallel; only the end of the call
  // shown ends it.
  private toolCallId?: string;

  constructor(command: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; exitGraceMs: number; onActivity?: () => void }, prompt: string) {
    this.exitGraceMs = opts.exitGraceMs;
    this.onActivity = opts.onActivity;
    this.proc = spawn(command, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.proc.pid;
    this.proc.stdin.on("error", () => {});
    const stdout = lineSplitter((line) => this.onLine(line));
    this.proc.stdout.on("data", stdout.write);
    this.proc.stderr.on("data", (b: Buffer) => {
      this.stderr = (this.stderr + b.toString("utf8")).slice(-STDERR_CAP);
    });
    this.exited = new Promise<ChildExit>((resolve) => {
      let exitCode: number | null = null;
      let done = false;
      const finish = (spawnError?: Error) => {
        if (done) return;
        done = true;
        this.open = false;
        clearTimeout(this.closeTimer);
        stdout.end();
        if (spawnError) this.errorMessage = spawnError.message;
        for (const settle of this.pending.values()) settle(undefined);
        this.pending.clear();
        resolve({ exitCode: spawnError ? null : exitCode, settled: this.settled, finalText: this.finalText, errorMessage: this.errorMessage, stderr: this.stderr });
      };
      this.proc.on("error", finish);
      // A process holding the pipes open after pi exited must not keep the
      // agent running; it is not signalled, since it is not one this runner
      // spawned.
      let pipeTimer: NodeJS.Timeout | undefined;
      this.proc.on("exit", (code) => {
        exitCode = code;
        pipeTimer = setTimeout(() => {
          this.proc.stdout.destroy();
          this.proc.stderr.destroy();
          finish();
        }, CLOSE_AFTER_EXIT_MS).unref();
      });
      this.proc.on("close", (code) => {
        clearTimeout(pipeTimer);
        exitCode = code ?? exitCode;
        finish();
      });
    });
    void this.command({ type: "prompt", message: prompt }).then((response) => {
      if (!response) return;
      if (!response.success) this.errorMessage = response.error ?? "pi rejected the prompt";
      else if (Value.Check(handledPrompt, response)) {
        this.errorMessage = "pi consumed the prompt as an extension command, so no agent run started. Send the task as plain text.";
      } else return;
      this.close();
    });
  }

  get activity(): Activity | undefined {
    return this.latest;
  }

  private note(change: Pick<Activity, "tool"> | Pick<Activity, "said">): void {
    this.latest = { ...this.latest, ...change, at: new Date().toISOString() };
    this.onActivity?.();
  }

  // Resolves with pi's response, or undefined when stdin is closed or the
  // process exits first.
  command(command: RpcCommand): Promise<Answer | undefined> {
    return new Promise((resolve) => this.send(command, resolve));
  }

  // Pi answers a steer it reads after settling with "queued" and never runs
  // it, since it exits on EOF. So a steer was taken into the run only when the
  // run had not settled as its response was read, which is when `taken` is
  // decided: the settle can follow in the same chunk of output.
  steer(message: string): Promise<{ response: Answer | undefined; taken: boolean }> {
    return new Promise((resolve) =>
      this.send({ type: "steer", message }, (response) => resolve({ response, taken: response?.success === true && !this.settled })),
    );
  }

  private send(command: RpcCommand, onResponse: (response: Answer | undefined) => void): void {
    if (!this.open) return onResponse(undefined);
    const id = `c${++this.nextId}`;
    this.pending.set(id, onResponse);
    this.proc.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
  }

  // Pi exits on EOF once idle. One that does not is ended, since nothing else
  // would end the agent.
  close(): void {
    if (!this.endInput()) return;
    this.closeTimer = setTimeout(() => this.terminate(this.exitGraceMs), this.exitGraceMs).unref();
  }

  // Ends the run now: stdin closes and one SIGTERM-then-SIGKILL ladder starts,
  // in place of the one close() would have armed.
  end(graceMs: number): void {
    void this.command({ type: "abort" });
    this.endInput();
    clearTimeout(this.closeTimer);
    this.terminate(graceMs);
  }

  private endInput(): boolean {
    if (!this.open) return false;
    this.open = false;
    this.proc.stdin.end();
    return true;
  }

  private terminate(graceMs: number): void {
    if (this.pid) terminateGroup(this.pid, () => this.running, graceMs, this.exited);
  }

  // Signals the child's group only while the child itself is alive: once it
  // has exited the group id may belong to a process this runner never spawned.
  signal(signal: NodeJS.Signals): void {
    if (this.pid && this.running) signalGroup(this.pid, signal);
  }

  private get running(): boolean {
    return this.proc.exitCode === null && this.proc.signalCode === null;
  }

  private onLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (Value.Check(answerLine, parsed)) {
      // A response that is not pi's shape still answers its command, as a failure.
      const malformed = { success: false, error: `malformed response: ${JSON.stringify(parsed).slice(0, 200)}` };
      this.pending.get(parsed.id)?.(Value.Check(responseSchema, parsed) ? parsed : malformed);
      this.pending.delete(parsed.id);
    } else if (Value.Check(assistantEndLine, parsed)) {
      // A tool-call-only message is normal mid-run and the next text clears
      // the note; a run that ends on one has no answer, only earlier text.
      const { message } = parsed;
      const text = assistantText(message.content);
      if (text) {
        this.finalText = text;
        this.note({ said: cap(oneLine(text.split("\n")[0]), SAID_CAP) });
      }
      if (Value.Check(failedMessage, message)) this.errorMessage = message.errorMessage;
      else this.errorMessage = text ? "" : `(the last assistant message had no text; stop reason: ${String(message.stopReason)})`;
    } else if (Value.Check(toolStartLine, parsed)) {
      this.toolCallId = parsed.toolCallId;
      this.note({ tool: { name: parsed.toolName, args: summarizeArgs(parsed.args), running: true } });
    } else if (Value.Check(toolEndLine, parsed)) {
      const tool = this.latest?.tool;
      if (tool && parsed.toolCallId === this.toolCallId) this.note({ tool: { ...tool, running: false } });
    } else if (Value.Check(settledLine, parsed)) {
      this.settled = true;
      this.close();
    } else if (Value.Check(dialogLine, parsed)) {
      this.proc.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: parsed.id, cancelled: true })}\n`);
    }
  }
}

export type AgentChild = Pick<PiChild, "pid" | "exited" | "activity" | "steer" | "end" | "signal">;

// What became of a restored running record's run, as its host reports it:
// - kept: another live pi holds it;
// - orphan: it is the record's run, and no live pi holds it;
// - unknown: something runs, and the host cannot tell whether it is the agent's;
// - gone: nothing of the run is left.
export type Fate = "kept" | "orphan" | "unknown" | "gone";

// Splits pi's stdout into lines on LF only: a Unicode line separator is valid
// inside a JSON string.
export function lineSplitter(onLine: (line: string) => void): { write(chunk: Buffer | string): void; end(): void } {
  const decoder = new StringDecoder("utf8");
  let buffered = "";
  const feed = (text: string) => {
    buffered += text;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  };
  return {
    write: (chunk) => feed(decoder.write(chunk)),
    end: () => {
      feed(decoder.end());
      if (buffered) onLine(buffered);
    },
  };
}

// A process, or with a negative pid its whole group. EPERM means it exists
// under another user.
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {}
}

// SIGTERM to the group now, SIGKILL if `ours` still holds after the grace
// period. `ours` guards both signals, since a reused pid is not ours to signal.
// Resolves when the signal attempt ends, or earlier once the leader is gone,
// so no timer outlives it: a poll watches for that, and a caller whose `ours`
// fails once its run's `exited` settles passes it to end the wait at once. A
// restored orphan can retry if either identity check was unavailable during
// this attempt.
export function terminateGroup(pid: number, ours: () => boolean, graceMs: number, exited?: Promise<unknown>): Promise<void> {
  if (!ours()) return Promise.resolve();
  signalGroup(pid, "SIGTERM");
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      clearInterval(poll);
      resolve();
    };
    const timer = setTimeout(() => {
      if (ours()) signalGroup(pid, "SIGKILL");
      end();
    }, graceMs).unref();
    const poll = setInterval(() => !alive(pid) && end(), EXIT_POLL_MS).unref();
    const settled = () => !ours() && end();
    void exited?.then(settled, settled);
  });
}

// What the system records about a live process, or undefined when it cannot
// say. Neither value is the process's to change, unlike its arguments: pi sets
// its title, and ps then shows that in their place. Linux keeps both in /proc,
// the start as clock ticks since boot. ps works its start time out from the
// wall clock there, so a clock change moves it, and ps is asked only where
// /proc is missing, with the locale and time zone pinned so the text is the
// same on every read.
export function inspect(pid: number): { parentPid: number; start: string } | undefined {
  let stat = "";
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {}
  // State, parent pid, and 17 more fields up to the start time. They follow
  // the command name, which is in parentheses and may hold any character.
  const proc = /^ \S (\d+)(?: \S+){17} (\d+) /.exec(stat.slice(stat.lastIndexOf(")") + 1));
  if (proc) return { parentPid: Number(proc[1]), start: proc[2] };
  const ps = spawnSync("ps", ["-o", "ppid=", "-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const m = ps.status === 0 ? /^\s*(\d+)\s+(\S.*\S)\s*$/.exec(ps.stdout) : null;
  return m ? { parentPid: Number(m[1]), start: m[2] } : undefined;
}

// How a restored session finds out what became of a run, and ends one nobody holds.
export interface HostPolicy {
  // Fills in what the record lacks, before the first look at it.
  identify?(record: RunningRecord): RunningRecord;
  fate(record: RunningRecord): Fate;
  reap(record: RunningRecord, killGraceMs: number): Promise<Fate>;
  notEnded(record: RunningRecord): string;
}

// A process host's run is the process the record names by pid and start time. An
// hc record written before its pid takes both from hc, in hcPolicy.
function processPolicy(launcherHolds: (processParentPid: number, record: RunningRecord) => boolean): HostPolicy {
  const fate = (record: RunningRecord): Fate => {
    const { pid, pidStart, parentPid } = record;
    if (pid === undefined || !alive(pid)) return "gone";
    const info = inspect(pid);
    if (info && pidStart !== undefined && info.start !== pidStart) return "gone";
    // With no word from the system, two live pids keep the record: calling a
    // live agent stopped would let a message start a second process on its session.
    const launcherHasIt = info ? launcherHolds(info.parentPid, record) : alive(parentPid);
    if (parentPid !== process.pid && launcherHasIt) return "kept";
    return info && info.start === pidStart ? "orphan" : "unknown";
  };
  return {
    fate,
    // Stops an orphan process, by its group so the bash command it has running goes too.
    // No other fate is signalled: a pid that may have been reused is not ours to hit.
    async reap(record, killGraceMs) {
      if (record.pid !== undefined) await terminateGroup(record.pid, () => fate(record) === "orphan", killGraceMs);
      return fate(record);
    },
    notEnded: ({ pid }) => `previous process (pid ${pid}) has not exited`,
  };
}

export const processHeldByParent = processPolicy((processParentPid, { parentPid }) => processParentPid === parentPid);
// A terminal's program is a child of its terminal server (herdr-core, Orca, Rex), not of the pi that launched it.
export const terminalHeldByParent = processPolicy((_, { parentPid, parentStart }) => {
  // A launcher the system will not describe falls back to the alive check, as one with no recorded start does.
  const launcher = parentStart === undefined ? undefined : inspect(parentPid);
  return launcher ? launcher.start === parentStart : alive(parentPid);
});
