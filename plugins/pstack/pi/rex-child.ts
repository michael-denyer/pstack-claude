import { execFile } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

import { alive, type ChildExit, signalGroup, terminateGroup } from "./child.ts";
import { envScript, jsonLines, replyOf, sizeOf } from "./hc-child.ts";
import { SETTLE_POLL_MS, settledRun, userMessage } from "./orca-child.ts";

const execFileAsync = promisify(execFile);
const CLOSE_POLL_MS = 200;
const CALL_TIMEOUT_MS = 10_000;
const SCREEN_LINES = 30;
const AGENT_TAB = / \(a[0-9a-f]{16}\)$/;

const createResult = Type.Object({ window_id: Type.String(), block_ids: Type.Array(Type.String(), { minItems: 1 }) });
const processResult = Type.Object({ child: Type.Object({ pid: Type.Number() }) });
const statusResult = Type.Object({ records: Type.Array(Type.Object({ state: Type.String(), kind: Type.Optional(Type.String()), effective_app: Type.Optional(Type.String()) })) });
const windowsResult = Type.Object({
  windows: Type.Array(
    Type.Object({
      window_id: Type.String(),
      label: Type.Optional(Type.String()),
      layers: Type.Array(Type.Object({ blocks: Type.Array(Type.Object({ block_id: Type.String() })) })),
    }),
  ),
});

export interface RexSession {
  cli: string;
  block: string;
}

// Rex exports REX_BLOCK into every terminal it opens, and a block id also names its session.
export function rexSession(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): RexSession | undefined {
  const block = env.REX_BLOCK?.trim();
  if (platform === "win32" || !block) return undefined;
  return { cli: env.REX_BIN_DIR ? join(env.REX_BIN_DIR, "rex") : "rex", block };
}

// The new tab goes after its parent's tab and the agent tabs already following it.
export function placeAfter(windows: Static<typeof windowsResult>["windows"], parentBlock: string, tab: string): string | undefined {
  const start = windows.findIndex((w) => w.layers.some((layer) => layer.blocks.some((b) => b.block_id === parentBlock)));
  if (start < 0) return undefined;
  let after = windows[start].window_id;
  for (const w of windows.slice(start + 1)) {
    if (w.window_id === tab || !AGENT_TAB.test(w.label ?? "")) break;
    after = w.window_id;
  }
  return after;
}

export interface RexOptions {
  session: RexSession;
  title: string;
  cwd: string;
  env: Record<string, string | undefined>;
  files: string;
  graceMs: number;
  transcript: () => string | undefined;
  onStart: (pid: number) => void;
}

export class RexChild {
  readonly pid = undefined;
  readonly activity = undefined;
  readonly exited: Promise<ChildExit>;
  private readonly cli: string;
  private begin!: () => void;
  private readonly begun = new Promise<void>((resolve) => {
    this.begin = resolve;
  });
  private readonly files: Record<string, string>;
  private block?: string;
  private terminalPid?: number;
  private steers = 0;
  private sending: Promise<void> = Promise.resolve();
  private settled = false;
  private ending = false;

  constructor(command: string, args: string[], opts: RexOptions, prompt: string) {
    this.cli = opts.session.cli;
    const files = { env: `${opts.files}.env`, prompt: `${opts.files}.prompt`, script: `${opts.files}.sh`, err: `${opts.files}.err` };
    this.files = files;
    writeFileSync(files.env, envScript({ ...process.env, ...opts.env }, "REX_"), { mode: 0o600 });
    // Pi reads an argument that starts with @ as a file, even after --, and one that starts with / as a command.
    writeFileSync(files.prompt, /^[@/]/.test(prompt) ? ` ${prompt}` : prompt, { mode: 0o600 });
    const from = sizeOf(opts.transcript());
    this.exited = this.drive(this.open([command, ...args], opts), from, opts);
  }

