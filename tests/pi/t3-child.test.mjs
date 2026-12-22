import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { cancelOrphan, T3Child, t3Session } from "../../plugins/pstack/pi/t3-child.ts";
import { capabilities, completing, delegated, failure, reply, T3_ENV, useFakeT3 } from "./fake-t3.mjs";
import { waitFor } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording } from "./timer-recorder.mjs";

const LIVE_SESSION = t3Session();
const fakeT3 = useFakeT3();
afterEach(stopRecording);

describe("T3Child", () => {
  test("a first launch delegates to a T3 thread, waits until the run is settled, and returns its summary", async () => {
    let waits = 0;
    const { session, calls } = fakeT3({ ...completing(), t3_thread_wait: () => reply({ status: "running", timedOut: ++waits < 2 }) });
    let started;
    const child = new T3Child(session, { title: "probe", model: "magpie/claude/claude-haiku-5-5", thinking: "low", onStart: (task) => (started = task) }, "do it");
    expect(await child.exited).toEqual({ exitCode: 0, settled: true, finalText: "the answer", errorMessage: "", stderr: "" });
    expect(started).toEqual({ threadId: "thread-1", taskId: "task-1" });
    expect(calls.map((c) => c.name)).toEqual(["orchestrator_capabilities", "delegate_task", "t3_thread_wait", "t3_thread_wait", "task_status"]);
    expect(calls[1].args).toEqual({ task: "do it", title: "probe", target: { model: "magpie/claude/claude-haiku-5-5", options: { thinking: "low" } }, mode: "async" });
    expect(calls[2].args).toMatchObject({ threadId: "thread-1", runId: "run-1", untilDelegatedWorkSettled: true });
    expect(calls[4].args).toEqual({ taskId: "task-1" });
    expect(calls.every((c) => c.session === "s1" && c.auth === "Bearer tok")).toBe(true);
  });

  test("the thinking level goes to T3 Code only when the model lists it, and a task with no run yet waits on its thread", async () => {
    const { session, calls } = fakeT3({ ...completing(), delegate_task: () => reply({ ...delegated, childRunId: null }) });
    const launches = [
      { model: "m", thinking: "high" },
      { model: "m", thinking: "xhigh" },
      { model: "m", thinking: "off" },
      { model: "no-reasoning", thinking: "low" },
      { model: "unlisted", thinking: "low" },
      { thinking: "low" },
      { thinking: "high" },
      { model: "m" },
    ];
    for (const launch of launches) await new T3Child(session, { title: "probe", ...launch, onStart: () => {} }, "x").exited;
    expect(calls.filter((c) => c.name === "delegate_task").map((c) => c.args.target)).toEqual([
      { model: "m", options: { thinking: "high" } },
      { model: "m" },
      { model: "m" },
      { model: "no-reasoning" },
      { model: "unlisted" },
      { options: { thinking: "low" } },
      {},
      { model: "m" },
    ]);
    expect(calls.filter((c) => c.name === "orchestrator_capabilities").map((c) => c.args)).toEqual([...Array(5).fill(null).map((_, i) => ({ search: launches[i].model })), {}, {}]);
    expect(calls.find((c) => c.name === "t3_thread_wait").args.runId).toBeUndefined();
  });

  test("a resume sends to the agent's thread, and a run that does not complete reports its status", async () => {
    const { session, calls } = fakeT3({
      t3_thread_send: () => reply({ taskId: "task-2", runId: "run-2", delivery: "started" }),
      t3_thread_wait: () => reply({ status: "failed", timedOut: false }),
      task_status: () => reply({ status: "failed", summary: null }),
    });
    let started;
    const exit = await new T3Child(session, { title: "probe", threadId: "thread-1", onStart: (task) => (started = task) }, "again").exited;
    expect(exit).toMatchObject({ settled: false, finalText: "", errorMessage: "The T3 Code task ended with status failed." });
    expect(started).toEqual({ threadId: "thread-1", taskId: "task-2" });
    expect(calls[0].args).toEqual({ threadId: "thread-1", message: "again", mode: "auto" });
    expect(calls[2].args).toEqual({ taskId: "task-2" });
  });

  test("a worktree launch asks T3 Code for its own checkout and reports the thread's checkout after each run", async () => {
    const branches = ["t3/first", "t3/renamed"];
    const { session, calls } = fakeT3({ ...completing(), t3_thread_read: () => reply({ thread: { worktreePath: "/t3/worktrees/repo/one", branch: branches.shift() } }) });
    const checkouts = [];
    const onWorktree = (checkout) => checkouts.push(checkout);
    const first = await new T3Child(session, { title: "probe", onWorktree, graceMs: 1000, onStart: () => {} }, "do it").exited;
    expect(first).toEqual({ exitCode: 0, settled: true, finalText: "the answer", errorMessage: "", stderr: "" });
    expect(checkouts).toEqual([{ path: "/t3/worktrees/repo/one", branch: "t3/first" }]);
    await new T3Child(session, { title: "probe", threadId: "thread-1", onWorktree, graceMs: 1000, onStart: () => {} }, "more").exited;
    expect(checkouts[1]).toEqual({ path: "/t3/worktrees/repo/one", branch: "t3/renamed" });
    expect(calls.find((c) => c.name === "delegate_task").args).toMatchObject({ task: "do it", mode: "async", isolation: "worktree" });
    expect(calls.filter((c) => c.name === "t3_thread_read").map((c) => c.args)).toEqual([
      { threadId: "thread-1", limit: 1, maxCharsPerItem: 1 },
      { threadId: "thread-1", limit: 1, maxCharsPerItem: 1 },
    ]);
  });

  test("a worktree run whose thread cannot be read, or has no checkout, keeps its result without one", async () => {
    for (const t3_thread_read of [() => failure("Thread not found."), () => reply({ thread: { worktreePath: null, branch: null } })]) {
      const { session, calls } = fakeT3({ ...completing(), t3_thread_read });
      const checkouts = [];
      const exit = await new T3Child(session, { title: "probe", onWorktree: (checkout) => checkouts.push(checkout), graceMs: 1000, onStart: () => {} }, "do it").exited;
      expect(exit).toEqual({ exitCode: 0, settled: true, finalText: "the answer", errorMessage: "", stderr: "" });
      expect(checkouts).toEqual([]);
      expect(calls.map((c) => c.name)).toContain("t3_thread_read");
    }
  });

  test("a stopped run leaves no timer armed once it has exited inside the grace", async () => {
    let cancelled;
    const cancel = new Promise((resolve) => (cancelled = resolve));
    const { session } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_wait: async () => (await cancel, reply({ timedOut: false })),
      task_cancel: () => (cancelled(), reply({ taskId: "task-1", status: "cancel_requested" })),
      task_status: () => reply({ status: "interrupted", summary: null }),
    });
    let started;
    const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: (task) => (started = task) }, "do it");
    await waitFor(() => started !== undefined);
    recordTimers();
    child.end(5000);
    expect((await child.exited).settled).toBe(false);
    expectNoneLeft();
  });

  test("a stopped worktree run waits at most 1 s for the thread's checkout, not the grace", async () => {
    for (const [t3_thread_read, expected] of [[() => reply({ thread: { worktreePath: "/t3/worktrees/repo/w", branch: "t3/w" } }), [{ path: "/t3/worktrees/repo/w", branch: "t3/w" }]], [() => new Promise(() => {}), []]]) {
      let cancelled;
      const cancel = new Promise((resolve) => (cancelled = resolve));
      const { session } = fakeT3({
        orchestrator_capabilities: capabilities,
        delegate_task: () => reply(delegated),
        t3_thread_wait: async () => (await cancel, reply({ timedOut: false })),
        task_cancel: () => (cancelled(), reply({ taskId: "task-1", status: "cancel_requested" })),
        task_status: () => reply({ status: "interrupted", summary: null }),
        t3_thread_read,
      });
      const checkouts = [];
      let started;
      const child = new T3Child(session, { title: "probe", onWorktree: (checkout) => checkouts.push(checkout), graceMs: 5000, onStart: (task) => (started = task) }, "do it");
      await waitFor(() => started !== undefined);
      const at = Date.now();
      child.end(5000);
      expect((await child.exited).settled).toBe(false);
      expect(Date.now() - at).toBeLessThan(2500);
      expect(checkouts).toEqual(expected);
    }
  });

  test("a steer that T3 Code refuses is not taken, and end cancels the task", async () => {
    let finish;
    const done = new Promise((resolve) => (finish = resolve));
    let steers = 0;
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_wait: async () => (await done, reply({ status: "interrupted", timedOut: false })),
      t3_thread_send: () => (++steers === 1 ? reply({ taskId: null, runId: "run-1", delivery: "steered" }) : failure("Thread has no running turn that can be steered.")),
      task_cancel: () => (finish(), reply({ taskId: "task-1", status: "cancel_requested" })),
      task_status: () => reply({ status: "interrupted", summary: "Child task ended with status interrupted." }),
    });
    const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: () => {} }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    expect(await child.steer("first")).toEqual({ response: { success: true }, taken: true });
    expect(await child.steer("second")).toEqual({ response: undefined, taken: false });
    expect(calls.filter((c) => c.name === "t3_thread_send").map((c) => c.args.mode)).toEqual(["steer", "steer"]);
    child.end(5000);
    expect(await child.exited).toMatchObject({ settled: false, errorMessage: "Child task ended with status interrupted." });
    expect(calls.find((c) => c.name === "task_cancel").args).toMatchObject({ taskId: "task-1" });
    expect(await child.steer("late")).toEqual({ response: undefined, taken: false });
  });

  test("an end while a steer is in flight cancels the task that T3 Code starts with the steer", async () => {
    let releaseRun, releaseSend;
    const run = new Promise((resolve) => (releaseRun = resolve));
    const send = new Promise((resolve) => (releaseSend = resolve));
    const cancelled = new Set();
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => (await send, reply({ threadId: "thread-1", taskId: "task-2", runId: "run-2", status: "starting", delivery: "started" })),
      task_cancel: ({ taskId }) => (cancelled.add(taskId), taskId === "task-1" && releaseRun(), reply({ taskId, status: "cancel_requested" })),
      t3_thread_wait: async ({ runId }) => (runId === "run-1" && (await run), reply({ timedOut: runId === "run-2" && !cancelled.has("task-2") })),
      task_status: ({ taskId }) => reply({ status: cancelled.has(taskId) ? "interrupted" : "running", summary: null }),
    });
    const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: () => {} }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const steering = child.steer("more");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_send"));
    child.end(5000);
    await waitFor(() => calls.some((c) => c.name === "task_cancel"));
    releaseSend();
    expect(await steering).toEqual({ response: undefined, taken: false });
    expect(await child.exited).toMatchObject({ settled: false, errorMessage: "The T3 Code task ended with status interrupted." });
    expect(calls.filter((c) => c.name === "task_cancel").map((c) => c.args.taskId)).toEqual(["task-1", "task-2"]);
  });

  test("a steer during end is not taken, and T3 Code gets none sent after end", async () => {
    let releaseSend;
    const send = new Promise((resolve) => (releaseSend = resolve));
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => (await send, reply({ taskId: null, runId: "run-1", delivery: "steered" })),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
      t3_thread_wait: async () => (await waitFor(() => calls.some((c) => c.name === "task_cancel")), reply({ timedOut: false })),
      task_status: () => reply({ status: "interrupted", summary: null }),
    });
    const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: () => {} }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const inFlight = child.steer("first");
    const queued = child.steer("second");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_send"));
    child.end(5000);
    const late = child.steer("third");
    expect(await Promise.race([late, Bun.sleep(100).then(() => "waiting")])).toEqual({ response: undefined, taken: false });
    releaseSend();
    for (const steer of [inFlight, queued, late]) expect(await steer).toEqual({ response: undefined, taken: false });
    expect((await child.exited).settled).toBe(false);
    expect(calls.filter((c) => c.name === "t3_thread_send").map((c) => c.args.message)).toEqual(["first"]);
  });

  test("an end stops waiting after the grace while T3 Code has not answered a steer", async () => {
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_send: () => new Promise(() => {}),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
      t3_thread_wait: async () => (await waitFor(() => calls.some((c) => c.name === "t3_thread_send")), reply({ timedOut: false })),
      task_status: () => reply({ status: "completed", summary: "the answer" }),
    });
    const child = new T3Child(session, { title: "probe", graceMs: 100, onStart: () => {} }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const steering = child.steer("more");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_send"));
    const at = Date.now();
    child.end(100);
    await child.exited;
    expect(await steering).toEqual({ response: undefined, taken: false });
    expect(Date.now() - at).toBeLessThan(2000);
  });

  test("a steer that T3 Code never answers gives up after ten grace periods with an error, and the run goes on to its own reply", async () => {
    let releaseRun;
    const run = new Promise((resolve) => (releaseRun = resolve));
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_send: () => new Promise(() => {}),
      t3_thread_wait: async () => (await run, reply({ timedOut: false })),
      task_status: () => reply({ status: "completed", summary: "the answer" }),
    });
    const child = new T3Child(session, { title: "probe", graceMs: 100, onStart: () => {} }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const at = Date.now();
    expect(await child.steer("more")).toEqual({
      response: { success: false, error: "T3 Code had not answered after 1 s and may have put it, or may still put it, in the agent's thread, so pstack does not send it again." },
      taken: false,
    });
    expect(Date.now() - at).toBeGreaterThanOrEqual(990);
    releaseRun();
    expect(await child.exited).toMatchObject({ settled: true, finalText: "the answer" });
  });

  test("two queued steers go to T3 Code one at a time, and the run ends with the last queued turn's reply", async () => {
    let sends = 0;
    let answered = 0;
    let lastRunDone = false;
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => {
        const n = ++sends;
        if (n === 1) await Bun.sleep(30);
        const answer = reply({ threadId: "thread-1", runId: `run-${n + 1}`, status: "queued", delivery: "queued" });
        answered++;
        return answer;
      },
      t3_thread_wait: async ({ runId }) => {
        if (runId === "run-1") await waitFor(() => answered === 2);
        if (runId === "run-3") lastRunDone = true;
        return reply({ timedOut: false });
      },
      task_status: () => reply(lastRunDone ? { status: "completed", summary: "reply to /b" } : { status: "running", summary: null }),
    });
    const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: () => {} }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    await Promise.all([child.steer("/a first"), child.steer("/b second")]);
    expect(await child.exited).toMatchObject({ settled: true, finalText: "reply to /b" });
    expect(calls.filter((c) => c.name === "t3_thread_wait").map((c) => c.args.runId)).toEqual(["run-1", "run-3"]);
  });

  test("two steers that T3 Code starts as new turns leave the run on the task of the later one, even when the earlier answer is slow", async () => {
    let sends = 0;
    let releaseRun;
    const run = new Promise((resolve) => (releaseRun = resolve));
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => {
        const n = ++sends;
        if (n === 1) await Bun.sleep(30);
        return reply({ threadId: "thread-1", taskId: `task-${n + 1}`, runId: `run-${n + 1}`, status: "starting", delivery: "started" });
      },
      t3_thread_wait: async ({ runId }) => (runId === "run-1" && (await run), reply({ timedOut: false })),
      task_status: ({ taskId }) => reply({ status: "completed", summary: taskId }),
    });
    const started = [];
    const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: (task) => started.push(task.taskId) }, "work");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    await Promise.all([child.steer("first"), child.steer("second")]);
    releaseRun();
    expect(await child.exited).toMatchObject({ settled: true, finalText: "task-3" });
    expect(started).toEqual(["task-1", "task-2", "task-3"]);
  });

  test("a task_status failure while T3 Code answers a queued or started steer gives way to that steer's turn when the answer comes within the grace", async () => {
    const answers = {
      queued: { threadId: "thread-1", runId: "run-2", status: "queued", delivery: "queued" },
      started: { threadId: "thread-1", taskId: "task-2", runId: "run-2", status: "starting", delivery: "started" },
    };
    for (const [delivery, answer] of Object.entries(answers)) {
      let release;
      const answered = new Promise((resolve) => (release = resolve));
      let statuses = 0;
      const { session, calls } = fakeT3({
        delegate_task: () => reply(delegated),
        t3_thread_send: async () => (await answered, reply(answer)),
        t3_thread_wait: async ({ runId }) => (runId === "run-1" && (await waitFor(() => calls.some((c) => c.name === "t3_thread_send"))), reply({ timedOut: false })),
        task_status: () => (++statuses === 1 ? (setTimeout(release, 20), failure("T3 Code is restarting.")) : reply({ status: "completed", summary: "the steer's reply" })),
      });
      const child = new T3Child(session, { title: "probe", graceMs: 5000, onStart: () => {} }, "work");
      await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
      expect(await child.steer("/more")).toEqual({ response: { success: true }, taken: true });
      expect(await child.exited).toMatchObject({ settled: true, finalText: "the steer's reply" });
      expect(calls.filter((c) => c.name === "task_status").map((c) => c.args.taskId)).toEqual(["task-1", delivery === "started" ? "task-2" : "task-1"]);
    }
  });

  test("an end before T3 Code answers the launch cancels the task once it has one", async () => {
    let answer;
    const answered = new Promise((resolve) => (answer = resolve));
    const { session, calls } = fakeT3({
      delegate_task: async () => (await answered, reply(delegated)),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
      t3_thread_wait: () => reply({ status: "interrupted", timedOut: false }),
      task_status: () => reply({ status: "interrupted", summary: null }),
    });
    const child = new T3Child(session, { title: "probe", onStart: () => child.end(5000) }, "work");
    await waitFor(() => calls.length === 1);
    child.end(5000);
    answer();
    expect((await child.exited).settled).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(["delegate_task", "task_cancel", "t3_thread_wait", "task_status"]);
  });

  test("a reply split over several data lines with CRLF line endings, after a priming event and a notification, is read whole", async () => {
    const crlf = (reply) => `id: 1\r\ndata:\r\n\r\n: ping\r\ndata: {"jsonrpc": "2.0", "method": "notifications/message"}\r\n\r\nevent: message\r\n${JSON.stringify(reply, null, 2).split("\n").map((line) => `data: ${line}`).join("\r\n")}\r\n\r\n`;
    const { session } = fakeT3(completing(), crlf);
    expect(await new T3Child(session, { title: "probe", onStart: () => {} }, "x").exited).toMatchObject({ settled: true, finalText: "the answer" });
  });

  test("a tool answer that is not JSON is an error naming the tool and the answer", async () => {
    const { session } = fakeT3({ delegate_task: () => ({ content: [{ type: "text", text: "Task queued, no id yet." }] }) });
    const exit = await new T3Child(session, { title: "probe", onStart: () => {} }, "x").exited;
    expect(exit.errorMessage).toBe("T3 Code delegate_task answered: Task queued, no id yet.");
  });

  test("a cancel that T3 Code refuses once the run has finished keeps the run's summary", async () => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_wait: () => reply({ timedOut: false }),
      task_status: async () => (await held, reply({ status: "completed", summary: "the answer" })),
      task_cancel: () => (setTimeout(release, 20), failure("Task task-1 already completed.")),
    });
    const child = new T3Child(session, { title: "probe", onStart: () => {} }, "x");
    await waitFor(() => calls.some((c) => c.name === "task_status"));
    child.end(5000);
    expect(await child.exited).toMatchObject({ settled: true, finalText: "the answer" });
  });

  test("signal from the exit hook sends T3 Code nothing", async () => {
    const { session, calls } = fakeT3({
      delegate_task: () => reply(delegated),
      t3_thread_wait: async () => (await Bun.sleep(20), reply({ timedOut: true })),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
    });
    const child = new T3Child(session, { title: "probe", onStart: () => {} }, "x");
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    child.signal("SIGTERM");
    await Bun.sleep(50);
    expect(calls.some((c) => c.name === "task_cancel")).toBe(false);
  });

  test("a T3 error becomes the run's error message", async () => {
    const { session } = fakeT3({ delegate_task: () => failure("Provider instance is disabled.") });
    const exit = await new T3Child(session, { title: "probe", onStart: () => {} }, "x").exited;
    expect(exit.settled).toBe(false);
    expect(exit.errorMessage).toContain("Provider instance is disabled.");
  });

  test("cancelOrphan reports true only once T3 Code has cancelled the task and its thread has settled", async () => {
    const { calls } = fakeT3({
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
      t3_thread_wait: () => reply({ status: "interrupted", timedOut: false }),
    });
    expect(await cancelOrphan({ taskId: "task-1", threadId: "thread-1" })).toBe(true);
    expect(calls.map((c) => [c.name, c.args.taskId ?? c.args.threadId])).toEqual([["task_cancel", "task-1"], ["t3_thread_wait", "thread-1"]]);
    fakeT3({ task_cancel: () => failure("T3 Code is restarting.") });
    expect(await cancelOrphan({ taskId: "task-1", threadId: "thread-1" })).toBe(false);
    fakeT3({ task_cancel: () => ({ content: [{ type: "text", text: "Cancelled." }] }) });
    expect(await cancelOrphan({ taskId: "task-1", threadId: "thread-1" })).toBe(false);
    for (const name of T3_ENV) delete process.env[name];
    expect(await cancelOrphan({ taskId: "task-1", threadId: "thread-1" })).toBe(false);
  });
});

