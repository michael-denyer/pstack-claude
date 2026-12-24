import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { placeAfter, RexTerminal, rexSession } from "../../plugins/pstack/pi/rex-child.ts";
import { sessionFile } from "../../plugins/pstack/pi/transcript.ts";
import { GRACE, useTab } from "./fake-host.mjs";
import { alive, waitFor } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording } from "./timer-recorder.mjs";

const FAKE_REX = fileURLToPath(new URL("./fake-rex.mjs", import.meta.url));
const PARENT = "block:parent";
afterEach(stopRecording);

const tab = useTab(({ callMs = 10_000 }) => new RexTerminal({ cli: FAKE_REX, block: PARENT }, callMs));
function launch(prompt, options) {
  const run = tab.launch(prompt, { title: "--a title (a0123456789abcdef)", ...options });
  return { ...run, calls: (...command) => run.log().filter((argv) => command.every((word, i) => argv[i] === word)) };
}

describe("TabChild in a Rex tab", () => {
  test("a run opens a window in the parent's session, settles on the reply, ends pi, and closes the block", async () => {
    const run = launch("count the files", { env: { PSTACK_PROBE: "it's $HOME" } });
    const exit = await run.child.exited;
    expect(exit).toEqual({ exitCode: null, settled: true, finalText: "reply to count the files", errorMessage: "", interruption: undefined, stderr: "" });
    expect(run.calls("window", "new")).toEqual([["window", "new", "-s", PARENT, "--focus=false", "--shell=none", "--cwd", run.cwd, "--json", "--", "sh", join(run.root, "agents", "a1.sh")]]);
    expect(run.calls("window", "rename")).toEqual([["window", "rename", "-s", PARENT, "window:child", "--", "--a title (a0123456789abcdef)"]]);
    const [pi] = run.pi();
    expect(run.started).toEqual([pi.pid]);
    expect(pi.cwd).toBe(run.cwd);
    expect(pi.argv.slice(-2)).toEqual(["--", "count the files"]);
    expect(pi.env).toEqual({ PSTACK_PROBE: "it's $HOME" });
    expect(pi.rexBlock).toBe("block:child");
    expect(alive(pi.pid)).toBe(false);
    expect(run.calls("block", "close")).toEqual([["block", "close", "block:child"]]);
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

  test("a steer is pasted verbatim and submitted, and the run settles only once its turn is in", async () => {
    const run = launch("start", { script: { awaitSteer: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 1);
    expect(await run.child.steer("--help me\ninstead")).toEqual({ kind: "taken" });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: --help me\ninstead" });
    expect(run.calls("send-key")).toEqual([["send-key", "-b", "block:child", "enter"]]);
    expect(await run.child.steer("too late")).toEqual({ kind: "missed" });
  }, 15_000);

  test("two steers sent at once reach pi as two messages, and the run settles on both", async () => {
    // Enter lags its paste, so unordered steers would paste twice before either Enter.
    const run = launch("start", { script: { steers: 2, delay: { "send-key -b": 500 } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 1);
    const taken = { kind: "taken" };
    expect(await Promise.all([run.child.steer("first"), run.child.steer("second")])).toEqual([taken, taken]);
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: first | second" });
  }, 15_000);

  test("a steer while pi shows a dialog is refused, not typed, and the run goes on", async () => {
    const run = launch("start", { script: { hang: true, status: [{ state: "blocked", kind: "permission", app: "pi", effective_app: "pi" }] } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const answer = await run.child.steer("go ahead");
    expect(answer).toEqual({ kind: "refused", error: "the agent is waiting on a permission dialog in its Rex tab; answer it there" });
    expect(run.calls("api")).toEqual([]);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a steer that pi's editor would run as a shell or slash command is refused, not typed", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    for (const message of ["!rm -rf x", "  /quit"]) {
      expect((await run.child.steer(message)).error).toContain("starts with ! or /");
    }
    expect(run.calls("api")).toEqual([]);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a steer with no text, which pi's editor would drop, is refused, not typed", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    expect(await run.child.steer(" \n\t")).toMatchObject({ kind: "refused", error: "the message is empty once pi's editor trims it, so pi would drop it" });
    expect(run.calls("api")).toEqual([]);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a steer too long for one command-line argument is refused, and the run goes on", async () => {
    const run = launch("start", { script: { awaitSteer: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 1);
    const answer = await run.child.steer("x".repeat(2 * 1024 * 1024));
    expect(answer.kind).toBe("refused");
    expect(answer.error).toContain("put it in a file");
    expect(await run.child.steer("short")).toEqual({ kind: "taken" });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: short" });
  }, 15_000);

  for (const [what, script, why] of [
    ["paste Rex does not answer in time", { delay: { "api call": 10_000 } }, "rex api call did not answer within 1 s"],
    ["Enter Rex does not answer in time", { delay: { "send-key -b": 10_000 } }, "rex send-key -b did not answer within 1 s"],
    ["Enter Rex fails", { fail: { "send-key -b": "no such block" } }, "no such block"],
  ]) {
    test(`a steer whose ${what} is refused, because its text may be in the tab`, async () => {
      const run = launch("start", { callMs: 1_000, script: { hang: true, ...script } });
      await waitFor(() => run.started.length === 1 && run.pi().length === 2);
      expect(await run.child.steer("push the tag")).toEqual({
        kind: "refused",
        error: `${why}; the message may be in the agent's Rex tab, so pstack does not send it again`,
      });
      run.child.end(GRACE);
      await run.child.exited;
    }, 15_000);
  }

  test("a steer whose paste Rex fails is missed, because nothing was typed", async () => {
    const run = launch("start", { script: { hang: true, fail: { "api call": "no such block" } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    expect(await run.child.steer("push the tag")).toEqual({ kind: "missed" });
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a steer whose Enter fails while the run is being ended is missed, since pi is stopped before it reads it", async () => {
    const run = launch("start", { script: { hang: true, delay: { "api call": 1000 }, fail: { "send-key -b": "no such block" } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const steer = run.child.steer("first");
    await waitFor(() => run.calls("api").length === 1);
    run.child.end(GRACE);
    expect(await steer).toEqual({ kind: "missed" });
    await run.child.exited;
  }, 15_000);

  test("a steer waiting its turn when the run is ended is not taken, and never pasted", async () => {
    const run = launch("start", { script: { hang: true, delay: { "api call": 1000 } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const steers = [run.child.steer("first"), run.child.steer("second")];
    await waitFor(() => run.calls("api").length === 1);
    run.child.end(GRACE);
    const missed = { kind: "missed" };
    expect(await Promise.all([...steers, run.child.steer("third")])).toEqual([missed, missed, missed]);
    expect(run.calls("api")).toHaveLength(1);
    await run.child.exited;
  }, 15_000);

  test("end during a run kills pi and closes the block", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.pi().length === 2);
    const [pi, { tool }] = run.pi();
    run.child.end(GRACE);
    expect(await run.child.exited).toMatchObject({ settled: false, stderr: "" });
    expect(alive(pi.pid)).toBe(false);
    expect(alive(tool)).toBe(false);
    expect(run.calls("block", "close")).toHaveLength(1);
  });

  test("a stopped run leaves no grace timer armed once it has exited", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.pi().length === 2);
    recordTimers();
    run.child.end(5000);
    await run.child.exited;
    expectNoneLeft();
  });

  test("a pi that exits silently before replying fails the run with the block's screen", async () => {
    const run = launch("x", { script: { exit: 1 } });
    expect(await run.child.exited).toMatchObject({ settled: false, stderr: "screen line one\nscreen line two" });
    expect(run.leftovers()).toEqual([]);
  });

  test("a window new that Rex never answers fails the run once the call gives up", async () => {
    const run = launch("x", { callMs: 1_000, script: { delay: { "window new": 10_000 } } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "rex window new did not answer within 1 s" });
    expect(run.started).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  });

  test("a Rex CLI failure is the run's error, and no file is left", async () => {
    const run = launch("x", { script: { fail: { "window new": "session target \"block:parent\" not found" } } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "session target \"block:parent\" not found" });
    expect(run.pi()).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  });

  test("a Rex CLI answer that is not JSON, or not the JSON asked for, is the run's error, with the command and the text", async () => {
    for (const text of ["Rex is still starting", '{"window_id":"window:child"}']) {
      const run = launch("x", { script: { garbage: { "window new": text } } });
      expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: `rex window new answered: ${text}` });
    }
  });

  test("a Rex CLI failure after the tab opens still closes the tab", async () => {
    const run = launch("x", { script: { hang: true, fail: { "block call": "no process" } } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "no process" });
    expect(run.calls("block", "close")).toEqual([["block", "close", "block:child"]]);
    expect(run.leftovers()).toEqual([]);
  });

  test("pi's pid is known before the tab is labelled, so a stop then reaches pi", async () => {
    const run = launch("start", { script: { hang: true, delay: { "window rename": 6000 } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const [pi] = run.pi();
    run.child.end(GRACE);
    await waitFor(() => !alive(pi.pid));
    await run.child.exited;
  }, 15_000);

  test("an aborted turn is a run stopped in Rex", async () => {
    const run = launch("x", { script: { stopReason: "aborted" } });
    expect(await run.child.exited).toMatchObject({ settled: true, interruption: "stopped in Rex" });
  });

  test("the tab goes after the parent's tab and the agent tabs already following it", async () => {
    const windows = [
      { window_id: "window:parent", label: "work", layers: [{ blocks: [{ block_id: PARENT }] }] },
      { window_id: "window:sibling", label: "scout (a1111111111111111)", layers: [{ blocks: [{ block_id: "block:s" }] }] },
      { window_id: "window:other", label: "logs", layers: [{ blocks: [{ block_id: "block:o" }] }] },
    ];
    const run = launch("x", { script: { windows } });
    await run.child.exited;
    expect(run.calls("window", "move")).toEqual([["window", "move", "-s", PARENT, "window:child", "--after", "window:sibling"]]);
  });
});

test("placement finds no parent tab when the parent's block is in none", () => {
  expect(placeAfter([{ window_id: "w", label: "x", layers: [{ blocks: [{ block_id: "b" }] }] }], PARENT, "new")).toBeUndefined();
});

test("a Rex session needs REX_BLOCK, takes rex from REX_BIN_DIR when set, and is off on Windows", () => {
  expect(rexSession({ REX_BLOCK: "block:1" }, "darwin")).toEqual({ cli: "rex", block: "block:1" });
  expect(rexSession({ REX_BLOCK: "block:1", REX_BIN_DIR: "/opt/Rex/MacOS" }, "linux")).toEqual({ cli: "/opt/Rex/MacOS/rex", block: "block:1" });
  expect(rexSession({ REX_BLOCK: " " }, "darwin")).toBeUndefined();
  expect(rexSession({ REX_BLOCK: "block:1" }, "win32")).toBeUndefined();
});
