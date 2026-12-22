import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { HcChild, terminalTermination } from "../../plugins/pstack/pi/hc-child.ts";
import { envScript } from "../../plugins/pstack/pi/tab-child.ts";
import { replyIn, sessionFile } from "../../plugins/pstack/pi/transcript.ts";
import { alive, readEntries, waitFor } from "./harness.mjs";

const entry = (role, content, extra = {}) => JSON.stringify({ type: "message", id: randomUUID().slice(0, 8), message: { role, content, ...extra } });
const text = (value) => [{ type: "text", text: value }];

function transcript(lines) {
  const file = join(mkdtempSync(join(tmpdir(), "pstack-hc-reply-")), "session.jsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

test("the reply is the last assistant text written after the run began", () => {
  const earlier = [JSON.stringify({ type: "session", version: 3 }), entry("user", text("first task")), entry("assistant", text("old answer"), { stopReason: "stop" })];
  const file = transcript([
    ...earlier,
    entry("user", text("second task")),
    entry("assistant", [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } }], { stopReason: "toolUse" }),
    entry("toolResult", text("a.txt")),
    entry("assistant", text("new answer"), { stopReason: "stop" }),
    JSON.stringify({ type: "custom", customType: "agent-summary", data: {} }),
  ]);
  const from = Buffer.byteLength(`${earlier.join("\n")}\n`);
  expect(replyIn(file, from)).toEqual({ finalText: "new answer", errorMessage: "" });
  expect(replyIn(file, statSync(file).size)).toEqual({ finalText: "", errorMessage: "" });
});

test("a run that ends on a failed message keeps its earlier text and reports the error", () => {
  const file = transcript([
    entry("assistant", text("partial findings"), { stopReason: "toolUse" }),
    entry("assistant", [], { stopReason: "error", errorMessage: "overloaded" }),
  ]);
  expect(replyIn(file, 0)).toEqual({ finalText: "partial findings", errorMessage: "overloaded" });
  expect(replyIn(undefined, 0)).toEqual({ finalText: "", errorMessage: "" });
});

test("a transcript message whose errorMessage is not a string is skipped, text and all", () => {
  const file = transcript([entry("assistant", text("kept"), { stopReason: "stop" }), entry("assistant", text("skipped"), { stopReason: "stop", errorMessage: null })]);
  expect(replyIn(file, 0)).toEqual({ finalText: "kept", errorMessage: "" });
});

test("Windows and pid-less hc terminals are terminated through herdr-core", () => {
  expect(terminalTermination("win32", 42)).toEqual({ kind: "hc" });
  expect(terminalTermination("linux", undefined)).toEqual({ kind: "hc" });
  expect(terminalTermination("linux", 42)).toEqual({ kind: "process-group", pid: 42 });
});

test("the env file sets the parent's variables, quoted for sh, and leaves the terminal's own variables to herdr-core", () => {
  const file = join(mkdtempSync(join(tmpdir(), "pstack-hc-env-")), "env");
  const tricky = "it's $HOME `id` \"q\"\nnext line \\ end";
  writeFileSync(file, envScript({ PSTACK_A: tricky, PSTACK_EMPTY: "", TERM: "dumb", HC_TERMINAL_ID: "t0", "BAD-NAME": "x", PSTACK_UNSET: undefined }, "HC_"));
  const read = '. "$1" && printf "%s|%s|%s|%s|%s" "$PSTACK_A" "${PSTACK_EMPTY-unset}" "$TERM" "$HC_TERMINAL_ID" "${PSTACK_UNSET-unset}"';
  const result = spawnSync("sh", ["-c", read, "sh", file], { encoding: "utf8", env: { PATH: process.env.PATH, TERM: "xterm", HC_TERMINAL_ID: "t9" } });
  expect(result.stdout).toBe(`${tricky}||xterm|t9|unset`);
  expect(readFileSync(file, "utf8")).not.toContain("BAD-NAME");
});

