#!/usr/bin/env node
// Stands in for herdr-core's CLI. `run` starts its command as hc does: in a session of its own, with the terminal's environment and not the caller's.
// A `send` writes to the transcript what an interactive pi would, so the command only has to stay up: fake-interactive-pi with a long startDelay.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const dir = process.env.FAKE_HOST_DIR;
const argv = process.argv.slice(2);
const script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
// `messages` says what else holds for one message, by its text.
Object.assign(script, script.messages?.[argv.at(-1)]);
const [pidFile, workingFile, inbox, piLog] = ["hc-pid", "hc-working", "inbox.jsonl", "pi.jsonl"].map((name) => join(dir, name));
const typed = () => (existsSync(inbox) ? readFileSync(inbox, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const answer = (result) => {
  console.log(JSON.stringify(result));
  process.exit(0);
};

appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(argv)}\n`);
const command = argv.includes("--if") ? "steer" : argv[0];
if (script.fail?.[command]) {
  console.error(script.fail[command]);
  process.exit(1);
}
const pid = () => Number(readFileSync(pidFile, "utf8"));
const alive = () => {
  try {
    return process.kill(pid(), 0);
  } catch {
    return false;
  }
};
const turnEnded = (status) => ({ reason: status ? "status" : "exit", status, exit_code: null });

if (command === "run") {
  const [program, ...args] = argv.slice(argv.indexOf("--") + 1);
  const terminal = spawn(program, args, { cwd: argv[argv.indexOf("--cwd") + 1], detached: true, stdio: "ignore", env: { PATH: process.env.PATH, HC_TERMINAL_ID: "t-child" } });
  terminal.unref();
  rmSync(piLog, { force: true });
  writeFileSync(pidFile, String(terminal.pid));
  answer({ address: "main:1" });
} else if (command === "get") {
  answer({ pid: pid(), status: { state: "idle" }, turn: 0 });
} else if (command === "wait") {
  // A pi scripted to exit logs first, so its log does not mean it is ready.
  while (alive() && (script.exit !== undefined || !existsSync(piLog))) await sleep(20);
  answer(turnEnded(alive() ? "idle" : null));
} else if (command === "send") {
  const pi = JSON.parse(readFileSync(piLog, "utf8").split("\n")[0]).argv;
  const flag = (name) => pi[pi.indexOf(name) + 1];
  const write = (role, text, stopReason) =>
    appendFileSync(join(flag("--session-dir"), `2026-01-01T00-00-00-000Z_${flag("--session-id")}.jsonl`), `${JSON.stringify({ type: "message", message: { role, content: [{ type: "text", text }], stopReason } })}\n`);
  const prompt = argv.at(-1);
  write("user", prompt);
  writeFileSync(workingFile, "");
  if (script.hang) {
    write("assistant", "working", "toolUse");
    while (alive()) await sleep(20);
    answer({ started: true, wait: turnEnded(null) });
  }
  let reply = `reply to ${prompt}`;
  if (script.steers) {
    while (alive() && typed().length < script.steers) await sleep(20);
    if (!alive()) answer({ started: true, wait: turnEnded(null) });
    for (const steer of typed()) write("user", steer);
    reply = `steered: ${typed().join(" | ")}`;
  }
  await sleep(script.replyDelay ?? 0);
  write("assistant", reply, "stop");
  rmSync(workingFile);
  answer({ started: true, wait: turnEnded("done") });
} else if (command === "steer") {
  await sleep(script.delay?.steer ?? 0);
  if (!existsSync(workingFile)) process.exit(1);
  appendFileSync(inbox, `${JSON.stringify(argv.at(-1))}\n`);
  await sleep(script.slow?.steer ?? 0);
} else if (command === "read") {
  console.log("screen line one\nscreen line two");
}
