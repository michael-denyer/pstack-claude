import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_CALL_TIMEOUT_MS, DEFAULT_CREATE_TIMEOUT_MS, OrcaChild, orcaSession, SETTLE_POLL_MS, settledRun, withOrcaTimeouts } from "../../plugins/pstack/pi/orca-child.ts";
import { envScript } from "../../plugins/pstack/pi/tab-child.ts";
import { sessionFile } from "../../plugins/pstack/pi/transcript.ts";
import { alive, gitRepo, readEntries, waitFor, withEnv } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording } from "./timer-recorder.mjs";

const FAKE_ORCA = fileURLToPath(new URL("./fake-orca.mjs", import.meta.url));
const FAKE_PI = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
const GRACE = 300;
afterEach(stopRecording);

const scratch = [];
const scratchDir = () => {
  scratch.push(realpathSync(mkdtempSync(join(tmpdir(), "pstack-orca-"))));
  return scratch.at(-1);
};
const children = [];
afterEach(() => {
  for (const child of children.splice(0)) child.signal("SIGKILL");
  for (const dir of scratch.splice(0)) {
    for (const { pid } of logged(dir, "pi.jsonl")) if (pid) kill(pid);
    rmSync(dir, { recursive: true });
  }
  delete process.env.FAKE_ORCA_DIR;
});

const kill = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
};
const logged = (dir, name) => (existsSync(join(dir, name)) ? readEntries(join(dir, name)) : []);

function launch(prompt, { script = {}, command = FAKE_PI, args = [], env = {}, cwdName = "work", create, repo = false, extraOpts = () => ({}) } = {}) {
  const root = scratchDir();
  const cwd = join(root, cwdName);
  const identity = { sessionDir: join(root, "agents"), sessionId: randomUUID() };
  mkdirSync(cwd);
  mkdirSync(identity.sessionDir);
  if (repo) gitRepo(cwd);
  writeFileSync(join(root, "script.json"), JSON.stringify({ pollMs: SETTLE_POLL_MS, ...script }));
  process.env.FAKE_ORCA_DIR = root;
  const started = [];
  const child = new OrcaChild(
    command,
    ["--session-id", identity.sessionId, "--session-dir", identity.sessionDir, ...args],
    {
      session: { cli: FAKE_ORCA, worktree: { id: "repo-1::/work/tree" } },
      title: "--a title",
      cwd,
      env,
      files: join(identity.sessionDir, "a1"),
      graceMs: GRACE,
      transcript: () => sessionFile(identity),
      onStart: (pid) => started.push(pid),
      create,
      ...extraOpts(identity),
    },
    prompt,
  );
  children.push(child);
  const calls = (command) => logged(root, "calls.jsonl").filter((argv) => argv[1] === command);
  const leftovers = () => readdirSync(identity.sessionDir).filter((name) => name.startsWith("a1."));
  return { child, root, cwd, identity, started, calls, leftovers, pi: () => logged(root, "pi.jsonl") };
}

