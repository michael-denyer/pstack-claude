// PiChild against small scripted children, for stream edge cases the fake pi
// cannot produce.
import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";

import { PiChild } from "../../plugins/pstack/pi/child.ts";
import { terminateGroup } from "../../plugins/pstack/pi/process.ts";
import { alive, sleep } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording } from "./timer-recorder.mjs";

const opts = { cwd: process.cwd(), exitGraceMs: 1000 };
const scripted = (script) => new PiChild(process.execPath, ["-e", script], opts, "p");
const commandLines = 'require("node:readline").createInterface({ input: process.stdin })';

test("a command written to a child that closed its stdin resolves undefined once it exits", async () => {
  const child = scripted("process.stdin.destroy(); setTimeout(() => {}, 400)");
  await sleep(150);
  expect(await child.command({ type: "steer", message: "m" })).toBeUndefined();
  expect((await child.exited).exitCode).toBe(0);
});

test("a response whose success is not a boolean settles its command as failed instead of waiting for exit", async () => {
  const child = scripted(
    `${commandLines}.on("line", (l) => { const c = JSON.parse(l); process.stdout.write(JSON.stringify({ id: c.id, type: "response", command: c.type, success: c.type === "prompt" ? true : "nope", data: { disposition: "started" } }) + "\\n"); });` +
      " setTimeout(() => process.exit(0), 3000)",
  );
  await sleep(200);
  const response = await child.command({ type: "steer", message: "m" });
  expect(response.success).toBe(false);
  child.close();
  await child.exited;
});

// Answers each command; a steer's response is `before` or `after` the settle, in one write.
const steerAndSettle = (order) =>
  `${commandLines}.on("close", () => process.exit(0)).on("line", (l) => { const c = JSON.parse(l); const r = JSON.stringify({ id: c.id, type: "response", command: c.type, success: true }) + "\\n";` +
  ` const s = JSON.stringify({ type: "agent_settled" }) + "\\n"; process.stdout.write(c.type === "steer" ? ${order === "before" ? "r + s" : "s + r"} : r); });`;

test("a steer answered before the run settles was taken, even when the settle follows in the same chunk", async () => {
  const child = scripted(steerAndSettle("before"));
  expect((await child.steer("m")).kind).toBe("taken");
  await child.exited;
});

test("a steer answered after the run settled was not taken", async () => {
  const child = scripted(steerAndSettle("after"));
  expect((await child.steer("m")).kind).toBe("missed");
  await child.exited;
});

test("an assistant message whose errorMessage is not a string still gives its text, unlike one in a transcript", async () => {
  const lines = [
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "kept" }], stopReason: "stop", errorMessage: null } },
    { type: "agent_settled" },
  ].map((e) => `${JSON.stringify(e)}\n`).join("");
  const child = scripted(`process.stdout.write(${JSON.stringify(lines)}); process.stdin.resume(); process.stdin.on("end", () => process.exit(0))`);
  expect(await child.exited).toMatchObject({ settled: true, finalText: "kept", errorMessage: "" });
});

test("a multibyte character split across two stdout chunks reaches the final text intact", async () => {
  const lines = [
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "café ok" }], stopReason: "stop" } },
    { type: "agent_settled" },
  ].map((e) => `${JSON.stringify(e)}\n`).join("");
  const cut = Buffer.byteLength(lines.slice(0, lines.indexOf("é"))) + 1;
  const child = scripted(
    `const b = Buffer.from(${JSON.stringify(lines)}); process.stdout.write(b.subarray(0, ${cut}));` +
      `setTimeout(() => process.stdout.write(b.subarray(${cut})), 100); process.stdin.resume(); process.stdin.on("end", () => process.exit(0))`,
  );
  const exit = await child.exited;
  expect(exit.finalText).toBe("café ok");
  expect(exit.settled).toBe(true);
});

const groups = [];
afterEach(() => {
  stopRecording();
  for (const pid of groups.splice(0)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
});

// A process group led by a sh that ignores SIGTERM and then execs a sleep, which
// keeps ignoring it. Resolves once the trap is set.
async function ignoringSigterm() {
  const group = spawn("sh", ["-c", "trap '' TERM; echo ready; exec sleep 30"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  groups.push(group.pid);
  await new Promise((resolve) => group.stdout.once("data", resolve));
  return group;
}

test("a group still ours when its run's exit settles gets SIGKILL after the grace", async () => {
  const group = await ignoringSigterm();
  const exit = new Promise((resolve) => group.on("exit", (_code, signal) => resolve(signal)));
  await terminateGroup(group.pid, () => alive(group.pid), 300, Promise.resolve());
  expect(await Promise.race([exit, sleep(2000).then(() => "still running")])).toBe("SIGKILL");
});

test("a leader still alive when its run's exit settles ends the grace timer once it is gone", async () => {
  const group = await ignoringSigterm();
  recordTimers();
  const ended = terminateGroup(group.pid, () => alive(group.pid), 5000, Promise.resolve());
  await sleep(100);
  process.kill(-group.pid, "SIGKILL");
  expect(await Promise.race([ended.then(() => "ended"), sleep(2000).then(() => "waiting")])).toBe("ended");
  expectNoneLeft();
});
