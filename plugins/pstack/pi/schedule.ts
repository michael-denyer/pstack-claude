import { setTimeout as sleep } from "node:timers/promises";

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { OneShot } from "./one-shot.ts";
import { expandSlash } from "./slash.ts";

const MIN_DELAY_S = 60;
const MAX_DELAY_S = 3600;
// setInterval treats a delay above 2^31-1 ms as 1 ms.
const MAX_LOOP_S = 24 * 86400;
const IDLE_RETRY_MS = 1000;
const PREPARING_POLL_MS = 50;
// Text the agent chose (a schedule_wakeup prompt, and what a loop it re-arms sends) goes in as a custom
// message, not a user message. The permission classifier reads user-role messages as what the user asked
// for, so a user message here would let the agent write its own permission.
const AGENT_PROMPT_TYPE = "pstack-wakeup";
const LOOP_COMMAND = /^\/loop(?:\s+([\s\S]*))?$/;
type Send = (prompt: string) => void;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const wakeupParams = Type.Object({
  delaySeconds: Type.Optional(Type.Number({ description: `Seconds until the wakeup (${MIN_DELAY_S}-${MAX_DELAY_S})` })),
  prompt: Type.Optional(Type.String({ description: "The prompt to run when the wakeup fires" })),
  reason: Type.Optional(Type.String({ description: "Why this delay, in one short sentence" })),
  noop: Type.Optional(Type.Boolean({ description: "Mark this wakeup as a routine check; it is scheduled all the same" })),
  stop: Type.Optional(Type.Boolean({ description: "Cancel the pending wakeup; no other field is needed" })),
});

// What /loop finds a busy session doing.
interface Busy {
  // False for a compaction or tree navigation with no run behind it.
  responding: boolean;
  ctx: ExtensionCommandContext;
}

// Whether a run is on, or Pi is preparing the prompt that starts one. Pi awaits
// input hooks and a sign-in check before isIdle() turns false, and has no event
// or state for that. It does refuse to navigate the session tree in both cases,
// before it looks the target up. An entry that does not exist gets that answer
// and moves nothing. Any other answer counts as not responding.
async function isResponding(ctx: ExtensionCommandContext): Promise<boolean> {
  try {
    await ctx.navigateTree("pstack-no-such-entry");
    return false;
  } catch (e) {
    return errorText(e).startsWith("Wait for the current response");
  }
}

async function busyWith(ctx: ExtensionCommandContext): Promise<Busy | undefined> {
  const responding = await isResponding(ctx);
  return responding || !ctx.isIdle() ? { responding, ctx } : undefined;
}

// Rejects when Pi replaces the session, whose context then throws. A prompt can
// end without a run: an input hook keeps it, or the sign-in fails.
async function untilOver({ responding, ctx }: Busy): Promise<void> {
  await ctx.waitForIdle();
  while (responding && (await isResponding(ctx))) {
    await sleep(PREPARING_POLL_MS, undefined, { ref: false });
    await ctx.waitForIdle();
  }
}

// One pending wakeup, one fixed-interval loop, and one live self-paced loop per
// session. A due wakeup or loop tick runs the delivery its caller chose, at
// once when the agent is idle.
export class Scheduler {
  private wakeup?: NodeJS.Timeout;
  private loop?: NodeJS.Timeout;
  // A self-paced loop has no timer of its own while its iteration runs, so
  // this is what /loop stop finds then.
  private selfPaced = false;
  // Set by a /loop command that ends or replaces the loop while the session is
  // busy, until it is idle. A schedule_wakeup call names no loop, so nothing
  // tells the old loop's re-arm from any other wakeup. The run in flight is
  // refused them all, or the loop the user just ended would come back. So is
  // the run of a prompt that Pi was still preparing.
  sealed?: Busy;
  // Pi has emitted agent_start, so agent_settled will follow.
  running = false;

  scheduleWakeup(seconds: number, deliver: () => void, ctx: ExtensionContext): void {
    this.cancelWakeup();
    const due = () => {
      // Pi rejects prompts during manual compaction. Keep the wakeup pending
      // until idle, including while a run or compaction is still finishing.
      if (!ctx.isIdle() || this.sealed?.responding) {
        this.wakeup = setTimeout(due, IDLE_RETRY_MS).unref();
        return;
      }
      this.wakeup = undefined;
      // After tree navigation Pi is idle before it resolves waitForIdle(), and
      // the run this delivery starts was not cut off.
      this.sealed = undefined;
      deliver();
    };
    this.wakeup = setTimeout(due, seconds * 1000);
    this.wakeup.unref();
  }

  cancelWakeup(): boolean {
    const had = this.wakeup !== undefined;
    clearTimeout(this.wakeup);
    this.wakeup = undefined;
    return had;
  }

