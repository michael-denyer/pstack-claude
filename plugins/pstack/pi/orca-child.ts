import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

import type { ChildExit, HostCheckout } from "./agent-child.ts";
import { alive, signalGroup, terminateGroup } from "./process.ts";
import {
  driveTabRun,
  E2BIG_STEER_ERROR,
  type LaunchFiles,
  prepareLaunchFiles,
  removeLaunchFiles,
  SETTLE_POLL_MS,
  settledRun,
  shellQuote,
  type SteerResult,
  userMessage,
  validateTabSteer,
  waitProcessExit,
  writeLaunchScript,
} from "./tab-child.ts";
import { sizeOf } from "./transcript.ts";

export { SETTLE_POLL_MS, settledRun, userMessage };

const execFileAsync = promisify(execFile);
export const DEFAULT_CALL_TIMEOUT_MS = 10_000;
export const DEFAULT_CREATE_TIMEOUT_MS = 60_000;
const timeoutStore = new AsyncLocalStorage<{ callMs: number; createMs: number }>();
const currentCallTimeoutMs = (): number => timeoutStore.getStore()?.callMs ?? DEFAULT_CALL_TIMEOUT_MS;
const currentCreateTimeoutMs = (): number => timeoutStore.getStore()?.createMs ?? DEFAULT_CREATE_TIMEOUT_MS;

export function withOrcaTimeouts<T>(overrides: { callMs?: number; createMs?: number }, fn: () => Promise<T>): Promise<T> {
  const inherited = timeoutStore.getStore();
  return timeoutStore.run(
    {
      callMs: overrides.callMs ?? inherited?.callMs ?? DEFAULT_CALL_TIMEOUT_MS,
      createMs: overrides.createMs ?? inherited?.createMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    },
    fn,
  );
}

const createResult = Type.Object({ result: Type.Object({ terminal: Type.Object({ handle: Type.String(), processId: Type.Number() }) }) });
const worktreeResult = Type.Object({ result: Type.Object({ worktree: Type.Object({ id: Type.String(), path: Type.String(), branch: Type.String() }) }) });
const sendResult = Type.Object({ result: Type.Object({ send: Type.Object({ accepted: Type.Boolean() }) }) });
const readResult = Type.Object({ result: Type.Object({ terminal: Type.Object({ tail: Type.Array(Type.String()) }) }) });
const failedResult = Type.Object({ error: Type.Object({ message: Type.String() }) });

export interface OrcaSession {
  cli: string;
  worktree: { id: string } | { path: string };
}

const selector = (worktree: OrcaSession["worktree"]): string => ("id" in worktree ? `id:${worktree.id}` : `path:${worktree.path}`);

// Orca's macOS app sets no ORCA_CLI_COMMAND, and on Linux a bare orca is the screen reader.
export function orcaSession(root: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): OrcaSession | undefined {
  if (platform === "win32") return undefined;
  const inOrca = env.ORCA_TERMINAL_HANDLE || env.ORCA_STRUCTURED_SESSION;
  const cli = env.ORCA_CLI_COMMAND || (platform === "darwin" ? "orca" : undefined);
  const id = env.ORCA_WORKTREE_ID || env.ORCA_WORKSPACE_ID;
  return inOrca && cli ? { cli, worktree: id ? { id } : { path: root } } : undefined;
}

export async function opensTabs(session: OrcaSession): Promise<boolean> {
  if ("id" in session.worktree) return true;
  return execFileAsync(session.cli, ["worktree", "show", `--worktree=${selector(session.worktree)}`, "--json"], { timeout: currentCallTimeoutMs() }).then(
    () => true,
    () => false,
  );
}

export interface OrcaOptions {
  runId?: string;
  session: OrcaSession;
  title: string;
  cwd: string;
  env: Record<string, string | undefined>;
  files: string;
  graceMs: number;
  transcript: () => string | undefined;
  onStart: (pid: number) => void;
  create?: { name: string; onWorktree: (checkout: HostCheckout) => void };
}

export class OrcaChild {
  readonly pid = undefined;
  readonly activity = undefined;
  readonly exited: Promise<ChildExit>;
  private readonly cli: string;
  private begin!: () => void;
  private readonly begun = new Promise<void>((resolve) => {
    this.begin = resolve;
  });
  private readonly files: LaunchFiles;
  private handle?: string;
  private terminalPid?: number;
  private steers = 0;
  private settled = false;
  private ending = false;

  constructor(command: string, args: string[], opts: OrcaOptions, prompt: string) {
    this.cli = opts.session.cli;
    this.files = prepareLaunchFiles(opts.files, opts.env, "ORCA_", prompt);
    const from = sizeOf(opts.transcript());
    this.exited = driveTabRun({
      host: "Orca",
      runId: opts.runId,
      created: this.open([command, ...args], opts),
      from,
      files: this.files,
      transcript: () => opts.transcript(),
      onBegin: () => this.begin(),
      getSteers: () => this.steers,
      isEnding: () => this.ending,
      onSettled: (settled) => {
        this.settled = settled;
      },
      screen: () => this.screen(),
      close: () => this.close(opts.graceMs),
      formatError: orcaError,
    });
  }

