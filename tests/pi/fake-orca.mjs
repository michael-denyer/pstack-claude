#!/usr/bin/env node
// `terminal create` runs its --command as Orca does: in a session of its own, with the terminal's environment and not the caller's.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_HOST_DIR;
const argv = process.argv.slice(2);
const script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
const value = (name) => argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
// `messages` says what else holds for one message, by its text.
Object.assign(script, script.messages?.[value("text")]);
const answer = async (result) => {
  if (script.lost?.includes(command)) process.exit(1);
  if (script.slow?.[command]) await new Promise((resolve) => setTimeout(resolve, script.slow[command]));
  console.log(JSON.stringify({ id: "1", ok: true, result }, null, 2));
};
const fail = (message, code = "runtime_error") => {
  console.log(JSON.stringify({ id: "1", ok: false, error: { code, message } }));
  process.exit(1);
};

appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(argv)}\n`);
const command = argv.slice(0, 2).join(" ");
if (script.fail?.[command]) fail(script.fail[command]);
if (script.unregistered?.includes(value("worktree"))) fail(`no worktree matches ${value("worktree")}`, "selector_not_found");
if (script.delay?.[command]) await new Promise((resolve) => setTimeout(resolve, script.delay[command]));
if (script.garbage?.[command]) {
  console.log(script.garbage[command]);
  process.exit(0);
}

const workspace = (name) => {
  const path = join(dir, "workspaces", name);
  return { id: `repo-1::${path}`, path, branch: `refs/heads/${name}`, parentWorktreeId: "repo-1::/work/tree" };
};

if (command === "worktree create") {
  appendFileSync(join(dir, "worktrees.jsonl"), `${JSON.stringify({ argv, cwd: process.cwd() })}\n`);
  const made = workspace(value("name"));
  const added = spawnSync("git", ["worktree", "add", "-q", "-b", value("name"), made.path, value("base-branch")], { encoding: "utf8" });
  if (added.status !== 0) fail(added.stderr);
  answer({ worktree: { ...made, head: value("base-branch") } });
} else if (command === "terminal create") {
  const terminal = spawn("sh", ["-c", value("command")], { detached: true, stdio: "ignore", env: { PATH: process.env.PATH, ORCA_PANE_KEY: "child-pane" } });
  terminal.unref();
  answer({ terminal: { handle: "term_child", processId: terminal.pid } });
} else if (command === "terminal send") {
  appendFileSync(join(dir, "inbox.jsonl"), `${JSON.stringify(value("text"))}\n`);
  answer({ send: { accepted: true } });
} else if (command === "terminal read") {
  answer({ terminal: { tail: ["screen line one", "screen line two"] } });
} else if (command === "terminal close") {
  answer({ close: {} });
} else if (command === "worktree show" && value("worktree").startsWith("name:")) {
  const made = workspace(value("worktree").slice("name:".length));
  if (!existsSync(made.path)) fail(`no worktree matches ${value("worktree")}`, "selector_not_found");
  answer({ worktree: made });
} else if (command === "worktree show") {
  answer({ worktree: { path: value("worktree").slice("path:".length) } });
} else fail(`unknown command ${command}`);