describe("OrcaChild", () => {
  test("a run opens a terminal in the parent's workspace, settles on the reply, ends pi, and closes the tab", async () => {
    const run = await withEnv({ ORCA_PI_STATUS_OWNED: "1" }, () => launch("count the files", { env: { PSTACK_PROBE: "it's $HOME" } }));
    const exit = await run.child.exited;
    expect(exit).toEqual({ exitCode: null, settled: true, finalText: "reply to count the files", errorMessage: "", interruption: undefined, stderr: "" });
    const [create] = run.calls("create");
    expect(create).toEqual(["terminal", "create", "--worktree=id:repo-1::/work/tree", "--title=--a title", `--command=exec sh '${run.identity.sessionDir}/a1.sh'`, "--json"]);
    const [pi] = run.pi();
    expect(run.started).toEqual([pi.pid]);
    expect(pi.cwd).toBe(run.cwd);
    expect(pi.files.toSorted()).toEqual(["a1.err", "a1.sh"]);
    expect(pi.env).toEqual({ PSTACK_PROBE: "it's $HOME", ORCA_PANE_KEY: "child-pane" });
    expect(alive(pi.pid)).toBe(false);
    expect(run.calls("close")).toEqual([["terminal", "close", "--terminal=term_child", "--json"]]);
    expect(run.calls("read")).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  });

  test("a method-style transcript callback keeps its options receiver across polling", async () => {
    const run = launch("method check", {
      extraOpts: (identity) => ({
        identity,
        transcript() {
          return sessionFile(this.identity);
        },
      }),
    });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "reply to method check", errorMessage: "" });
  });

  test("the launch script passes the prompt and every argument through sh verbatim", async () => {
    const prompt = "-x is no flag: \"double\" 'single' $HOME `id` $(id) \\ end\nnext line *\n\n";
    const args = ["--append-system-prompt", "<active_agent name=\"a's\" />", "$HOME", "two words"];
    const run = launch(prompt, { args, cwdName: "it's a $dir" });
    expect((await run.child.exited).settled).toBe(true);
    const [pi] = run.pi();
    expect(pi.argv.slice(-6)).toEqual([...args, "--", prompt]);
    expect(pi.cwd).toBe(run.cwd);
  });

  test("a prompt starting with @ or / gets one leading space, since pi reads an @ argument as a file and a / one as a command", async () => {
    for (const prompt of ["@README.md says what?", "/pstack-agents"]) {
      const run = launch(prompt);
      expect((await run.child.exited).settled).toBe(true);
      expect(run.pi()[0].argv.slice(-2)).toEqual(["--", ` ${prompt}`]);
    }
  });

  test("a steer is sent verbatim, and the run settles only once its turn is in", async () => {
    const run = launch("start", { script: { awaitSteer: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 1);
    expect(await run.child.steer("--help me\ninstead")).toEqual({ response: { success: true }, taken: true });
    const exit = await run.child.exited;
    expect(exit).toMatchObject({ settled: true, finalText: "steered: --help me\ninstead" });
    expect(run.calls("send")).toEqual([["terminal", "send", "--terminal=term_child", "--text=--help me\ninstead", "--enter", "--json"]]);
    expect(await run.child.steer("too late")).toEqual({ response: undefined, taken: false });
    expect(run.calls("send")).toHaveLength(1);
  }, 15_000);

  test("a steer that pi's editor would run as a shell or slash command is refused, not typed", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    for (const message of ["!rm -rf x", "  /quit", "\n!!ls"]) {
      const answer = await run.child.steer(message);
      expect(answer.taken).toBe(false);
      expect(answer.response).toMatchObject({ success: false });
      expect(answer.response.error).toContain("starts with ! or /");
    }
    expect(run.calls("send")).toEqual([]);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a stopped run leaves no grace timer armed once it has exited", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    recordTimers();
    run.child.end(5000);
    await run.child.exited;
    expectNoneLeft();
  });

  test("a steer with no text, which pi's editor would drop, is refused, not typed", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    for (const message of ["", "  ", "\n\t \r\n"]) {
      const answer = await run.child.steer(message);
      expect(answer.taken).toBe(false);
      expect(answer.response).toMatchObject({ success: false });
    }
    expect(run.calls("send")).toEqual([]);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a steer sent before Orca has answered terminal create is typed into the tab once it has, in the same run", async () => {
    const run = launch("start", { script: { awaitSteer: true, delay: { "terminal create": 1000 } } });
    expect(await run.child.steer("early")).toEqual({ response: { success: true }, taken: true });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: early" });
    expect(run.calls("send")).toHaveLength(1);
  }, 15_000);

  test("a steer sent before pi has started is typed once pi has taken its prompt, since pi keeps earlier text in its editor unsubmitted", async () => {
    const run = launch("start", { script: { awaitSteer: true, startDelay: 1000 } });
    await waitFor(() => run.started.length === 1);
    expect(await run.child.steer("early")).toEqual({ response: { success: true }, taken: true });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: early" });
  }, 15_000);

  test("a steer to a pi that fails to start is not taken, and does not wait", async () => {
    const run = launch("x", { script: { exit: 1, stderr: "no model" } });
    expect(await run.child.steer("more")).toEqual({ response: undefined, taken: false });
    expect(run.calls("send")).toEqual([]);
  });

  test("default Orca call and worktree-create timeouts stay at 10 s and 60 s", () => {
    expect(DEFAULT_CALL_TIMEOUT_MS).toBe(10_000);
    expect(DEFAULT_CREATE_TIMEOUT_MS).toBe(60_000);
  });

  test("a worktree create that Orca never answers fails the run once the call gives up, and no tab opens", async () => {
    const checkouts = [];
    await withOrcaTimeouts({ createMs: 1_000 }, async () => {
      const run = launch("x", { repo: true, script: { delay: { "worktree create": 10_000 } }, create: { name: "agent-a1", onWorktree: (checkout) => checkouts.push(checkout) } });
      const exit = await Promise.race([run.child.exited, Bun.sleep(5_000).then(() => "still waiting")]);
      expect(exit).toMatchObject({ settled: false, errorMessage: "orca worktree create did not answer within 1 s" });
      expect(checkouts).toEqual([]);
      expect(run.calls("create").map((argv) => argv[0])).toEqual(["worktree"]);
      expect(run.leftovers()).toEqual([]);
    });
  }, 10_000);

  test("end while git reads the parent's HEAD makes no workspace and opens no tab", async () => {
    const bin = scratchDir();
    writeFileSync(join(bin, "git"), `#!/bin/sh\n[ "$1" = rev-parse ] && sleep 2\nexec ${Bun.which("git")} "$@"\n`, { mode: 0o755 });
    const checkouts = [];
    const run = await withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => launch("x", { repo: true, create: { name: "agent-a1", onWorktree: (checkout) => checkouts.push(checkout) } }));
    run.child.end(GRACE);
    const exit = await run.child.exited;
    expect(exit).toMatchObject({ settled: false, errorMessage: "stopped before its tab opened" });
    expect(run.calls("create")).toEqual([]);
    expect(checkouts).toEqual([]);
    expect(run.started).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  }, 15_000);

  test("end while Orca looks the workspace up by name makes no workspace and opens no tab", async () => {
    const checkouts = [];
    const run = launch("x", { repo: true, script: { delay: { "worktree show": 1000 } }, create: { name: "agent-a1", onWorktree: (checkout) => checkouts.push(checkout) } });
    await waitFor(() => run.calls("show").length === 1);
    run.child.end(GRACE);
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "stopped before its tab opened" });
    expect(run.calls("create")).toEqual([]);
    expect(checkouts).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  }, 15_000);

  test("end while terminal create hangs returns once the call gives up, and no tab runs pi", async () => {
    await withOrcaTimeouts({ callMs: 1_000 }, async () => {
      const run = launch("x", { script: { delay: { "terminal create": 10_000 } } });
      await waitFor(() => run.calls("create").length === 1);
      const at = Date.now();
      run.child.end(GRACE);
      const exit = await Promise.race([run.child.exited, Bun.sleep(5_000).then(() => "still waiting")]);
      expect(exit).toMatchObject({ settled: false, errorMessage: "orca terminal create did not answer within 1 s" });
      expect(Date.now() - at).toBeLessThan(3_000);
      expect(run.started).toEqual([]);
      expect(run.leftovers()).toEqual([]);
    });
  }, 10_000);

  test("a run whose terminal close hangs still ends once the call gives up", async () => {
    await withOrcaTimeouts({ callMs: 1_000 }, async () => {
      const run = launch("x", { script: { delay: { "terminal close": 10_000 } } });
      const exit = await Promise.race([run.child.exited, Bun.sleep(5_000).then(() => "still waiting")]);
      expect(exit).toMatchObject({ settled: true, finalText: "reply to x" });
    });
  }, 10_000);

  test("a steer too long for one command-line argument is refused, and the run goes on", async () => {
    const run = launch("start", { script: { awaitSteer: true } });
    await waitFor(() => run.started.length === 1);
    const answer = await run.child.steer("x".repeat(2 * 1024 * 1024));
    expect(answer.taken).toBe(false);
    expect(answer.response.error).toContain("put it in a file");
    expect(await run.child.steer("short")).toEqual({ response: { success: true }, taken: true });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: short" });
  }, 15_000);

  test("a steer Orca accepts only after the run has settled on it is taken, so it is not sent again", async () => {
    const run = launch("start", { script: { awaitSteer: true, slow: { "terminal send": 4_000 } } });
    await waitFor(() => run.started.length === 1);
    const steer = run.child.steer("late");
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: late" });
    expect(await steer).toEqual({ response: { success: true }, taken: true });
  }, 15_000);

  test("a steer Orca does not take is not waited for", async () => {
    const run = launch("start", { script: { hang: true, fail: { "terminal send": "no pane" } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    expect(await run.child.steer("more")).toEqual({ response: undefined, taken: false });
    writeFileSync(sessionFile(run.identity), `${JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } })}\n`, { flag: "a" });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "done" });
  });

  test("a steer during end is not taken, even one Orca accepts after end, since pi is stopped before it reads it", async () => {
    const run = launch("start", { script: { hang: true, slow: { "terminal send": 1000 } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const inFlight = run.child.steer("first");
    await waitFor(() => run.calls("send").length === 1);
    run.child.end(GRACE);
    expect(await run.child.steer("second")).toEqual({ response: undefined, taken: false });
    expect(await inFlight).toEqual({ response: undefined, taken: false });
    expect(run.calls("send")).toHaveLength(1);
    expect((await run.child.exited).settled).toBe(false);
  });

  test("end during a run kills pi and the command it runs, and closes the tab", async () => {
    const run = launch("long task", { script: { hang: true } });
    await waitFor(() => run.pi().length === 2);
    const [{ pid }, { tool }] = run.pi();
    run.child.end(GRACE);
    const exit = await run.child.exited;
    expect(exit).toMatchObject({ settled: false, finalText: "working", stderr: "" });
    await waitFor(() => !alive(pid) && !alive(tool));
    expect(run.calls("close")).toHaveLength(1);
    expect(run.calls("read")).toEqual([]);
  });

  test("a signal before Orca has answered terminal create, as when the parent exits, leaves the tab nothing to start", async () => {
    const run = launch("x", { script: { delay: { "terminal create": 1000 } } });
    await waitFor(() => run.calls("create").length === 1);
    run.child.signal("SIGTERM");
    await run.child.exited;
    expect(run.started).toHaveLength(1);
    expect(run.pi()).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  }, 15_000);

  test("end before the terminal is created ends it as soon as it is", async () => {
    const run = launch("never mind", { script: { hang: true } });
    run.child.end(GRACE);
    const exit = await run.child.exited;
    expect(exit.settled).toBe(false);
    expect(alive(run.started[0])).toBe(false);
    expect(run.calls("close")).toHaveLength(1);
    expect(run.leftovers()).toEqual([]);
  });

  test("a failed reply that pi drops to retry does not end the run, and the retried reply does", async () => {
    const run = launch("x", { script: { retry: true } });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "reply after retry", errorMessage: "" });
  }, 15_000);

  test("an aborted turn is a run stopped in Orca", async () => {
    const run = launch("x", { script: { stopReason: "aborted" } });
    expect(await run.child.exited).toMatchObject({ settled: true, interruption: "stopped in Orca" });
  });

  test("a pi that exits before replying fails the run with what it wrote to stderr", async () => {
    const run = launch("x", { script: { exit: 1, stderr: "Error: Model \"nope/x\" not found.\n" } });
    expect(await run.child.exited).toMatchObject({ settled: false, stderr: "Error: Model \"nope/x\" not found.\n" });
    expect(run.leftovers()).toEqual([]);
  });

  test("a pi that exits silently before replying fails the run with the terminal's screen", async () => {
    const run = launch("x", { script: { exit: 1 } });
    expect(await run.child.exited).toMatchObject({ exitCode: null, settled: false, finalText: "", stderr: "screen line one\nscreen line two" });
    expect(run.calls("read")).toEqual([["terminal", "read", "--terminal=term_child", "--screen", "--json"]]);
    expect(run.calls("close")).toHaveLength(1);
  });

  test("an Orca CLI answer that is not JSON is the run's error, with the command and the text", async () => {
    const run = launch("x", { script: { garbage: { "terminal create": "Orca is still starting" } } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "orca terminal create answered: Orca is still starting" });
  });

  test("an Orca CLI failure is the run's error, and no file is left", async () => {
    const run = launch("x", { script: { fail: { "terminal create": "selector_not_found: no such worktree" } } });
    expect(await run.child.exited).toEqual({ exitCode: null, settled: false, finalText: "", errorMessage: "selector_not_found: no such worktree", stderr: "" });
    expect(run.started).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  });
});

