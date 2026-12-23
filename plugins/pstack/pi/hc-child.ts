import { execFile, execFileSync, spawn } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

import type { AgentChild, ChildExit, HostPolicy, SteerOutcome } from "./agent-child.ts";
import { inspect, terminalHeldByParent } from "./child.ts";
import { alive, signalGroup, startError, terminateGroup } from "./process.ts";
import { envScript } from "./tab-child.ts";
import { replyIn, sizeOf } from "./transcript.ts";

const execHc = promisify(execFile);
const SCREEN_LINES = "30";
const CLOSE_POLL_MS = 200;
const STARTUP_POLL_MS = 500;
// hc answers a get in milliseconds. pidOfTerminal waits for it synchronously, so it gives up on a core that never answers.
const GET_TIMEOUT_MS = 2000;
const NOT_THE_CHILD = new Set(["timeout", "message"]);
const LOAD_ENV = '. "$1" && rm -- "$1" && shift && exec "$@"';

const waitResult = Type.Object({
  reason: Type.String(),
  status: Type.Union([Type.String(), Type.Null()]),
  exit_code: Type.Union([Type.Number(), Type.Null()]),
});
type WaitResult = Static<typeof waitResult>;
const runResult = Type.Object({ address: Type.String() });
const getResult = Type.Object({
  pid: Type.Union([Type.Number(), Type.Null()]),
  status: Type.Union([Type.Object({ state: Type.String() }), Type.Null()]),
  turn: Type.Number(),
});
const sendResult = Type.Object({ started: Type.Optional(Type.Boolean()), wait: Type.Optional(waitResult) });

export interface HcOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  envFile: string;
  graceMs: number;
  transcript: () => string | undefined;
  onStart: (pid: number) => void;
}

export function terminalTermination(platform: NodeJS.Platform, pid: number | undefined): { kind: "hc" } | { kind: "process-group"; pid: number } {
  return platform === "win32" || pid === undefined ? { kind: "hc" } : { kind: "process-group", pid };
}

export class HcChild implements AgentChild {
  readonly exited: Promise<ChildExit>;
  private terminalPid?: number;
  private sending: Promise<unknown> = Promise.resolve();
  // Aborted once the run's turn has ended or the run is being stopped.
  private readonly over = new AbortController();
  private ending = false;

  constructor(
    private readonly name: string,
    command: string,
    args: string[],
    opts: HcOptions,
    prompt: string,
  ) {
    writeFileSync(opts.envFile, envScript({ ...process.env, ...opts.env }, "HC_"), { mode: 0o600 });
    const run = ["run", "--json", "--bg", "--no-notify", "--name", name, "--cwd", opts.cwd, "--", "sh", "-c", LOAD_ENV, "pstack-env", opts.envFile, command, ...args];
    this.exited = this.drive(run, opts, prompt);
  }

  // One at a time: each send is an hc process, and two at once could land in either order.
  steer(message: string): Promise<SteerOutcome> {
    const sent = this.sending.then(() => this.send(message));
    this.sending = sent;
    return sent;
  }

  end(graceMs: number): void {
    this.ending = true;
    this.over.abort();
    this.stop(graceMs);
  }

  signal(signal: NodeJS.Signals): void {
    const termination = terminalTermination(process.platform, this.terminalPid);
    if (termination.kind === "hc") spawn("hc", ["kill", this.name], { detached: true, stdio: "ignore" }).unref();
    else signalGroup(termination.pid, signal);
  }

  // hc holds a message while a person has an unsent draft in the terminal, so a
  // send has no time limit. hc drops one it still holds when its caller goes.
  private async send(message: string): Promise<SteerOutcome> {
    const { signal } = this.over;
    if (signal.aborted) return { kind: "missed" };
    try {
      await execHc("hc", ["send", "--json", "--if", "working", "--", this.name, message], { signal });
    } catch {
      return { kind: "missed" };
    }
    return { kind: signal.aborted ? "missed" : "taken" };
  }

