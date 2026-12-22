#!/usr/bin/env node
// `window new` runs its command as Rex does: in a session of its own, with the terminal's environment and not the caller's.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_HOST_DIR;
const argv = process.argv.slice(2);
const script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
const windowsFile = join(dir, "rex-windows.json");
const editor = join(dir, "rex-editor.txt");
const windows = () => (existsSync(windowsFile) ? JSON.parse(readFileSync(windowsFile, "utf8")) : (script.windows ?? []));
const answer = (result) => {
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
};
const fail = (message) => {
  console.error(`Error: ${message}`);
  process.exit(1);
};

appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(argv)}\n`);
const command = argv.slice(0, 2).join(" ");
if (script.fail?.[command]) fail(script.fail[command]);
if (script.delay?.[command]) await new Promise((resolve) => setTimeout(resolve, script.delay[command]));
if (script.garbage?.[command]) {
  console.log(script.garbage[command]);
  process.exit(0);
}

if (command === "window new") {
  const run = argv.slice(argv.indexOf("--") + 1);
  const terminal = spawn(run[0], run.slice(1), { detached: true, stdio: "ignore", env: { PATH: process.env.PATH, REX_BLOCK: "block:child" } });
  terminal.unref();
  writeFileSync(join(dir, "rex-pid"), String(terminal.pid));
  writeFileSync(windowsFile, JSON.stringify([...windows(), { window_id: "window:child", layers: [{ blocks: [{ block_id: "block:child" }] }] }]));
  answer({ window_id: "window:child", block_ids: ["block:child"] });
} else if (command === "block call" && argv.at(-1) === "process") {
  answer({ last_exit: null, child: { pid: Number(readFileSync(join(dir, "rex-pid"), "utf8")) } });
} else if (command === "block call" && argv.at(-1) === "program_status") {
  answer({ records: script.status ?? [{ state: "working", app: "pi", effective_app: "pi" }] });
} else if (command === "api call") {
  // Pi's editor holds a paste until Enter submits it, so two pastes before an Enter become one message.
  appendFileSync(editor, JSON.parse(argv.at(-1)).event.payload.text);
  answer({});
} else if (command === "send-key -b" && argv.at(-1) === "enter") {
  const taken = `${editor}.${process.pid}`;
  try {
    renameSync(editor, taken);
  } catch {
    process.exit(0);
  }
  const text = readFileSync(taken, "utf8");
  unlinkSync(taken);
  if (text.trim()) appendFileSync(join(dir, "inbox.jsonl"), `${JSON.stringify(text)}\n`);
  process.exit(0);
} else if (command === "window ls") {
  answer({ windows: windows() });
} else if (command === "capture -b") {
  console.log("screen line one\nscreen line two\n");
} else if (["send-key -b", "window rename", "window move", "block close"].includes(command)) {
  process.exit(0);
} else fail(`unknown command ${command}`);
