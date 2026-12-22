import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

import { agentsReport, listing, resultText } from "./agent-text.ts";
import type { AgentRunner } from "./agents.ts";
import { loadAgentTypes } from "./agent-files.ts";
import { type AgentDefinition, GENERAL_PURPOSE, type Settings } from "./config.ts";
import { isForegroundWait } from "./sleep-wait.ts";
import { sessionFile } from "./transcript.ts";

// Claude Code's Agent tool lists every agent type, the user's included, with its description.
const typeLine = ([type, { description }]: [string, AgentDefinition]) => `- ${type === GENERAL_PURPOSE ? `${type} (default)` : type}${description ? `: ${description}` : ""}`;

const agentParams = (types: Map<string, AgentDefinition>) => Type.Object(
  {
    description: Type.String({ description: "A short (3-5 word) description of the task" }),
    prompt: Type.String({ description: "The task for the agent to perform" }),
    subagent_type: Type.Optional(
      Type.String({
        description: `Agent definition to run, one of:\n${[...types].map(typeLine).join("\n")}\nA name without the pstack: prefix, other than general-purpose, is an agent file in pstack-agents in the Pi agent directory, whose tools:, disallowedTools:, and isolation: fields are not applied.`,
      }),
    ),
    model: Type.Optional(
      Type.String({
        description:
          "Optional model for this agent: a family name (opus, fable, sonnet, haiku) or a full provider/id. If omitted, the agent runs on its agent file's model, else on the parent's model.",
      }),
    ),
    effort: Type.Optional(
      Type.String({
        description:
          "Reasoning effort for this agent, one of the levels in models.json (low, medium, high, xhigh, max). If omitted, the agent runs at its agent file's effort, else at the parent's thinking level.",
      }),
    ),
    run_in_background: Type.Optional(Type.Boolean({ description: "Return at once; a completion notice arrives when the agent exits." })),
    isolation: Type.Optional(Type.Unsafe<"worktree">({ type: "string", enum: ["worktree"], description: "Run the agent in its own git worktree." })),
    readonly: Type.Optional(Type.Boolean({ description: "Run the agent without the edit and write tools. A T3 Code agent keeps them and is told in its first message that it is read-only." })),
  },
  { additionalProperties: false },
);
export type AgentParams = Static<ReturnType<typeof agentParams>>;

const sendParams = Type.Object(
  {
    to: Type.String({ description: "agentId or the agent's description" }),
    message: Type.String({ description: "The message to send" }),
  },
  { additionalProperties: false },
);

const stopParams = Type.Object({ id: Type.String({ description: "agentId (or description) of the agent to stop" }) }, { additionalProperties: false });

// Claude Code's background launch result, word for word.
const BACKGROUND_NOTE =
  "The agent is working in the background. You will be notified automatically when it completes. You know nothing about its results until that notification arrives — do not report, assume, or predict them; continue other work or respond to the user in the meantime.\nDo not duplicate this agent's work — avoid working with the same files or topics it is using.";

const SLEEP_BLOCKED =
  "Blocked: a background agent is still running, and its completion notice arrives on its own. Do not sleep or poll for it. Continue other work, or end your turn. The notice starts your next one.";

// model-only exposure keeps every tool declared to the model even under
// codemode.mode "only", which would otherwise reach them only through scripts.
export function registerAgentTools(pi: ExtensionAPI, runner: AgentRunner, settings: Settings): void {
  const lookups = { transcriptOf: sessionFile, activityOf: runner.activityOf.bind(runner) };
  // The user's own view: shown, never sent to the model.
  pi.registerCommand("pstack-agents", {
    description: "Show each pstack agent's status, what a running one is doing, and its transcript",
    async handler(_args, ctx) {
      ctx.ui.notify(agentsReport(runner.list(), lookups), "info");
    },
  });
  // Wording alone did not stop models from polling a background agent with
  // sleep, which spends turns and leads them to cut the agent short.
  pi.on("tool_call", (event) => {
    if (!runner.busy || event.toolName !== "bash") return;
    const { command } = event.input;
    if (typeof command === "string" && isForegroundWait(command)) return { block: true, reason: SLEEP_BLOCKED };
  });
  pi.registerTool({
    name: "agent",
    label: "Agent",
    exposure: "model-only",
    description:
      "Launch a subagent: a separate pi process with its own context. Foreground (default) waits and returns its final text; run_in_background returns an agentId at once and a completion notice arrives when it exits. Use send_message to steer a running agent or continue a finished one, stop_agent to stop one, list_agents to see them.",
    promptSnippet: "Launch a subagent (foreground or background, optional worktree isolation)",
    parameters: agentParams(loadAgentTypes(settings)),
    async execute(_id, params, signal, _onUpdate, ctx) {
      const started = await runner.start(params, ctx);
      if (params.run_in_background) {
        return {
          content: [{ type: "text", text: `${JSON.stringify({ agentId: started.agent.id, status: "running" })}\n\n${BACKGROUND_NOTE}` }],
          details: { agentId: started.agent.id, status: "running" },
        };
      }
      const onAbort = () => void runner.stop(started.agent.id);
      // start can wait on Orca's worktree show, so the abort may already have fired.
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
      const record = await runner.wait(started.agent.id).finally(() => signal?.removeEventListener("abort", onAbort));
      return {
        content: [{ type: "text", text: resultText(record, sessionFile(record.agent)) }],
        details: { agentId: record.agent.id, status: record.status },
        isError: record.status !== "completed",
      };
    },
  });

  pi.registerTool({
    name: "send_message",
    label: "Send message",
    exposure: "model-only",
    description:
      "Send a message to an agent this session started, by agentId or description. A running agent reads it after its current tool calls, or once its current turn ends when its host queues it, and carries on in the same run, so one completion notice follows. A finished agent resumes in the background with its earlier context and sends a completion notice.",
    parameters: sendParams,
    async execute(_id, params) {
      const { record, running } = await runner.send(params.to, params.message);
      const text = running
        ? `Agent ${record.agent.id} is running; it reads the message after its current tool calls, or, when its host queues the message, once its current turn ends.`
        : JSON.stringify({ agentId: record.agent.id, status: "running" });
      return { content: [{ type: "text", text }], details: { agentId: record.agent.id, running } };
    },
  });

  pi.registerTool({
    name: "list_agents",
    label: "List agents",
    exposure: "model-only",
    description:
      "List every agent this session started with its status. running means the process is alive; completed, failed, and stopped are reported only after the process exited. sessionFile is the agent's transcript, once its first message is written: the user can follow it with tail -f, or render a finished one with pi --export. A running agent also lists activity: its current or latest tool call and its latest message. The user sees the same with /pstack-agents.",
    parameters: Type.Object({}, { additionalProperties: false }),
    async execute() {
      const agents = listing(runner.list(), lookups);
      return { content: [{ type: "text", text: JSON.stringify(agents, null, 2) }], details: { agents } };
    },
  });

  pi.registerTool({
    name: "stop_agent",
    label: "Stop agent",
    exposure: "model-only",
    description:
      "Stop a running agent: ends its pi process and the bash command it has running, and returns once the process has exited. A process a finished bash command left in the background is not stopped. Stopping a finished agent reports its final status unchanged.",
    parameters: stopParams,
    async execute(_id, params) {
      const record = await runner.stop(params.id);
      return {
        content: [{ type: "text", text: JSON.stringify({ agentId: record.agent.id, status: record.status, exitCode: record.exitCode }) }],
        details: { agentId: record.agent.id, status: record.status },
      };
    },
  });
}