describe("HcChild on a fake hc", () => {
  const PATH = process.env.PATH;
  const roots = [];
  const logged = (dir, name) => (existsSync(join(dir, name)) ? readEntries(join(dir, name)) : []);
  afterEach(() => {
    process.env.PATH = PATH;
    delete process.env.FAKE_ORCA_DIR;
    for (const root of roots.splice(0)) {
      for (const { pid } of logged(root, "pi.jsonl")) if (alive(-pid)) process.kill(-pid, "SIGKILL");
      rmSync(root, { recursive: true });
    }
  });

  function launch(prompt, script = {}) {
    const root = mkdtempSync(join(tmpdir(), "pstack-hc-"));
    roots.push(root);
    const identity = { sessionDir: join(root, "agents"), sessionId: randomUUID() };
    for (const dir of ["bin", "work", "agents"]) mkdirSync(join(root, dir));
    symlinkSync(fileURLToPath(new URL("./fake-hc.mjs", import.meta.url)), join(root, "bin", "hc"));
    // hc types the prompt and waits for the reply, so the pi in the terminal only has to stay up.
    writeFileSync(join(root, "script.json"), JSON.stringify({ startDelay: 600_000, ...script }));
    process.env.PATH = `${join(root, "bin")}:${PATH}`;
    process.env.FAKE_ORCA_DIR = root;
    const started = [];
    const envFile = join(identity.sessionDir, "a1.env");
    const options = { cwd: join(root, "work"), env: { PSTACK_PROBE: "it's $HOME" }, envFile, graceMs: 300, transcript: () => sessionFile(identity), onStart: (pid) => started.push(pid) };
    const child = new HcChild("a1", fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url)), ["--session-id", identity.sessionId, "--session-dir", identity.sessionDir], options, prompt);
    const calls = (command) => logged(root, "calls.jsonl").filter((argv) => argv[0] === command);
    return { child, envFile, started, calls, working: () => existsSync(join(root, "hc-working")), pi: () => logged(root, "pi.jsonl") };
  }

  test("a run settles on its reply, keeps the environment off argv, and leaves no pi, terminal, or env file", async () => {
    const run = launch("count the files");
    expect(await run.child.exited).toEqual({ exitCode: null, settled: true, finalText: "reply to count the files", errorMessage: "", stderr: "" });
    const [pi] = run.pi();
    expect(run.started).toEqual([pi.pid]);
    expect(pi.env.PSTACK_PROBE).toBe("it's $HOME");
    expect(JSON.stringify(run.calls("run"))).not.toContain("$HOME");
    expect(run.calls("send")).toEqual([["send", "--json", "--wait", "--", "a1", "count the files"]]);
    expect(run.calls("rm")).toEqual([["rm", "a1"]]);
    expect(alive(pi.pid)).toBe(false);
    expect(existsSync(run.envFile)).toBe(false);
  });

  test("a steer goes to a working child only, and the run ends on the steered reply", async () => {
    const run = launch("start", { awaitSteer: true });
    await waitFor(run.working);
    expect(await run.child.steer("--help me")).toEqual({ response: { success: true }, taken: true });
    expect(run.calls("send").at(-1)).toEqual(["send", "--json", "--if", "working", "--", "a1", "--help me"]);
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: --help me" });
    expect(await run.child.steer("too late")).toEqual({ response: undefined, taken: false });
    expect(run.calls("send")).toHaveLength(2);
  });

  test("a steer hc refuses, since the child is not working, is not taken, and the run goes on", async () => {
    const run = launch("start", { replyDelay: 1000, fail: { steer: "not working" } });
    await waitFor(run.working);
    expect(await run.child.steer("more")).toEqual({ response: undefined, taken: false });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "reply to start" });
  });

  test("a steer hc answers only after the run has settled is not taken", async () => {
    const run = launch("start", { awaitSteer: true, slow: { steer: 3000 } });
    await waitFor(run.working);
    const steer = run.child.steer("late");
    expect((await run.child.exited).settled).toBe(true);
    expect((await steer).taken).toBe(false);
  }, 15_000);

  test("end during a run ends pi and removes the terminal, with no screen in the result", async () => {
    const run = launch("start", { hang: true });
    await waitFor(run.working);
    run.child.end(300);
    expect(await run.child.exited).toMatchObject({ settled: false, finalText: "working", stderr: "" });
    expect(alive(run.started[0])).toBe(false);
    expect(run.calls("read")).toEqual([]);
    expect(run.calls("rm")).toHaveLength(1);
  });

  test("a pi that exits before it is ready fails the run with the terminal's screen", async () => {
    const run = launch("x", { exit: 1 });
    expect(await run.child.exited).toMatchObject({ settled: false, finalText: "", stderr: "screen line one\nscreen line two\n" });
    expect(run.calls("send")).toEqual([]);
  });

  test("an hc failure is the run's error, and no env file is left", async () => {
    const run = launch("x", { fail: { run: "no core is running" } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "no core is running" });
    expect(run.started).toEqual([]);
    expect(existsSync(run.envFile)).toBe(false);
  });
});

