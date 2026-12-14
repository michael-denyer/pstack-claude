import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerAgentTools } from "./agent-tools.ts";
import { AgentRunner } from "./agents.ts";
import { registerAsk } from "./ask.ts";
import { DEPTH_FLAG, defaultSettings, readSheet, type Settings } from "./config.ts";
import { registerOneShot } from "./one-shot.ts";
import { registerPathSkills } from "./path-skills.ts";
import { registerPromptSections } from "./prompt.ts";
import { registerSchedule, Scheduler } from "./schedule.ts";
import { TAB_RUN_FLAG, TAB_SETTLED_ENTRY } from "./tab-child.ts";

export function install(pi: ExtensionAPI, settings: Settings): void {
  const runner = new AgentRunner(pi, settings);
  const scheduler = new Scheduler();
  const oneShot = registerOneShot(pi, settings, runner);
  // Pi registers tools here, before any session directory is known, so these switches come from the directory Pi started in.
  const sheet = readSheet(settings.agentDir, process.cwd());
  if (!sheet?.agentToolsOff) registerAgentTools(pi, runner, settings);
  if (!sheet?.askToolOff) registerAsk(pi, oneShot);
  registerSchedule(pi, scheduler, oneShot);
  registerPromptSections(pi, settings);
  registerPathSkills(pi, settings);
  // Children run detached, in their own process group, so a parent that exits
  // without session_shutdown would leave them running: this exit hook signals
  // them, and each child pi then ends the bash command it has running.
  const onExit = () => runner.signalAll();
  process.on("exit", onExit);
  // Every entry, not the active branch: an agent started on a branch the user
  // later left is still a process, and its record is the only handle on it.
  // omo, a Pi fork, returns the entries as a Promise; Pi returns them directly.
  pi.on("session_start", async (_event, ctx) => {
    runner.attachSession(ctx);
    runner.restore(await ctx.sessionManager.getEntries());
  });
  pi.on("session_shutdown", async () => {
    process.off("exit", onExit);
    oneShot.dispose();
    scheduler.stopAll();
    await runner.stopAll();
  });
}

export default function pstack(pi: ExtensionAPI): void {
  pi.registerFlag(DEPTH_FLAG, { type: "string", description: "Layers below the main session; pstack sets it on the agents it starts." });
  pi.registerFlag(TAB_RUN_FLAG, { type: "string", description: "Identifies one pstack launch in a Rex or Orca tab." });
  pi.on("agent_settled", ({ aborted }, ctx) => {
    const runId = pi.getFlag(TAB_RUN_FLAG);
    if (typeof runId !== "string" || !runId) return;
    try {
      pi.appendEntry(TAB_SETTLED_ENTRY, { runId, aborted });
    } catch (error) {
      // Pi catches extension errors. Exit so the parent sees a failed run
      // instead of waiting for an entry that never reached the transcript.
      ctx.shutdown();
      throw error;
    }
  });
  install(pi, defaultSettings(() => Number(pi.getFlag(DEPTH_FLAG)) || 0));
}