test("the settle rule: every user message is in and the last message is an assistant's that calls no tool", () => {
  const message = (role, stopReason) => ({ type: "message", message: { role, content: [], stopReason } });
  const turn = [message("user"), message("assistant", "toolUse"), message("toolResult"), message("assistant", "stop")];
  const noise = { type: "custom", customType: "agent-summary" };
  expect(settledRun([...turn, noise], 0)).toEqual({ interruption: undefined });
  expect(settledRun(turn.slice(0, 2), 0)).toBeUndefined();
  expect(settledRun(turn.slice(0, 3), 0)).toBeUndefined();
  expect(settledRun(turn, 1)).toBeUndefined();
  expect(settledRun([...turn, message("user")], 1)).toBeUndefined();
  expect(settledRun([...turn, message("user"), message("assistant", "stop")], 1)).toEqual({ interruption: undefined });
  expect(settledRun([message("user"), message("assistant", "aborted")], 0)).toEqual({ interruption: "stopped in Orca" });
  expect(settledRun([], 0)).toBeUndefined();
  const aborted = message("assistant", "aborted");
  expect(settledRun([message("user"), message("assistant", "toolUse"), aborted], 1)).toEqual({ interruption: "stopped in Orca" });
  const agent = (status) => ({ type: "custom", customType: "pstack-agents", data: { agent: { id: "a9" }, status } });
  const notice = (status, triggerTurn = true) => ({ type: "custom_message", customType: "pstack-agent", content: "pstack agent finished.", details: { agentId: "a9", status, triggerTurn } });
  const waiting = [message("user"), message("assistant", "toolUse"), agent("running"), message("toolResult"), message("assistant", "stop")];
  expect(settledRun(waiting, 0)).toBeUndefined();
  expect(settledRun([...waiting, agent("completed")], 0)).toEqual({ interruption: undefined });
  expect(settledRun([...waiting, agent("completed"), notice("completed")], 0)).toBeUndefined();
  expect(settledRun([...waiting, agent("completed"), notice("completed"), message("assistant", "stop")], 0)).toEqual({ interruption: undefined });
  expect(settledRun([...waiting, agent("stopped"), notice("stopped", false)], 0)).toEqual({ interruption: undefined });
  expect(settledRun([...waiting, agent("stopped"), notice("stopped")], 0)).toBeUndefined();
  const failed = { type: "message", id: "e1", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "overloaded" } };
  expect(settledRun([message("user"), failed], 0)).toEqual({ interruption: undefined });
  expect(settledRun([message("user"), failed, { type: "context_edit", id: "c1", targetId: "e1", replacement: null }], 0)).toBeUndefined();
});