  async steer(message: string): Promise<{ response: { success: boolean; error?: string } | undefined; taken: boolean }> {
    if (/^\s*[!/]/.test(message)) {
      return { response: { success: false, error: "the message starts with ! or /, which pi's editor in the Rex tab would run as a shell or slash command; reword it" }, taken: false };
    }
    if (!message.trim()) return { response: { success: false, error: "the message is empty once pi's editor trims it, so pi would drop it" }, taken: false };
    if (!this.settled && !this.ending) {
      // Counted before the send, so the run cannot settle while the message is on its way.
      this.steers++;
      // One message at a time: pi's editor joins two pastes made before an Enter into one message.
      const previous = this.sending;
      let sent!: () => void;
      this.sending = new Promise((resolve) => {
        sent = resolve;
      });
      try {
        await previous;
        return await this.send(message);
      } finally {
        sent();
      }
    }
    return { response: undefined, taken: false };
  }

  private async send(message: string): Promise<{ response: { success: boolean; error?: string } | undefined; taken: boolean }> {
    // Pi keeps text typed into the tab before it has started in its editor, unsubmitted.
    const begun = await Promise.race([this.begun.then(() => true), this.exited.then(() => false)]);
    const block = begun && !this.settled && !this.ending ? this.block : undefined;
    let refusal: string | undefined;
    let tooLong = false;
    try {
      refusal = block && (await this.dialog(block));
      if (block && !refusal) {
        const paste = { block_id: block, event: { type: "paste", payload: { text: message } } };
        await this.exec(["api", "call", "-s", block, "block.event", JSON.stringify(paste)]);
        await this.exec(["send-key", "-b", block, "enter"]);
        if (!this.ending) return { response: { success: true }, taken: true };
      }
    } catch (e) {
      tooLong = (e as NodeJS.ErrnoException).code === "E2BIG";
    }
    this.steers--;
    if (refusal) return { response: { success: false, error: refusal }, taken: false };
    if (tooLong) return { response: { success: false, error: "the message is longer than one command-line argument can be; put it in a file and name the file" }, taken: false };
    return { response: undefined, taken: false };
  }

  end(graceMs: number): void {
    this.ending = true;
    this.stop(graceMs);
  }

  signal(signal: NodeJS.Signals): void {
    if (this.terminalPid !== undefined) signalGroup(this.terminalPid, signal);
    else this.removeFiles();
  }

  // Pi reports OSC 7501 status to its terminal; typing while it shows a dialog would answer the dialog.
  private async dialog(block: string): Promise<string | undefined> {
    const { records } = await this.rex(statusResult, ["block", "call", "-b", block, "program_status"]);
    const blocked = records.find((r) => r.effective_app === "pi" && r.state === "blocked");
    return blocked && `the agent is waiting on a ${blocked.kind ? `${blocked.kind} ` : ""}dialog in its Rex tab; answer it there`;
  }

  private async open(argv: string[], opts: RexOptions): Promise<number> {
    const { env, prompt, script, err } = this.files;
    const launch = `. ${quote(env)} && rm -- ${quote(env)} && p=$(cat ${quote(prompt)}; printf x) && p=\${p%x} && rm -- ${quote(prompt)} && cd ${quote(opts.cwd)} && exec ${argv.map(quote).join(" ")} -- "$p" 2>>${quote(err)}\n`;
    writeFileSync(script, launch, { mode: 0o600 });
    const parent = opts.session.block;
    const created = await this.rex(createResult, ["window", "new", "-s", parent, "--focus=false", "--shell=none", "--cwd", opts.cwd, "--json", "--", "sh", script]);
    // Kept as soon as each is known, so a failure from here on still closes the tab and a stop still reaches pi.
    this.block = created.block_ids[0];
    const { child } = await this.rex(processResult, ["block", "call", "-b", this.block, "process"]);
    this.terminalPid = child.pid;
    opts.onStart(child.pid);
    if (this.ending) this.stop(opts.graceMs);
    // The label and the tab order are for the person watching; a run never fails on them.
    await this.exec(["window", "rename", "-s", parent, created.window_id, "--", opts.title]).catch(() => undefined);
    const after = await this.rex(windowsResult, ["window", "ls", "-s", parent, "--json"]).then((ls) => placeAfter(ls.windows, parent, created.window_id), () => undefined);
    if (after) await this.exec(["window", "move", "-s", parent, created.window_id, "--after", after]).catch(() => undefined);
    return child.pid;
  }

