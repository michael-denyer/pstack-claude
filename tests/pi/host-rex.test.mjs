// Agents in Rex tabs, driven through the agent tools against a fake Rex CLI.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { SETTLE_POLL_MS } from "../../plugins/pstack/pi/orca-child.ts";
import { flag, readEntries, resultText, useWorld, withEnv } from "./harness.mjs";

const setup = useWorld();

describe("pi agent host: rex", () => {
  const fakeRex = fileURLToPath(new URL("./fake-rex.mjs", import.meta.url));
  const interactivePi = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
  const sheet = "pi agent host: rex\n";
  const tabPi = { pi: { command: interactivePi, args: [] } };
  const rexBin = (w) => {
    const bin = join(w.agentDir, "rex-bin");
    if (!existsSync(bin)) {
      mkdirSync(bin);
      writeFileSync(join(bin, "rex"), `#!/bin/sh\nexec ${JSON.stringify(fakeRex)} "$@"\n`, { mode: 0o755 });
    }
    return bin;
  };
  const inRex = (w) => ({ REX_BLOCK: "block:parent", REX_BIN_DIR: rexBin(w), FAKE_ORCA_DIR: w.agentDir, HC_TERMINAL_ID: undefined, ORCA_TERMINAL_HANDLE: undefined, ORCA_STRUCTURED_SESSION: undefined });
  const rexCalls = (w) => (existsSync(join(w.agentDir, "calls.jsonl")) ? readEntries(join(w.agentDir, "calls.jsonl")) : []);
  const modes = (w) => w.invocations().map((inv) => flag(inv, "--mode"));

  test("an agent runs as an interactive pi in a Rex tab named after it, and its record names the host and the pid", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    const result = await withEnv(inRex(w), () => pi.call("agent", { description: "watch me", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply to hello");
    const [child] = readEntries(join(w.agentDir, "pi.jsonl"));
    expect(child.argv).toContain("--no-approve");
    expect(child.argv).not.toContain("--mode");
    expect(child.rexBlock).toBe("block:child");
    const id = pi.entries[0].data.agent.id;
    expect(rexCalls(w)).toContainEqual(["window", "rename", "-s", "block:parent", "window:child", "--", `watch me (${id})`]);
    expect(pi.entries.map((e) => [e.data.status, e.data.host, e.data.pid])).toContainEqual(["running", "rex", child.pid]);
    expect(pi.entries.at(-1).data.status).toBe("completed");
  });

  test("Rex keeps the tab open while an extension holds settlement", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ holdBeforeSettle: true, pollMs: SETTLE_POLL_MS }));
    const result = await withEnv(inRex(w), () => pi.call("agent", { description: "held", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply after the hold");
  }, 10_000);

  test("outside a Rex terminal, the rex line leaves the child on rpc", async () => {
    const { w, pi, ctx } = setup({ sheet });
    await withEnv({ ...inRex(w), REX_BLOCK: undefined }, () => pi.call("agent", { description: "r", prompt: "x" }, ctx));
    expect(modes(w)).toEqual(["rpc"]);
    expect(rexCalls(w)).toEqual([]);
  });

  test("with both lines in an hc terminal inside Rex, hc wins", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\npi agent host: rex\n" });
    const bin = join(w.cwd, "..", "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await withEnv({ ...inRex(w), PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: "t-test" }, () => pi.call("agent", { description: "both", prompt: "x" }, ctx));
    expect(pi.entries[0].data).toMatchObject({ status: "running", host: "hc" });
    expect(rexCalls(w)).toEqual([]);
  });
});