  private async drive(run: string[], opts: HcOptions, prompt: string): Promise<ChildExit> {
    const from = sizeOf(opts.transcript());
    try {
      await hc(runResult, run);
      const { pid } = await hc(getResult, ["get", "--json", this.name]);
      if (pid !== null) {
        this.terminalPid = pid;
        opts.onStart(pid);
      }
      const last = await this.turn(prompt);
      this.over.abort();
      const settled = last.status === "done";
      const stderr = settled || this.ending ? "" : await this.screen();
      const exit = last.reason === "exit" ? last : await this.close(opts.graceMs);
      return { exitCode: exit.exit_code, settled, ...replyIn(opts.transcript(), from), stderr };
    } catch (e) {
      this.over.abort();
      await this.close(opts.graceMs).catch(() => undefined);
      return { exitCode: null, settled: false, finalText: replyIn(opts.transcript(), from).finalText, errorMessage: hcError(e), stderr: "" };
    } finally {
      await quiet(["rm", this.name]);
      try {
        unlinkSync(opts.envFile);
      } catch {}
    }
  }

  private stop(graceMs: number): void {
    const termination = terminalTermination(process.platform, this.terminalPid);
    if (termination.kind === "hc") void quiet(["kill", this.name]);
    else void terminateGroup(termination.pid, () => alive(termination.pid), graceMs, this.exited);
  }

  private async turn(prompt: string): Promise<WaitResult> {
    const ready = await this.wait();
    if (ready.status !== "idle" || this.ending) return ready;
    const { started, wait } = await hc(sendResult, ["send", "--json", "--wait", "--", this.name, prompt]);
    if (started === false) return this.submitAfterStartup();
    return wait && !NOT_THE_CHILD.has(wait.reason) ? wait : this.wait();
  }

  // Pi reports idle before its startup ends, and an Enter before then leaves the prompt in its editor.
  private async submitAfterStartup(): Promise<WaitResult> {
    for (;;) {
      await sleep(STARTUP_POLL_MS);
      const { status, turn } = await hc(getResult, ["get", "--json", this.name]);
      if (status?.state !== "idle" || turn > 0 || this.ending) return this.wait();
      await execHc("hc", ["keys", "--", this.name, "enter"]);
    }
  }

  private async wait(): Promise<WaitResult> {
    for (;;) {
      const state = await hc(waitResult, ["wait", "--json", this.name]);
      if (!NOT_THE_CHILD.has(state.reason)) return state;
    }
  }

  private async close(graceMs: number): Promise<WaitResult> {
    this.stop(graceMs);
    for (;;) {
      const state = await this.wait();
      if (state.reason === "exit") return state;
      await sleep(CLOSE_POLL_MS);
    }
  }

  private screen(): Promise<string> {
    return execHc("hc", ["read", "--lines", SCREEN_LINES, this.name]).then(
      ({ stdout }) => stdout,
      () => "",
    );
  }
}

function pidOfTerminal(name: string): number | undefined {
  const args = ["get", "--json", name];
  try {
    return answer(getResult, args, execFileSync("hc", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: GET_TIMEOUT_MS })).pid ?? undefined;
  } catch {
    return undefined;
  }
}

export const hcPolicy: HostPolicy = {
  ...terminalHeldByParent,
  identify(record) {
    if (record.pid !== undefined) return record;
    const pid = pidOfTerminal(record.agent.id);
    return pid === undefined ? record : { ...record, pid, pidStart: inspect(pid)?.start };
  },
};

async function hc<T extends TSchema>(schema: T, args: string[]): Promise<Static<T>> {
  const { stdout } = await execHc("hc", args);
  return answer(schema, args, stdout);
}

function answer<T extends TSchema>(schema: T, args: string[], stdout: string): Static<T> {
  const result: unknown = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
  if (!Value.Check(schema, result)) throw new Error(`hc ${args[0]} answered: ${stdout.trim().slice(0, 300)}`);
  return result;
}

async function quiet(args: string[]): Promise<void> {
  try {
    await execHc("hc", args);
  } catch {}
}

function hcError(e: unknown): string {
  return (e as { stderr?: string }).stderr?.trim() || startError(e, "hc").message;
}