  private async drive(created: Promise<number>, from: number, opts: RexOptions): Promise<ChildExit> {
    const written = () => {
      const file = opts.transcript();
      return file ? jsonLines(readFileSync(file).subarray(from).toString("utf8")) : [];
    };
    try {
      const pid = await created;
      let run: Pick<ChildExit, "interruption"> | undefined;
      // Pi writes a failed reply before the context edit that drops it for a retry.
      let seen = -1;
      while (!run && alive(pid)) {
        await sleep(SETTLE_POLL_MS);
        if (!alive(pid)) break;
        const entries = written();
        if (entries.some(userMessage)) this.begin();
        const ready = settledRun(entries, this.steers, "Rex");
        run = ready && entries.length === seen ? ready : undefined;
        seen = ready ? entries.length : -1;
      }
      this.settled = run !== undefined;
      const entries = written();
      const stderr = this.settled || this.ending ? "" : readText(this.files.err) || (await this.screen());
      await this.close(opts.graceMs);
      return { exitCode: null, settled: this.settled, ...replyOf(entries), interruption: run?.interruption, stderr };
    } catch (e) {
      await this.close(opts.graceMs);
      return { exitCode: null, settled: false, finalText: replyOf(written()).finalText, errorMessage: rexError(e), stderr: "" };
    } finally {
      this.removeFiles();
    }
  }

  private removeFiles(): void {
    for (const file of Object.values(this.files)) {
      try {
        unlinkSync(file);
      } catch {}
    }
  }

  private stop(graceMs: number): void {
    const pid = this.terminalPid;
    if (pid !== undefined) void terminateGroup(pid, () => alive(pid), graceMs, this.exited);
  }

  // Rex closes a block whose program exits cleanly, and keeps one a signal ended.
  private async close(graceMs: number): Promise<void> {
    this.stop(graceMs);
    while (this.terminalPid !== undefined && alive(this.terminalPid)) await sleep(CLOSE_POLL_MS);
    if (this.block !== undefined) await this.exec(["block", "close", this.block]).catch(() => undefined);
  }

  private screen(): Promise<string> {
    if (this.block === undefined) return Promise.resolve("");
    return this.exec(["capture", "-b", this.block, "--trim"]).then(
      (stdout) => stdout.trimEnd().split("\n").slice(-SCREEN_LINES).join("\n"),
      () => "",
    );
  }

  private async exec(args: string[]): Promise<string> {
    const { stdout } = await execFileAsync(this.cli, args, { timeout: CALL_TIMEOUT_MS }).catch((e: { killed?: boolean }) => {
      throw e.killed ? new Error(`rex ${args[0]} ${args[1]} did not answer within ${CALL_TIMEOUT_MS / 1000} s`) : e;
    });
    return stdout;
  }

  private async rex<T extends TSchema>(schema: T, args: string[]): Promise<Static<T>> {
    const stdout = await this.exec(args);
    let answer: unknown;
    try {
      answer = JSON.parse(stdout);
    } catch {}
    if (!Value.Check(schema, answer)) throw new Error(`rex ${args[0]} ${args[1]} answered: ${stdout.trim().slice(0, 300)}`);
    return answer;
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

function rexError(e: unknown): string {
  return ((e as { stderr?: string }).stderr?.trim() || (e as Error).message).replace(/^Error:\s*/, "");
}
