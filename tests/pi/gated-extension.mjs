// A Pi extension for the runtime tests. It registers a scripted model, so no
// credentials or model calls are needed, and holds Pi inside the hook named by
// the /hold command until /release, so a test can type into that moment. It
// reports "held: <hook>" as a notification when Pi gets there.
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

  let held;
  let release = () => {};
  const gate = async (hook, ctx) => {
    if (held !== hook) return;
    held = undefined;
    const released = new Promise((resolve) => (release = resolve));
    ctx.ui.notify(`held: ${hook}`);
    await released;
  };
  pi.registerCommand("hold", { handler: async (hook) => void (held = hook) });
  pi.registerCommand("release", { handler: async () => release() });
  pi.on("before_agent_start", (_event, ctx) => gate("before_agent_start", ctx));
  pi.on("session_before_compact", async ({ preparation }, ctx) => {
    await gate("session_before_compact", ctx);
    const { firstKeptEntryId, tokensBefore } = preparation;
    return { compaction: { summary: "compacted", firstKeptEntryId, tokensBefore } };
  });
}