test("an Orca session needs the terminal handle, or ORCA_STRUCTURED_SESSION, and the CLI wrapper", () => {
  const env = { ORCA_TERMINAL_HANDLE: "term_1", ORCA_CLI_COMMAND: "/data/cli/bin/orca", ORCA_WORKTREE_ID: "r::/p" };
  expect(orcaSession("/p", env, "linux")).toEqual({ cli: "/data/cli/bin/orca", worktree: { id: "r::/p" } });
  for (const name of ["ORCA_TERMINAL_HANDLE", "ORCA_CLI_COMMAND"]) expect(orcaSession("/p", { ...env, [name]: undefined }, "linux")).toBeUndefined();
});

test("without ORCA_CLI_COMMAND only macOS falls back to orca on PATH, as Orca's macOS app sets none", () => {
  const env = { ORCA_TERMINAL_HANDLE: "term_1", ORCA_WORKTREE_ID: "r::/p" };
  expect(orcaSession("/p", env, "darwin")).toEqual({ cli: "orca", worktree: { id: "r::/p" } });
  expect(orcaSession("/p", env, "linux")).toBeUndefined();
  expect(orcaSession("/p", env, "win32")).toBeUndefined();
});

test("Windows has no Orca session even with ORCA_CLI_COMMAND set, since the tab's launch script needs sh", () => {
  const env = { ORCA_TERMINAL_HANDLE: "term_1", ORCA_CLI_COMMAND: "C:\\Orca\\bin\\orca.cmd", ORCA_WORKTREE_ID: "r::/p" };
  expect(orcaSession("/p", env, "win32")).toBeUndefined();
  expect(orcaSession("/p", env, "linux")).toEqual({ cli: "C:\\Orca\\bin\\orca.cmd", worktree: { id: "r::/p" } });
});