const LIVE = process.env.PSTACK_PI_HC_LIVE === "1" && Boolean(process.env.HC_TERMINAL_ID);
const MODEL = process.env.PSTACK_PI_HC_MODEL;
const suite = LIVE ? describe : describe.skip;
const MINUTE = 60_000;
const GRACE = 5_000;
const EXTENSION = fileURLToPath(new URL("../../plugins/pstack/pi/index.ts", import.meta.url));
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

suite("HcChild on a live hc core", () => {
  function pathWithout(root, names) {
    return process.env.PATH.split(":")
      .map((dir, i) => {
        if (!names.some((name) => existsSync(join(dir, name)))) return dir;
        const copy = join(root, `path-${i}`);
        mkdirSync(copy);
        for (const file of readdirSync(dir)) if (!names.includes(file)) symlinkSync(join(dir, file), join(copy, file));
        return copy;
      })
      .join(":");
  }

  function launch(prompt, { args = [], env = {}, files = {}, withPstack = false, slowStart = false } = {}) {
    const root = mkdtempSync(join(tmpdir(), "pstack-hc-live-"));
    const cwd = join(root, "work");
    const identity = { sessionDir: join(root, "agents"), sessionId: randomUUID() };
    mkdirSync(cwd);
    mkdirSync(identity.sessionDir);
    writeFileSync(join(cwd, "a.txt"), "1\n2\n3\n");
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, rel)), { recursive: true });
      writeFileSync(join(cwd, rel), text);
    }
    if (withPstack || slowStart) {
      const agentDir = join(root, "agent");
      mkdirSync(agentDir);
      for (const file of ["models.json", "auth.json"]) if (existsSync(join(AGENT_DIR, file))) symlinkSync(join(AGENT_DIR, file), join(agentDir, file));
      env = { ...env, PI_CODING_AGENT_DIR: agentDir };
    }
    if (withPstack) args = [...args, "--extension", EXTENSION];
    if (slowStart) env = { ...env, PATH: pathWithout(root, ["fd", "rg"]) };
    const name = `pstack-test-${identity.sessionId.slice(0, 8)}`;
    const envFile = join(identity.sessionDir, "child.env");
    const started = {};
    const onStart = (pid) => {
      started.pid = pid;
      started.argv = JSON.parse(spawnSync("hc", ["get", "--json", name], { encoding: "utf8" }).stdout).argv;
    };
    const flags = ["--session-id", identity.sessionId, "--session-dir", identity.sessionDir, "--model", MODEL, "--thinking", "low", ...args];
    const child = new HcChild(name, "pi", flags, { cwd, env, envFile, graceMs: GRACE, transcript: () => sessionFile(identity), onStart }, prompt);
    return { child, cwd, name, envFile, started };
  }

  const gone = (name) => spawnSync("hc", ["get", "--json", name]).status !== 0;
  const running = (command) => spawnSync("pgrep", ["-f", `^${command}$`]).status === 0;
  const until = async (predicate, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(500)) if (predicate()) return true;
    return predicate();
  };

  test(
    "a run settles on the reply in its transcript, with the parent's environment kept off argv and without edit tools, and leaves no terminal",
    async () => {
      process.env.PSTACK_HC_PROBE = "hcprobe42";
      const prompt = "Run `wc -l a.txt` and `echo $PSTACK_HC_PROBE` with bash, then try the write tool on b.txt. Reply with the line count, the echoed word, and whether write existed.";
      const { child, cwd, name, envFile, started } = launch(prompt, { args: ["--exclude-tools", "edit,write"] });
      delete process.env.PSTACK_HC_PROBE;
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.errorMessage).toBe("");
      expect(exit.finalText).toContain("3");
      expect(exit.finalText).toContain("hcprobe42");
      expect(JSON.stringify(started.argv)).not.toContain("hcprobe42");
      expect(existsSync(envFile)).toBe(false);
      expect(existsSync(join(cwd, "b.txt"))).toBe(false);
      expect(gone(name)).toBe(true);
    },
    5 * MINUTE,
  );

  test(
    "a prompt that starts with a dash reaches the child as text",
    async () => {
      const { child } = launch("--help is not a flag here. Reply with the word dashed, and nothing else.");
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.finalText.toLowerCase()).toContain("dashed");
    },
    5 * MINUTE,
  );

  test(
    "a prompt sent while pi is still starting, here downloading fd and rg, is submitted once its startup ends",
    async () => {
      const { child, cwd } = launch("Reply with the word started, and nothing else.", { slowStart: true });
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.finalText.toLowerCase()).toContain("started");
      expect(existsSync(join(dirname(cwd), "agent", "bin", "fd"))).toBe(true);
    },
    5 * MINUTE,
  );

  test(
    "a steer reaches a working child, and the run ends on the steered reply",
    async () => {
      const { child } = launch("Run `sleep 20` with bash and wait for it, then reply with the word done, unless I tell you otherwise.");
      await Bun.sleep(10_000);
      expect((await child.steer("When the sleep ends, reply with the word steered instead, and nothing else.")).taken).toBe(true);
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.finalText.toLowerCase()).toContain("steered");
    },
    5 * MINUTE,
  );

  test(
    "end stops a working run within the grace period and removes its terminal",
    async () => {
      const { child, name } = launch("Run `sleep 90` with bash and wait for it to finish, then say done.");
      await Bun.sleep(10_000);
      const started = Date.now();
      child.end(GRACE);
      const exit = await child.exited;
      expect(exit.settled).toBe(false);
      expect(Date.now() - started).toBeLessThan(GRACE + 10_000);
      expect(gone(name)).toBe(true);
    },
    5 * MINUTE,
  );

  test(
    "end gives the child time to stop its own background agent and the command that agent runs",
    async () => {
      const marker = `sleep ${4000 + Math.floor(Math.random() * 999)}`;
      const prompt = `Call the agent tool once with run_in_background true, model "${MODEL}", description "sleeper", and prompt "Run \`${marker}\` with bash and wait for it to finish." Then run \`sleep 120\` with bash and wait for it.`;
      const { child, name } = launch(prompt, { withPstack: true });
      expect(await until(() => running(marker), 2 * MINUTE)).toBe(true);
      child.end(GRACE);
      await child.exited;
      expect(await until(() => !running(marker), GRACE + 10_000)).toBe(true);
      expect(gone(name)).toBe(true);
    },
    5 * MINUTE,
  );

  test(
    "a run that stops at a question fails with the dialog's screen as its diagnostic",
    async () => {
      const { child, name } = launch("Use the ask_user_question tool to ask me one question, 'alpha or beta?', with the options alpha and beta.", { withPstack: true });
      const exit = await child.exited;
      expect(exit.settled).toBe(false);
      expect(exit.stderr).toContain("alpha");
      expect(gone(name)).toBe(true);
    },
    5 * MINUTE,
  );

  test(
    "with --no-approve, a child in an untrusted project folder starts without the trust dialog",
    async () => {
      const { child } = launch("Reply with the word trusted-or-not, and nothing else.", { args: ["--no-approve"], files: { ".pi/settings.json": "{}\n" } });
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.finalText).toContain("trusted-or-not");
    },
    5 * MINUTE,
  );
});