  async steer(message: string): Promise<SteerResult> {
    const invalid = validateTabSteer(message, "Orca");
    if (invalid) return invalid;
    if (!this.settled && !this.ending) {
      // Counted before the send, so the run cannot settle while the message is on its way.
      this.steers++;
      // Pi keeps text typed into the tab before it has started in its editor, unsubmitted.
      const begun = await Promise.race([this.begun.then(() => true), this.exited.then(() => false)]);
      const handle = begun && !this.settled && !this.ending ? this.handle : undefined;
      let tooLong = false;
      try {
        const sent = handle && (await this.orca(sendResult, ["terminal", "send", `--terminal=${handle}`, `--text=${message}`, "--enter"]));
        if (sent && sent.result.send.accepted && !this.ending) return { response: { success: true }, taken: true };
      } catch (e) {
        tooLong = (e as NodeJS.ErrnoException).code === "E2BIG";
      }
      this.steers--;
      if (tooLong) return { response: { success: false, error: E2BIG_STEER_ERROR }, taken: false };
    }
    return { response: undefined, taken: false };
  }

  end(graceMs: number): void {
    this.ending = true;
    this.stop(graceMs);
  }

  signal(signal: NodeJS.Signals): void {
    if (this.terminalPid !== undefined) signalGroup(this.terminalPid, signal);
    else removeLaunchFiles(this.files);
  }

  private async open(argv: string[], opts: OrcaOptions): Promise<number> {
    const { worktree, cwd } = opts.create ? await this.createWorkspace(opts.create, opts) : { worktree: opts.session.worktree, cwd: opts.cwd };
    writeLaunchScript(this.files, cwd, argv, opts.runId);
    const created = await this.orca(createResult, [
      "terminal",
      "create",
      `--worktree=${selector(worktree)}`,
      `--title=${opts.title}`,
      `--command=exec sh ${shellQuote(this.files.script)}`,
    ]);
    const { handle, processId } = created.result.terminal;
    this.handle = handle;
    this.terminalPid = processId;
    opts.onStart(processId);
    if (this.ending) this.stop(opts.graceMs);
    return processId;
  }

  // No --repo: Orca takes the repo from the workspace the CLI's directory is in.
  private async createWorkspace({ name, onWorktree }: NonNullable<OrcaOptions["create"]>, { session, cwd }: OrcaOptions): Promise<{ worktree: OrcaSession["worktree"]; cwd: string }> {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd, timeout: currentCallTimeoutMs() }).catch((e: { stderr?: string; message: string }) => {
      throw new Error(`git rev-parse HEAD, for the commit of the Orca workspace, failed: ${e.stderr?.trim() || e.message}`);
    });
    if (this.ending) throw new Error("stopped before its tab opened");
    const head = stdout.trim();
    const args = ["worktree", "create", `--name=${name}`, `--parent-worktree=${selector(session.worktree)}`, `--base-branch=${head}`];
    // A create whose reply was lost may still have made the workspace.
    const made = await this.orca(worktreeResult, ["worktree", "show", `--worktree=name:${name}`], { cwd }).catch(() => undefined);
    if (!made && this.ending) throw new Error("stopped before its tab opened");
    const { id, path, branch } = (made ?? (await this.orca(worktreeResult, args, { cwd, timeout: currentCreateTimeoutMs() }))).result.worktree;
    onWorktree({ id, path, branch: branch.replace(/^refs\/heads\//, "") });
    if (this.ending) throw new Error("stopped before its tab opened");
    return { worktree: { id }, cwd: path };
  }

  private stop(graceMs: number): void {
    const pid = this.terminalPid;
    if (pid !== undefined) void terminateGroup(pid, () => alive(pid), graceMs, this.exited);
  }

  private async close(graceMs: number): Promise<void> {
    this.stop(graceMs);
    await waitProcessExit(() => this.terminalPid);
    // Orca usually removes the tab itself once pi is gone, and then there is nothing to close.
    if (this.handle !== undefined) await this.orca(Type.Unknown(), ["terminal", "close", `--terminal=${this.handle}`]).catch(() => undefined);
  }

  private screen(): Promise<string> {
    return this.orca(readResult, ["terminal", "read", `--terminal=${this.handle}`, "--screen"]).then(
      ({ result }) => result.terminal.tail.join("\n"),
      () => "",
    );
  }

  private async orca<T extends TSchema>(schema: T, args: string[], { cwd, timeout = currentCallTimeoutMs() }: { cwd?: string; timeout?: number } = {}): Promise<Static<T>> {
    const { stdout } = await execFileAsync(this.cli, [...args, "--json"], { cwd, timeout }).catch((e: { killed?: boolean }) => {
      throw e.killed ? new Error(`orca ${args[0]} ${args[1]} did not answer within ${timeout / 1000} s`) : e;
    });
    let answer: unknown;
    try {
      answer = JSON.parse(stdout);
    } catch {}
    if (!Value.Check(schema, answer)) throw new Error(`orca ${args[0]} ${args[1]} answered: ${stdout.trim().slice(0, 300)}`);
    return answer;
  }
}

// With --json the Orca CLI reports a failure on stdout.
function orcaError(e: unknown): string {
  const { stdout = "", stderr = "" } = e as { stdout?: string; stderr?: string };
  try {
    const answer: unknown = JSON.parse(stdout);
    if (Value.Check(failedResult, answer)) return answer.error.message;
  } catch {}
  return stderr.trim() || (e as Error).message;
}
