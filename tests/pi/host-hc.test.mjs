// Messages to agents in herdr-core terminals, sent through the agent tools against a fake hc.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { entriesIn, useWorld, waitFor, withEnv } from "./harness.mjs";

const setup = useWorld();

describe("pi agent host: hc", () => {
  const interactivePi = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));

  // Runs `fn` with a background agent whose terminal is working, on the fake hc's `script`.
  async function withAgent(script, fn) {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n", settings: { pi: { command: interactivePi, args: [] }, hostCallMs: 500 } });
    const bin = join(w.agentDir, "bin");
    mkdirSync(bin);
    symlinkSync(fileURLToPath(new URL("./fake-hc.mjs", import.meta.url)), join(bin, "hc"));
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ startDelay: 600_000, ...script }));
    const env = { HC_TERMINAL_ID: "t-parent", PATH: `${bin}:${process.env.PATH}`, FAKE_HOST_DIR: w.agentDir };
    await withEnv(env, async () => {
      const { details } = await pi.call("agent", { description: "worker", prompt: "start", run_in_background: true }, ctx);
      await waitFor(() => existsSync(join(w.agentDir, "hc-working")));
      const send = (message) => pi.call("send_message", { to: details.agentId, message }, ctx);
      const sends = () => entriesIn(w.agentDir, "calls.jsonl").filter((argv) => argv[0] === "send").map((argv) => argv.at(-1));
      await fn({ pi, ctx, id: details.agentId, send, sends });
    });
  }

  // hc holds the first for longer than hostCallMs, as it does while a person has an unsent draft in the terminal.
  test("two messages sent in one reply reach the agent in the order they were sent", async () => {
    await withAgent({ steers: 2, messages: { first: { delay: { steer: 1000 } } } }, async ({ pi, send }) => {
      const sent = await Promise.all([send("first"), send("second")]);
      expect(sent.map(({ details }) => details.running)).toEqual([true, true]);
      await waitFor(() => pi.entries.at(-1).data.status === "completed");
      expect(pi.entries.at(-1).data.finalText).toBe("steered: first | second");
    });
  }, 15_000);

  test("a message hc still holds when the run ends resumes the agent, and so does the one behind it", async () => {
    await withAgent({ replyDelay: 1000, messages: { first: { delay: { steer: 60_000 } }, second: { fail: { steer: "turn over" } } } }, async ({ pi, send }) => {
      const sent = await Promise.all([send("first"), send("second")]);
      expect(sent.map(({ details }) => details.running)).toEqual([false, false]);
      await waitFor(() => pi.entries.at(-1).data.finalText === "reply to second");
      const replies = pi.entries.map(({ data }) => data).filter(({ status }) => status === "completed").map(({ finalText }) => finalText);
      expect(replies).toEqual(["reply to start", "reply to first", "reply to second"]);
    });
  }, 15_000);

  test("messages on their way or waiting when the agent is stopped are reported as not delivered", async () => {
    await withAgent({ hang: true, delay: { steer: 1000 } }, async ({ pi, ctx, id, send, sends }) => {
      const sent = ["first", "second"].map((message) => send(message).then(() => "delivered", (e) => e.message));
      await waitFor(() => sends().includes("first"));
      await pi.call("stop_agent", { id }, ctx);
      const notDelivered = `Agent ${id} was stopped before it read the message; it was not delivered.`;
      expect(await Promise.all(sent)).toEqual([notDelivered, notDelivered]);
      expect(sends()).toEqual(["start", "first"]);
    });
  }, 15_000);

  test("an agent whose hc cannot be started ends as failed", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n" });
    const bin = join(w.agentDir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "a-file"), "");
    // Bun throws from the call itself for this, as node does when PATH has no hc and its last entry is a file.
    writeFileSync(join(bin, "hc"), `#!${join(bin, "a-file", "sh")}\n`, { mode: 0o755 });
    const result = await withEnv({ HC_TERMINAL_ID: "t-parent", PATH: `${bin}:${process.env.PATH}` }, () => pi.call("agent", { description: "no hc", prompt: "x" }, ctx));
    expect(result.details.status).toBe("failed");
    expect(pi.entries.at(-1).data).toMatchObject({ status: "failed", finalText: "cannot start hc: not a directory (ENOTDIR)" });
  });
});