  startLoop(seconds: number, tick: () => void, ctx: ExtensionContext): void {
    // A tick that lands mid-run is dropped, so a slow iteration cannot pile up a backlog.
    this.loop = setInterval(() => ctx.isIdle() && tick(), seconds * 1000);
    this.loop.unref();
  }

  private stopLoop(): boolean {
    const had = this.loop !== undefined;
    clearInterval(this.loop);
    this.loop = undefined;
    return had;
  }

  startSelfPaced(): void {
    this.selfPaced = true;
  }

  // Ends the loop and the pending wakeup. On a busy session the wakeup slot is
  // sealed until it is idle. An idle session has no run to refuse, so there it
  // also lifts an earlier seal whose wait for idle has not ended.
  stopAll(busy?: Busy): boolean {
    const wakeup = this.cancelWakeup();
    const selfPaced = this.selfPaced;
    this.selfPaced = false;
    if (busy) this.seal(busy);
    else this.sealed = undefined;
    return this.stopLoop() || wakeup || selfPaced;
  }

  private seal(busy: Busy): void {
    this.sealed = busy;
    // Before agent_start the session is busy with a prompt, a run Pi is still
    // starting or a manual compaction. No agent_settled follows a compaction, a
    // prompt an input hook keeps, or a start that fails. Once agent_start has
    // come, only agent_settled counts: a host that binds no command actions
    // gets a waitForIdle that resolves at once.
    const unseal = () => {
      // A later /loop may have sealed the slot again.
      if (this.sealed === busy) this.sealed = undefined;
    };
    if (!this.running) void untilOver(busy).then(unseal, unseal);
  }

  // Pi can still be preparing another prompt when a run settles. It cannot say
  // whether that prompt came before the /loop command, so its run is refused too.
  async settled(): Promise<void> {
    this.running = false;
    const busy = this.sealed;
    if (busy?.responding && (await isResponding(busy.ctx))) this.seal(busy);
    else this.sealed = undefined;
  }
}

function clampDelay(seconds: number): number {
  return Math.min(MAX_DELAY_S, Math.max(MIN_DELAY_S, Math.round(seconds)));
}

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

type LoopCommand =
  | { kind: "stop" }
  | { kind: "usage"; reason?: string }
  | { kind: "fixed"; seconds: number; prompt: string }
  | { kind: "dynamic"; prompt: string };

function parseLoop(args: string): LoopCommand {
  const text = args.trim();
  if (!text) return { kind: "usage" };
  if (text === "stop") return { kind: "stop" };
  const m = /^(\d+)([smhd])(?:\s+([\s\S]+))?$/.exec(text);
  if (m) {
    const seconds = Number(m[1]) * UNIT_SECONDS[m[2]];
    if (!m[3]) return { kind: "usage" };
    if (seconds > MAX_LOOP_S) return { kind: "usage", reason: "Intervals over 24 days are not supported." };
    return { kind: "fixed", seconds, prompt: m[3].trim() };
  }
  return { kind: "dynamic", prompt: text };
}

function dynamicPrompt(prompt: string): string {
  return (
    `${prompt}\n\n` +
    `[/loop, self-paced] When this iteration is done, call schedule_wakeup with prompt "/loop ${prompt}" ` +
    `and a delay that fits what you are waiting for (${MIN_DELAY_S} to ${MAX_DELAY_S} seconds) to run it again. ` +
    `Skip the call to end the loop.`
  );
}