const LIVE = process.env.PSTACK_PI_T3_LIVE === "1" && LIVE_SESSION !== undefined;
const MODEL = process.env.PSTACK_PI_T3_MODEL;
const MINUTE = 60_000;

describe.skipIf(!LIVE)("T3Child on a live T3 Code server", () => {
  const launch = (prompt, threadId) => {
    const task = { threadId };
    const child = new T3Child(LIVE_SESSION, { title: `pstack t3 live ${Date.now()}`, model: MODEL, thinking: "low", threadId, graceMs: 5000, onStart: (started) => Object.assign(task, started) }, prompt);
    return { child, task };
  };

  test(
    "a run settles on its reply, and a resume in the same thread keeps the context",
    async () => {
      const first = launch("Remember the word t3probe42. Reply with the result of 6 * 7, and nothing else.");
      const exit = await first.child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.finalText).toContain("42");
      const again = launch("Which word did I ask you to remember? Reply with just the word.", first.task.threadId);
      const resumed = await again.child.exited;
      expect(resumed.settled).toBe(true);
      expect(resumed.finalText).toContain("t3probe42");
    },
    5 * MINUTE,
  );

  test(
    "a worktree launch runs in a checkout T3 Code makes for its thread, and the run reports that checkout",
    async () => {
      let checkout;
      const child = new T3Child(LIVE_SESSION, { title: `pstack t3 live ${Date.now()}`, model: MODEL, thinking: "low", onWorktree: (made) => (checkout = made), graceMs: 5000, onStart: () => {} }, "Run `pwd` with bash and reply with its output only.");
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(checkout?.path).toEqual(expect.any(String));
      expect(checkout.path).not.toBe(process.cwd());
      expect(exit.finalText).toContain(checkout.path);
    },
    5 * MINUTE,
  );

  test(
    "a steer reaches the running turn, and end stops a working run",
    async () => {
      const { child } = launch("Run `sleep 25` with bash and wait for it, then reply with the word done, unless I tell you otherwise.");
      await Bun.sleep(12_000);
      expect((await child.steer("When the sleep ends, reply with the word steered instead.")).taken).toBe(true);
      const steered = await child.exited;
      expect(steered.settled).toBe(true);
      expect(steered.finalText.toLowerCase()).toContain("steered");

      const long = launch("Run `sleep 120` with bash and wait for it, then say done.");
      await Bun.sleep(10_000);
      const at = Date.now();
      long.child.end(5000);
      expect(await long.child.steer("Reply with the word late.")).toEqual({ response: undefined, taken: false });
      const stopped = await long.child.exited;
      expect(stopped.settled).toBe(false);
      expect(Date.now() - at).toBeLessThan(MINUTE);
    },
    5 * MINUTE,
  );

  test(
    "a steer that T3 Code queues is taken once, and the run ends with the queued turn's reply",
    async () => {
      const { child } = launch("Run `sleep 25` with bash and wait for it, then reply with the word done.");
      await Bun.sleep(12_000);
      expect((await child.steer("/zeta When you read this, reply with the word zeta.")).taken).toBe(true);
      const exit = await child.exited;
      expect(exit.settled).toBe(true);
      expect(exit.finalText.toLowerCase()).toContain("zeta");
    },
    3 * MINUTE,
  );

  test(
    "cancelOrphan finds a launch by its request id and cancels it, whether or not T3 Code had received the launch",
    async () => {
      const title = `pstack t3 live ${Date.now()}`;
      const requestId = randomUUID();
      const child = new T3Child(LIVE_SESSION, { title, model: MODEL, thinking: "low", requestId, onStart: () => {} }, "Run `sleep 120` with bash and wait for it, then say done.");
      expect(await cancelOrphan({ requestId, title })).toBe(true);
      expect((await child.exited).settled).toBe(false);
      expect(await cancelOrphan({ requestId: randomUUID(), title })).toBe(true);
    },
    3 * MINUTE,
  );

  test(
    "cancelOrphan, as a resumed session uses it, stops a working task and returns once its thread has settled",
    async () => {
      const { child, task } = launch("Run `sleep 120` with bash and wait for it, then say done.");
      await Bun.sleep(10_000);
      const at = Date.now();
      expect(await cancelOrphan(task)).toBe(true);
      expect(Date.now() - at).toBeLessThan(MINUTE);
      expect((await child.exited).settled).toBe(false);
    },
    3 * MINUTE,
  );
});