test("without ORCA_WORKTREE_ID the worktree is ORCA_WORKSPACE_ID", () => {
  const env = { ORCA_TERMINAL_HANDLE: "term_1", ORCA_CLI_COMMAND: "/data/cli/bin/orca", ORCA_WORKSPACE_ID: "r::/w" };
  expect(orcaSession("/p", env, "linux")).toEqual({ cli: "/data/cli/bin/orca", worktree: { id: "r::/w" } });
  expect(orcaSession("/p", { ...env, ORCA_WORKTREE_ID: "r::/p" }, "linux")).toEqual({ cli: "/data/cli/bin/orca", worktree: { id: "r::/p" } });
});

test("a structured worker, which Orca gives no workspace id, opens tabs in the worktree at the directory it is given", () => {
  const env = { ORCA_TERMINAL_HANDLE: "term_1", ORCA_CLI_COMMAND: "/data/cli/bin/orca" };
  expect(orcaSession("/work/tree", env, "linux")).toEqual({ cli: "/data/cli/bin/orca", worktree: { path: "/work/tree" } });
});

test("a Pi in Orca's chat panel, which has ORCA_STRUCTURED_SESSION and no terminal handle, opens tabs in the worktree at the directory it is given", () => {
  const env = { ORCA_STRUCTURED_SESSION: "1", ORCA_CLI_COMMAND: "/data/cli/bin/orca" };
  expect(orcaSession("/work/tree", env, "linux")).toEqual({ cli: "/data/cli/bin/orca", worktree: { path: "/work/tree" } });
  expect(orcaSession("/work/tree", { ...env, ORCA_STRUCTURED_SESSION: "" }, "linux")).toBeUndefined();
});

