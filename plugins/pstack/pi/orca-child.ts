import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

import type { HostCheckout, SteerOutcome } from "./agent-child.ts";
import { askCli } from "./host-cli.ts";
import { shellQuote, type TabOpening, type TabTerminal } from "./tab-child.ts";

const execFileAsync = promisify(execFile);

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

export async function opensTabs(session: OrcaSession, callMs: number): Promise<boolean> {
  if ("id" in session.worktree) return true;
  return execFileAsync(session.cli, ["worktree", "show", `--worktree=${selector(session.worktree)}`, "--json"], { timeout: callMs }).then(
    () => true,
    () => false,
  );
}

// A workspace to make for a worktree agent, whose tab then opens in it.
export interface OrcaWorkspace {
  name: string;
  timeoutMs: number;
  onWorktree: (checkout: HostCheckout) => void;
}

export class OrcaTerminal implements TabTerminal {
  readonly name = "Orca";
  readonly envPrefix = "ORCA_";
  readonly sendsInTurn = false;
  readonly errorText = orcaError;

  constructor(
    private readonly session: OrcaSession,
    private readonly callMs: number,
    private readonly create?: OrcaWorkspace,
  ) {}

  async open(opening: TabOpening): Promise<void> {
    const { worktree, cwd } = this.create ? await this.createWorkspace(this.create, opening) : { worktree: this.session.worktree, cwd: opening.cwd };
    const script = opening.writeScript(cwd);
    const created = await this.orca(createResult, [
      "terminal",
      "create",
      `--worktree=${selector(worktree)}`,
      `--title=${opening.title}`,
      `--command=exec sh ${shellQuote(script)}`,
    ]);
    const { handle, processId } = created.result.terminal;
    opening.onTab(handle);
    opening.onPid(processId);
  }

  async send(tab: string, message: string): Promise<SteerOutcome> {
    const sent = await this.orca(sendResult, ["terminal", "send", `--terminal=${tab}`, `--text=${message}`, "--enter"]);
    return { kind: sent.result.send.accepted ? "taken" : "missed" };
  }

  async screen(tab: string): Promise<string> {
    const { result } = await this.orca(readResult, ["terminal", "read", `--terminal=${tab}`, "--screen"]);
    return result.terminal.tail.join("\n");
  }

  close(tab: string): Promise<unknown> {
    return this.orca(Type.Unknown(), ["terminal", "close", `--terminal=${tab}`]);
  }

  // No --repo: Orca takes the repo from the workspace the CLI's directory is in.
  private async createWorkspace({ name, timeoutMs, onWorktree }: OrcaWorkspace, { cwd, isEnding }: TabOpening): Promise<{ worktree: OrcaSession["worktree"]; cwd: string }> {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd, timeout: this.callMs }).catch((e: { stderr?: string; message: string }) => {
      throw new Error(`git rev-parse HEAD, for the commit of the Orca workspace, failed: ${e.stderr?.trim() || e.message}`);
    });
    if (isEnding()) throw new Error("stopped before its tab opened");
    const head = stdout.trim();
    const args = ["worktree", "create", `--name=${name}`, `--parent-worktree=${selector(this.session.worktree)}`, `--base-branch=${head}`];
    // A create whose reply was lost may still have made the workspace.
    const made = await this.orca(worktreeResult, ["worktree", "show", `--worktree=name:${name}`], { cwd }).catch(() => undefined);
    if (!made && isEnding()) throw new Error("stopped before its tab opened");
    const { id, path, branch } = (made ?? (await this.orca(worktreeResult, args, { cwd, timeout: timeoutMs }))).result.worktree;
    onWorktree({ id, path, branch: branch.replace(/^refs\/heads\//, "") });
    if (isEnding()) throw new Error("stopped before its tab opened");
    return { worktree: { id }, cwd: path };
  }

  private orca<T extends TSchema>(schema: T, args: string[], options: { cwd?: string; timeout?: number } = {}): Promise<Static<T>> {
    return askCli(schema, "orca", this.session.cli, [...args, "--json"], { timeout: this.callMs, ...options });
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