// model-only exposure keeps the tool declared under codemode.mode "only".
export function registerSchedule(pi: ExtensionAPI, scheduler: Scheduler, oneShot: OneShot): void {
  // The prompt's author picks the role: the user's /loop sends user messages, and text the agent chose
  // goes in as a custom message, which the permission classifier does not read as the user's ask. Pi
  // expands slash text only in a user message, so the agent's is expanded before it is sent.
  const sendAsUser: Send = (prompt) => pi.sendUserMessage(prompt, { deliverAs: "followUp", expandPromptTemplates: true });
  const sendAsAgent =
    (ctx: ExtensionContext): Send =>
    (prompt) => {
      let content = prompt;
      try {
        content = expandSlash(pi.getCommands(), prompt);
      } catch (e) {
        ctx.ui.notify(`A wakeup's command could not be expanded and was sent as written: ${errorText(e)}`, "error");
      }
      pi.sendMessage({ customType: AGENT_PROMPT_TYPE, content, display: true }, { triggerTurn: true, deliverAs: "followUp" });
    };

  pi.registerTool({
    name: "schedule_wakeup",
    label: "Schedule wakeup",
    exposure: "model-only",
    description: `Schedule this session to be re-invoked with a prompt after delaySeconds (clamped to ${MIN_DELAY_S}-${MAX_DELAY_S}), once the session is idle. One wakeup is pending at a time: a new call replaces it, and stop: true cancels it. Used by /loop's self-paced mode.`,
    parameters: wakeupParams,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (params.stop) {
        // What is pending in a sealed slot is a loop start the user asked for, not this run's.
        const had = !scheduler.sealed && scheduler.cancelWakeup();
        const text = had ? "Pending wakeup cancelled." : "No wakeup was pending.";
        return { content: [{ type: "text", text }], details: { cancelled: had } };
      }
      if (params.delaySeconds === undefined || !params.prompt) {
        throw new Error("schedule_wakeup needs delaySeconds and prompt unless stop is true.");
      }
      if (scheduler.sealed) {
        ctx.ui.notify("A wakeup this run asked for was not scheduled: a /loop command ended or replaced the loop.", "warning");
        return {
          content: [{ type: "text", text: "Not scheduled: the user ended or replaced the loop with a /loop command. Do not schedule another wakeup in this run." }],
          details: { refused: true },
        };
      }
      if (oneShot.exits(ctx)) {
        throw new Error(`schedule_wakeup cannot fire in a ${ctx.mode} run: pi exits when this run ends. Finish the work in this run instead.`);
      }
      const seconds = clampDelay(params.delaySeconds);
      // A custom message runs no command, so the agent's "/loop ..." re-arm runs the loop here.
      const prompt = params.prompt;
      const send = sendAsAgent(ctx);
      const loop = LOOP_COMMAND.exec(prompt);
      const deliver = loop
        ? () => void runLoop(loop[1] ?? "", ctx, send).catch((e) => ctx.ui.notify(`/loop from a wakeup failed: ${errorText(e)}`, "error"))
        : () => send(prompt);
      scheduler.scheduleWakeup(seconds, deliver, ctx);
      const fireAt = new Date(Date.now() + seconds * 1000).toISOString();
      const clamped = seconds !== params.delaySeconds ? ` (clamped from ${params.delaySeconds})` : "";
      return {
        content: [{ type: "text", text: `Wakeup scheduled in ${seconds}s${clamped}, at ${fireAt}. It replaces any earlier pending wakeup.` }],
        details: { delaySeconds: seconds, fireAt, noop: params.noop === true },
      };
    },
  });

  pi.on("agent_start", () => {
    scheduler.running = true;
  });
  pi.on("agent_settled", () => scheduler.settled());

  // A due wakeup gives no `busy`, since it is delivered only to an idle session.
  async function runLoop(args: string, ctx: ExtensionContext, send: Send, busy?: Busy): Promise<void> {
    const cmd = parseLoop(args);
    // sendUserMessage only starts the run, and a one-shot run disposes the
    // session as soon as the command returns, so there the command waits it out.
    const fire = async (prompt: string) => {
      // The slot is sealed until the session is idle, so the loop's first
      // prompt takes the slot and runs then. Its own re-arm comes from a later
      // run and is not refused.
      if (busy) {
        scheduler.scheduleWakeup(0, () => send(prompt), ctx);
        ctx.ui.notify("The loop starts once the session is idle.", "info");
        return;
      }
      if (!oneShot.exits(ctx)) {
        send(prompt);
        return;
      }
      await oneShot.assertStartsRun(prompt, ctx);
      const settled = oneShot.untilSettled();
      send(prompt);
      await settled;
    };
    switch (cmd.kind) {
      case "usage":
        ctx.ui.notify(`${cmd.reason ? `${cmd.reason} ` : ""}Usage: /loop [interval like 5m or 1h] <prompt>, or /loop stop`, "info");
        return;
      case "stop":
        ctx.ui.notify(scheduler.stopAll(busy) ? "Loop stopped." : "No loop was running.", "info");
        return;
      case "fixed": {
        const seconds = Math.max(MIN_DELAY_S, cmd.seconds);
        scheduler.stopAll(busy);
        scheduler.startLoop(seconds, () => send(cmd.prompt), ctx);
        ctx.ui.notify(`Looping every ${seconds}s. /loop stop ends it.`, "info");
        await fire(cmd.prompt);
        return;
      }
      case "dynamic":
        scheduler.stopAll(busy);
        scheduler.startSelfPaced();
        await fire(dynamicPrompt(cmd.prompt));
    }
  }

  pi.registerCommand("loop", {
    description: "Run a prompt on an interval (/loop 5m <prompt>), self-paced (/loop <prompt>), or stop (/loop stop)",
    handler: async (args, ctx) => runLoop(args, ctx, sendAsUser, await busyWith(ctx)),
  });
}