test("the env file leaves out the variables sh holds read-only, so sourcing it never stops the launch", () => {
  const file = join(scratchDir(), "env");
  writeFileSync(file, envScript({ UID: "1", EUID: "1", PPID: "1", SHELLOPTS: "x", BASHOPTS: "x", PSTACK_A: "a" }, "ORCA_"));
  for (const shell of ["sh", "bash"]) {
    expect(spawnSync(shell, ["-c", '. "$1" && printf %s "$PSTACK_A"', "sh", file], { encoding: "utf8" }).stdout).toBe("a");
  }
});

test("the env file drops the variables of the terminal program it is written for", () => {
  const file = join(scratchDir(), "env");
  const env = { PSTACK_A: "a", ORCA_PANE_KEY: "parent", ORCA_PI_STATUS_OWNED: "1", HC_TERMINAL_ID: "t0", TERM: "dumb" };
  const exported = (prefix) => {
    writeFileSync(file, envScript(env, prefix));
    return spawnSync("sh", ["-c", '. "$1" && env', "sh", file], { encoding: "utf8", env: {} }).stdout;
  };
  const names = (out) => Object.keys(env).filter((name) => out.includes(`\n${name}=`) || out.startsWith(`${name}=`));
  expect(names(exported("ORCA_"))).toEqual(["PSTACK_A", "HC_TERMINAL_ID"]);
  expect(names(exported("HC_"))).toEqual(["PSTACK_A", "ORCA_PANE_KEY", "ORCA_PI_STATUS_OWNED"]);
});
