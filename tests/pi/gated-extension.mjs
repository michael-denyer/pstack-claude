// A Pi extension for the runtime tests. It registers a scripted model, so no
// credentials or model calls are needed, and holds Pi inside a hook from
// "/hold <hook>" until "/release <hook>", so a test can type into that moment. It
// reports "held: <hook>" as a notification when Pi gets there. "/release input
// drop" makes the input hook keep the prompt it held, so no run follows.
//
// The model calls schedule_wakeup whenever a user or custom message asks for a
// turn, then answers "done" to the tool's result.
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

const rearm = fauxToolCall("schedule_wakeup", { delaySeconds: 60, prompt: "/loop old" });

export default function gated(pi) {
  const faux = fauxProvider();
  const answer = ({ messages }) =>
    messages.at(-1).role === "toolResult" ? fauxAssistantMessage("done") : fauxAssistantMessage([rearm], { stopReason: "toolUse" });
  faux.setResponses(Array.from({ length: 20 }, () => answer));
  pi.registerProvider(faux.provider);

  const held = new Set();
  const release = new Map();
  const gate = async (hook, ctx) => {
    if (!held.delete(hook)) return;
    const released = new Promise((resolve) => release.set(hook, resolve));
    ctx.ui.notify(`held: ${hook}`);
    return released;
  };
  pi.registerCommand("hold", { handler: async (hook) => void held.add(hook) });
  pi.registerCommand("release", {
    handler: async (args) => {
      const [hook, how] = args.split(" ");
      release.get(hook)(how);
    },
  });
  pi.on("input", async (_event, ctx) => ((await gate("input", ctx)) === "drop" ? { action: "handled" } : undefined));
  pi.on("before_agent_start", async (_event, ctx) => void (await gate("before_agent_start", ctx)));
  pi.on("session_before_compact", async ({ preparation }, ctx) => {
    await gate("session_before_compact", ctx);
    const { firstKeptEntryId, tokensBefore } = preparation;
    return { compaction: { summary: "compacted", firstKeptEntryId, tokensBefore } };
  });
}
