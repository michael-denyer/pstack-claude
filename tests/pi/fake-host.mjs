// The directory a fake terminal app and the fake pi in its tab share, and an
// agent launched in one. A test file calls these itself: bun runs an afterEach
// registered on import only for the first file that imports the module.
import { afterEach } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { SETTLE_POLL_MS, TabChild } from "../../plugins/pstack/pi/tab-child.ts";
import { sessionFile } from "../../plugins/pstack/pi/transcript.ts";
import { entriesIn, gitRepo } from "./harness.mjs";

export const INTERACTIVE_PI = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
export const GRACE = 300;

export function useFakeHost() {
  const dirs = [];
  const children = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.signal("SIGKILL");
    for (const dir of dirs.splice(0)) {
      for (const { pid } of entriesIn(dir, "pi.jsonl")) {
        try {
          if (pid) process.kill(-pid, "SIGKILL");
        } catch {}
      }
      rmSync(dir, { recursive: true });
    }
    delete process.env.FAKE_HOST_DIR;
  });
  const scratchDir = () => {
    dirs.push(realpathSync(mkdtempSync(join(tmpdir(), "pstack-host-"))));
    return dirs.at(-1);
  };
  // A new directory, which the fakes started from now on use and take `script` from.
  const start = (script) => {
    const root = scratchDir();
    const identity = { sessionDir: join(root, "agents"), sessionId: randomUUID() };
    mkdirSync(identity.sessionDir);
    writeFileSync(join(root, "script.json"), JSON.stringify(script));
    process.env.FAKE_HOST_DIR = root;
    return { root, identity, piArgs: ["--session-id", identity.sessionId, "--session-dir", identity.sessionDir], pi: () => entriesIn(root, "pi.jsonl"), log: () => entriesIn(root, "calls.jsonl") };
  };
  return { children, scratchDir, start };
}

// `terminal` makes the app's TabTerminal from the options launch does not take itself.
export function useTab(terminal) {
  const { children, scratchDir, start } = useFakeHost();
  function launch(prompt, { script = {}, command = INTERACTIVE_PI, args = [], env = {}, cwdName = "work", title = "--a title", repo = false, extraOpts = () => ({}), ...options } = {}) {
    const { root, identity, piArgs, pi, log } = start({ pollMs: SETTLE_POLL_MS, ...script });
    const cwd = join(root, cwdName);
    mkdirSync(cwd);
    if (repo) gitRepo(cwd);
    const started = [];
    const child = new TabChild(
      terminal(options),
      [command, ...piArgs, ...args],
      {
        title,
        cwd,
        env,
        files: join(identity.sessionDir, "a1"),
        graceMs: GRACE,
        transcript: () => sessionFile(identity),
        onStart: (pid) => started.push(pid),
        ...extraOpts(identity),
      },
      prompt,
    );
    children.push(child);
    const leftovers = () => readdirSync(identity.sessionDir).filter((name) => name.startsWith("a1."));
    return { child, root, cwd, identity, started, leftovers, pi, log };
  }
  return { launch, scratchDir };
}
