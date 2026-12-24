import { join } from "node:path";
import { type Static, type TSchema, Type } from "typebox";

import type { SteerOutcome } from "./agent-child.ts";
import { askCli, callCli, NoAnswerError } from "./host-cli.ts";
import { maybeTyped, type TabOpening, type TabTerminal } from "./tab-child.ts";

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

export class RexTerminal implements TabTerminal {
  readonly name = "Rex";
  readonly envPrefix = "REX_";
  readonly errorText = rexError;

  constructor(
    private readonly session: RexSession,
    private readonly callMs: number,
  ) {}

  async open({ title, cwd, writeScript, onTab, onPid }: TabOpening): Promise<void> {
    const script = writeScript(cwd);
    const parent = this.session.block;
    const created = await this.rex(createResult, ["window", "new", "-s", parent, "--focus=false", "--shell=none", "--cwd", cwd, "--json", "--", "sh", script]);
    const block = created.block_ids[0];
    onTab(block);
    const { child } = await this.rex(processResult, ["block", "call", "-b", block, "process"]);
    onPid(child.pid);
    // The label and the tab order are for the person watching; a run never fails on them.
    await this.exec(["window", "rename", "-s", parent, created.window_id, "--", title]).catch(() => undefined);
    const after = await this.rex(windowsResult, ["window", "ls", "-s", parent, "--json"]).then((ls) => placeAfter(ls.windows, parent, created.window_id), () => undefined);
    if (after) await this.exec(["window", "move", "-s", parent, created.window_id, "--after", after]).catch(() => undefined);
  }

  async send(block: string, message: string): Promise<SteerOutcome> {
    const refusal = await this.dialog(block);
    if (refusal) return { kind: "refused", error: refusal };
    const paste = { block_id: block, event: { type: "paste", payload: { text: message } } };
    let pasted = false;
    try {
      await this.exec(["api", "call", "-s", block, "block.event", JSON.stringify(paste)]);
      pasted = true;
      await this.exec(["send-key", "-b", block, "enter"]);
      return { kind: "taken" };
    } catch (e) {
      // Text pasted without its Enter stays in pi's editor, and the Enter of a later message submits it.
      if (pasted || e instanceof NoAnswerError) return maybeTyped(this, e);
      throw e;
    }
  }

  async screen(block: string): Promise<string> {
    const stdout = await this.exec(["capture", "-b", block, "--trim"]);
    return stdout.trimEnd().split("\n").slice(-SCREEN_LINES).join("\n");
  }

  // Rex closes a block whose program exits cleanly, and keeps one a signal ended.
  close(block: string): Promise<unknown> {
    return this.exec(["block", "close", block]);
  }

  // Pi reports OSC 7501 status to its terminal; typing while it shows a dialog would answer the dialog.
  private async dialog(block: string): Promise<string | undefined> {
    const { records } = await this.rex(statusResult, ["block", "call", "-b", block, "program_status"]);
    const blocked = records.find((r) => r.effective_app === "pi" && r.state === "blocked");
    return blocked && `the agent is waiting on a ${blocked.kind ? `${blocked.kind} ` : ""}dialog in its Rex tab; answer it there`;
  }

  private exec(args: string[]): Promise<string> {
    return callCli("rex", this.session.cli, args, { timeout: this.callMs });
  }

  private rex<T extends TSchema>(schema: T, args: string[]): Promise<Static<T>> {
    return askCli(schema, "rex", this.session.cli, args, { timeout: this.callMs });
  }
}

function rexError(e: unknown): string {
  return ((e as { stderr?: string }).stderr?.trim() || (e as Error).message).replace(/^Error:\s*/, "");
}
