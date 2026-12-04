import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";

import { cancelOrphan, T3Child, t3Session } from "../../plugins/pstack/pi/t3-child.ts";
import { writeSheet } from "../session-hook-sheets.mjs";
import { agentBody, agentEntry, flag, gitRepo, listAgents, recordWith, restore, resultText, useWorld, waitFor } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording } from "./timer-recorder.mjs";

const LIVE_SESSION = t3Session();
const T3_ENV = ["T3_MCP_URL", "T3_MCP_BEARER_TOKEN"];
const saved = Object.fromEntries(T3_ENV.map((name) => [name, process.env[name]]));
let server;
afterEach(stopRecording);

afterEach(() => {
  server?.stop(true);
  server = undefined;
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const reply = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const failure = (message) => ({ content: [{ type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure", message }) }], isError: true });
const delegated = { taskId: "task-1", childThreadId: "thread-1", childRunId: "run-1" };

const sse = (reply) => `event: message\ndata: ${JSON.stringify(reply)}\n\n`;

function fakeT3(tools, frame = sse) {
  const calls = [];
  server = Bun.serve({
    // Match the endpoint's host: on *:port (Bun's default), another 127.0.0.1 listener would answer instead.
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const message = await request.json();
      if (message.id === undefined) return new Response(null, { status: 202 });
      if (message.method === "initialize") {
        return Response.json({ jsonrpc: "2.0", id: message.id, result: {} }, { headers: { "mcp-session-id": "s1" } });
      }
      const { name, arguments: args } = message.params;
      calls.push({ name, args, session: request.headers.get("mcp-session-id"), auth: request.headers.get("authorization") });
      const result = name in tools ? await tools[name](args, calls) : failure(`The fake has no ${name} tool.`);
      return new Response(frame({ jsonrpc: "2.0", id: message.id, result }), { headers: { "content-type": "text/event-stream" } });
    },
  });
  const session = { endpoint: `http://127.0.0.1:${server.port}/mcp`, token: "tok" };
  process.env.T3_MCP_URL = session.endpoint;
  process.env.T3_MCP_BEARER_TOKEN = session.token;
  return { session, calls };
}

const levels = (...values) => [{ id: "thinking", values }];
const ALL_LEVELS = levels("low", "medium", "high", "xhigh", "max");
const capabilities = () =>
  reply({
    inheritedProviderInstanceId: "pi",
    inheritedModel: "anthropic/parent-model",
    providers: [
      { providerInstanceId: "codex", models: [{ id: "m", options: ALL_LEVELS }] },
      {
        providerInstanceId: "pi",
        models: [
          { id: "magpie/claude/claude-haiku-5-5", options: ALL_LEVELS },
          { id: "anthropic/fixture-haiku", options: ALL_LEVELS },
          { id: "anthropic/parent-model", options: levels("low") },
          { id: "m", options: levels("low", "medium", "high") },
          { id: "no-reasoning" },
        ],
      },
    ],
  });

const completing = (summary = "the answer") => ({
  orchestrator_capabilities: capabilities,
  delegate_task: () => reply(delegated),
  t3_thread_send: () => reply({ taskId: "task-2", runId: "run-2", delivery: "started" }),
  t3_thread_wait: () => reply({ status: "completed", timedOut: false }),
  task_status: () => reply({ status: "completed", summary }),
});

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
      server.stop(true);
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
      server.stop(true);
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

describe("the pi agent host: t3 sheet line", () => {
  const setup = useWorld();
  const t3Sheet = { sheet: "pi agent host: t3\n" };

  test("inside T3 Code, an agent runs as a T3 Code child thread with its agent file, model, and effort in the task", async () => {
    const { calls } = fakeT3(completing());
    const { w, pi, ctx } = setup(t3Sheet);
    const result = await pi.call("agent", { description: "probe", prompt: "look", subagent_type: "pstack:poteto-agent", model: "haiku", effort: "low" }, ctx);
    expect(resultText(result)).toContain("the answer");
    expect(w.invocations()).toEqual([]);
    const { task, title, target } = calls.find((c) => c.name === "delegate_task").args;
    expect({ title, target }).toEqual({ title: "probe", target: { model: "anthropic/fixture-haiku", options: { thinking: "low" } } });
    expect(task).toBe(`<agent name="pstack:poteto-agent">\n${agentBody("agents/poteto-agent.md")}\n</agent>\n\nlook`);
    const running = pi.entries.map((e) => e.data).filter((r) => r.status === "running");
    expect(running.map((r) => [r.host, r.agent.host, r.t3TaskId, r.agent.t3ThreadId])).toEqual([
      ["t3", "t3", undefined, undefined],
      ["t3", "t3", "task-1", "thread-1"],
    ]);
    expect(running[0].t3RequestId).toEqual(expect.any(String));
    expect(calls.find((c) => c.name === "delegate_task").args.clientRequestId).toBe(running[0].t3RequestId);
    expect(pi.entries.at(-1).data).toMatchObject({ status: "completed", finalText: "the answer" });
  });

  test("a read-only agent runs as a T3 Code child thread whose first message says it is read-only", async () => {
    const { calls } = fakeT3(completing());
    const { w, pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "ro", prompt: "look", readonly: true }, ctx);
    expect(w.invocations()).toEqual([]);
    expect(pi.entries[0].data.agent.host).toBe("t3");
    expect(calls.find((c) => c.name === "delegate_task").args.task).toBe("You are read-only: do not create, change, or delete any file.\n\nlook");
  });

  test("an agent at the depth limit runs as a T3 Code child thread too", async () => {
    const { calls } = fakeT3(completing());
    const { w, pi, ctx } = setup({ ...t3Sheet, settings: { depth: 2 } });
    await pi.call("agent", { description: "deep", prompt: "x" }, ctx);
    expect(w.invocations()).toEqual([]);
    expect(calls.filter((c) => c.name === "delegate_task")).toHaveLength(1);
  });

  test("send_message to a finished T3 agent resumes it in its thread with the message alone", async () => {
    const { calls } = fakeT3(completing());
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "probe", prompt: "first" }, ctx);
    const id = pi.entries[0].data.agent.id;
    await pi.call("send_message", { to: id, message: "more" }, ctx);
    await waitFor(() => pi.entries.at(-1).data.status === "completed" && calls.some((c) => c.name === "t3_thread_send"));
    expect(calls.find((c) => c.name === "t3_thread_send").args).toEqual({ threadId: "thread-1", message: "more", mode: "auto" });
    expect(pi.entries.findLast((e) => e.data.status === "running").data).toMatchObject({ host: "t3", t3TaskId: "task-2" });
  });

  test("an agent whose first T3 launch failed starts in T3 Code on send_message", async () => {
    let launches = 0;
    const { calls } = fakeT3({ ...completing(), delegate_task: () => (++launches === 1 ? failure("Provider instance is disabled.") : reply(delegated)) });
    const { w, pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "probe", prompt: "first" }, ctx).catch(() => undefined);
    expect(pi.entries.at(-1).data.status).toBe("failed");
    await pi.call("send_message", { to: pi.entries[0].data.agent.id, message: "more" }, ctx);
    await waitFor(() => pi.entries.at(-1).data.status === "completed");
    expect(calls.filter((c) => c.name === "delegate_task").map((c) => c.args.task.split("\n\n").at(-1))).toEqual(["first", "more"]);
    expect(w.invocations()).toEqual([]);
  });

  test("send_message to a T3 agent from a session outside T3 Code is an error", async () => {
    fakeT3(completing());
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "probe", prompt: "first" }, ctx);
    for (const name of T3_ENV) delete process.env[name];
    const err = await pi.call("send_message", { to: pi.entries[0].data.agent.id, message: "more" }, ctx).catch((e) => e);
    expect(err.message).toContain("runs in T3 Code; message it from a Pi session inside T3 Code");
  });

  test("stop_agent cancels a background T3 agent's task and records it stopped", async () => {
    let finish;
    const done = new Promise((resolve) => (finish = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_wait: async () => (await done, reply({ status: "interrupted", timedOut: false })),
      task_cancel: () => (finish(), reply({ taskId: "task-1", status: "cancel_requested" })),
      task_status: () => reply({ status: "interrupted", summary: null }),
    });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    await pi.call("stop_agent", { id: pi.entries[0].data.agent.id }, ctx);
    expect(calls.find((c) => c.name === "task_cancel").args).toMatchObject({ taskId: "task-1" });
    expect(pi.entries.at(-1).data.status).toBe("stopped");
  });

  test("send_message to a running T3 agent whose steer T3 Code queues delivers the message once, and the agent's result is the queued turn's reply", async () => {
    let steered;
    const steer = new Promise((resolve) => (steered = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: () => (steered(), reply({ threadId: "thread-1", runId: "run-2", status: "queued", delivery: "queued" })),
      t3_thread_wait: async ({ runId }) => (runId === "run-1" && (await steer), reply({ status: "completed", timedOut: false })),
      task_status: (_, all) => reply({ status: "completed", summary: all.some((c) => c.args.runId === "run-2") ? "the queued reply" : "the first reply" }),
    });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const sent = await pi.call("send_message", { to: "long", message: "/note more" }, ctx);
    expect(sent.details.running).toBe(true);
    expect(resultText(sent)).toContain("once its current turn ends");
    await waitFor(() => pi.entries.at(-1).data.status === "completed");
    expect(calls.filter((c) => c.name === "t3_thread_send").map((c) => [c.args.mode, c.args.message])).toEqual([["steer", "/note more"]]);
    expect(pi.entries.at(-1).data.finalText).toBe("the queued reply");
  });

  test("a steer that T3 Code starts as a new turn moves the T3 agent to that turn's task, which stop_agent cancels", async () => {
    let steered, cancelled;
    const steer = new Promise((resolve) => (steered = resolve));
    const cancel = new Promise((resolve) => (cancelled = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: () => (steered(), reply({ threadId: "thread-1", taskId: "task-2", runId: "run-2", status: "starting", delivery: "started" })),
      t3_thread_wait: async ({ runId }) => (await (runId === "run-1" ? steer : cancel), reply({ status: "completed", timedOut: false })),
      task_cancel: ({ taskId }) => (cancelled(), reply({ taskId, status: "cancel_requested" })),
      task_status: ({ taskId }) => reply({ status: taskId === "task-2" ? "interrupted" : "completed", summary: null }),
    });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const sent = await pi.call("send_message", { to: "long", message: "more" }, ctx);
    expect(sent.details.running).toBe(true);
    expect(pi.entries.at(-1).data).toMatchObject({ status: "running", t3TaskId: "task-2" });
    await pi.call("stop_agent", { id: "long" }, ctx);
    expect(calls.filter((c) => c.name === "task_cancel").map((c) => c.args.taskId)).toEqual(["task-2"]);
    expect(calls.filter((c) => c.name === "t3_thread_send").map((c) => c.args.mode)).toEqual(["steer"]);
    expect(pi.entries.at(-1).data.status).toBe("stopped");
  });

  test("a T3 agent whose task_status fails while T3 Code starts a new turn with its steer runs on under that turn's task to its reply", async () => {
    let release;
    const answered = new Promise((resolve) => (release = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => (await answered, reply({ threadId: "thread-1", taskId: "task-2", runId: "run-2", status: "starting", delivery: "started" })),
      t3_thread_wait: async ({ runId }) => (runId === "run-1" && (await waitFor(() => calls.some((c) => c.name === "t3_thread_send"))), reply({ timedOut: false })),
      task_status: ({ taskId }) => (taskId === "task-1" ? (setTimeout(release, 20), failure("T3 Code is restarting.")) : reply({ status: "completed", summary: "the steer's reply" })),
    });
    const { pi, ctx } = setup({ ...t3Sheet, settings: { killGraceMs: 5000 } });
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const sent = await pi.call("send_message", { to: "long", message: "more" }, ctx);
    expect(sent.details.running).toBe(true);
    await waitFor(() => pi.entries.at(-1).data.status !== "running");
    expect(pi.entries.findLast((e) => e.data.status === "running").data.t3TaskId).toBe("task-2");
    expect(pi.entries.at(-1).data).toMatchObject({ status: "completed", finalText: "the steer's reply" });
  });

  test("send_message to a T3 agent whose run fails and outlasts the grace before T3 Code answers the steer is an error, and the task the steer starts is cancelled", async () => {
    let release;
    const answered = new Promise((resolve) => (release = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => (await answered, reply({ threadId: "thread-1", taskId: "task-2", runId: "run-2", status: "starting", delivery: "started" })),
      t3_thread_wait: async () => (await waitFor(() => calls.some((c) => c.name === "t3_thread_send")), reply({ timedOut: false })),
      task_status: () => failure("T3 Code is restarting."),
      task_cancel: ({ taskId }) => reply({ taskId, status: "cancel_requested" }),
    });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const sending = pi.call("send_message", { to: "long", message: "more" }, ctx).catch((e) => e);
    await waitFor(() => pi.entries.at(-1).data.status === "failed");
    release();
    expect((await sending).message).toContain("did not take the message: T3 Code put it in the agent's thread after pstack stopped following the agent's run, so pstack does not read the reply.");
    await waitFor(() => calls.some((c) => c.name === "task_cancel"));
    expect(calls.filter((c) => c.name === "task_cancel").map((c) => c.args.taskId)).toEqual(["task-2"]);
    expect(calls.filter((c) => c.name === "t3_thread_send").length).toBe(1);
  });

  test("send_message while stop_agent is ending a T3 agent is not delivered, and T3 Code gets no steer", async () => {
    let cancelled;
    const cancel = new Promise((resolve) => (cancelled = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: () => reply({ taskId: null, runId: "run-1", delivery: "steered" }),
      t3_thread_wait: async () => (await cancel, await Bun.sleep(200), reply({ timedOut: false })),
      task_cancel: ({ taskId }) => (cancelled(), reply({ taskId, status: "cancel_requested" })),
      task_status: () => reply({ status: "interrupted", summary: null }),
    });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const stopping = pi.call("stop_agent", { id: "long" }, ctx);
    await waitFor(() => calls.some((c) => c.name === "task_cancel"));
    const err = await pi.call("send_message", { to: "long", message: "more" }, ctx).catch((e) => e);
    expect(err.message).toContain("was stopped before it read the message; it was not delivered.");
    await stopping;
    expect(pi.entries.at(-1).data.status).toBe("stopped");
    expect(calls.some((c) => c.name === "t3_thread_send")).toBe(false);
  });

  test("send_message to a T3 agent whose steer T3 Code has not answered after ten kill graces is an error, and the message is not sent again once the run ends", async () => {
    let releaseRun;
    const run = new Promise((resolve) => (releaseRun = resolve));
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: () => new Promise(() => {}),
      t3_thread_wait: async () => (await run, reply({ timedOut: false })),
      task_status: () => reply({ status: "completed", summary: "the answer" }),
    });
    const { pi, ctx } = setup({ ...t3Sheet, settings: { killGraceMs: 100 } });
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    setTimeout(releaseRun, 1500);
    const err = await pi.call("send_message", { to: "long", message: "more" }, ctx).catch((e) => e);
    expect(err.message).toContain("did not take the message: T3 Code had not answered after 1 s and may have put it, or may still put it, in the agent's thread, so pstack does not send it again.");
    await waitFor(() => pi.entries.at(-1).data.status === "completed");
    await Bun.sleep(200);
    expect(calls.filter((c) => c.name === "t3_thread_send").map((c) => c.args.mode)).toEqual(["steer"]);
  });

  test("a worktree agent runs as a T3 Code child thread in the checkout T3 Code makes, and pstack makes no worktree", async () => {
    const checkout = { worktreePath: "/t3/worktrees/repo/w", branch: "t3/w" };
    const { session, calls } = fakeT3({ ...completing(), t3_thread_read: () => reply({ thread: checkout }) });
    const { w, pi, ctx } = setup(t3Sheet);
    const git = gitRepo(w.cwd);
    const result = await pi.call("agent", { description: "w", prompt: "x", isolation: "worktree" }, ctx);
    expect(w.invocations()).toEqual([]);
    expect(process.env.T3_MCP_URL).toBe(session.endpoint);
    expect(calls.find((c) => c.name === "delegate_task").args.isolation).toBe("worktree");
    expect(resultText(result)).toContain("worktree: /t3/worktrees/repo/w (branch t3/w; T3 Code's cleanup settings decide when it is removed)");
    const ended = pi.entries.at(-1).data;
    expect(ended.agent).toMatchObject({ host: "t3", cwd: checkout.worktreePath, hostWorktree: { path: checkout.worktreePath, branch: checkout.branch } });
    expect(ended.agent.worktree).toBeUndefined();
    expect(pi.entries[0].data.agent.hostWorktree).toEqual({});
    expect(pi.entries.some((e) => e.data.status === "running" && e.data.agent.hostWorktree.path === checkout.worktreePath)).toBe(true);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    expect(existsSync(join(w.cwd, ".claude"))).toBe(false);
    expect((await listAgents(pi, ctx))[0]).toMatchObject({ worktree: checkout.worktreePath, branch: checkout.branch });
  });

  test("a worktree agent whose thread T3 Code reports no checkout for, as a T3 Code without isolation does, or whose thread cannot be read, says so in its result", async () => {
    const reads = [() => reply({ thread: { worktreePath: null, branch: null } }), () => failure("Thread not found.")];
    fakeT3({ ...completing(), t3_thread_read: () => reads.shift()() });
    const { pi, ctx } = setup(t3Sheet);
    const plain = await pi.call("agent", { description: "plain", prompt: "x" }, ctx);
    expect(resultText(plain)).not.toContain("worktree:");
    for (const description of ["no checkout", "unread"]) {
      const result = await pi.call("agent", { description, prompt: "x", isolation: "worktree" }, ctx);
      expect(result.details.status).toBe("completed");
      expect(resultText(result)).toContain(`worktree: not reported (isolation "worktree" was asked for, but T3 Code did not report a checkout for the agent's thread, so the agent may have run in the session thread's folder)`);
      expect(pi.entries.at(-1).data.agent.hostWorktree).toEqual({});
    }
    expect(reads).toEqual([]);
    expect((await listAgents(pi, ctx)).map((agent) => agent.worktree)).toEqual([undefined, undefined, undefined]);
  });

  test("a worktree agent's resume goes to its thread, which keeps its checkout", async () => {
    const branches = ["t3/w", "t3/w-renamed"];
    const { calls } = fakeT3({ ...completing(), t3_thread_read: () => reply({ thread: { worktreePath: "/t3/worktrees/repo/w", branch: branches.shift() } }) });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "w", prompt: "x", isolation: "worktree" }, ctx);
    await pi.call("send_message", { to: "w", message: "more" }, ctx);
    await waitFor(() => pi.entries.at(-1).data.status === "completed" && calls.filter((c) => c.name === "t3_thread_read").length === 2);
    expect(calls.filter((c) => c.name === "delegate_task")).toHaveLength(1);
    expect(calls.find((c) => c.name === "t3_thread_send").args).toEqual({ threadId: "thread-1", message: "more", mode: "auto" });
    await waitFor(() => pi.entries.at(-1).data.agent.hostWorktree.branch === "t3/w-renamed");
    expect(pi.entries.at(-1).data.agent.hostWorktree).toEqual({ path: "/t3/worktrees/repo/w", branch: "t3/w-renamed" });
    expect((await listAgents(pi, ctx))[0].worktree).toBe("/t3/worktrees/repo/w");
  });

  test("a read-only worktree agent is a T3 Code child thread in its own checkout", async () => {
    const { calls } = fakeT3({ ...completing(), t3_thread_read: () => reply({ thread: { worktreePath: "/t3/worktrees/repo/w", branch: "t3/w" } }) });
    const { w, pi, ctx } = setup(t3Sheet);
    gitRepo(w.cwd);
    await pi.call("agent", { description: "w", prompt: "x", isolation: "worktree", readonly: true }, ctx);
    expect(w.invocations()).toEqual([]);
    const { task, isolation } = calls.find((c) => c.name === "delegate_task").args;
    expect(isolation).toBe("worktree");
    expect(task).toStartWith("You are read-only");
    expect(pi.entries.at(-1).data.agent).toMatchObject({ host: "t3", hostWorktree: { path: "/t3/worktrees/repo/w" } });
    expect(existsSync(join(w.cwd, ".claude"))).toBe(false);
  });

  test("an agent in a worktree the extension made, as pstack 0.9.160 made one in T3 Code, runs and resumes without the T3 Code session, so its own agents stay in its worktree", async () => {
    const { session, calls } = fakeT3(completing());
    const { w, pi, ctx } = setup();
    gitRepo(w.cwd);
    await pi.call("agent", { description: "w", prompt: "x", isolation: "worktree" }, ctx);
    writeSheet(join(w.agentDir, "pstack-models.md"), "pi agent host: t3\n");
    await pi.call("send_message", { to: "w", message: "more" }, ctx);
    await w.until("invocation", 2);
    expect(w.invocations().map((inv) => [flag(inv, "--mode"), inv.t3Url])).toEqual([["rpc", null], ["rpc", null]]);
    expect(process.env.T3_MCP_URL).toBe(session.endpoint);
    expect(calls).toEqual([]);
  });

  test("without the line, or outside T3 Code, an agent runs as a local process", async () => {
    const { session, calls } = fakeT3(completing());
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "no line", prompt: "x" }, ctx);
    writeSheet(join(w.agentDir, "pstack-models.md"), "pi agent host: t3\n");
    for (const name of T3_ENV) delete process.env[name];
    await pi.call("agent", { description: "outside", prompt: "x" }, ctx);
    expect(w.invocations().map((inv) => [flag(inv, "--mode"), inv.t3Url])).toEqual([["rpc", session.endpoint], ["rpc", null]]);
    expect(calls).toEqual([]);
  });

  test("stop_agent on an agent whose task T3 Code will not cancel returns stopped with T3 Code's refusal, and waits no more", async () => {
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_wait: async () => (await Bun.sleep(20), reply({ timedOut: true })),
      task_cancel: () => failure("Child runtime mode full-access is broader than parent mode approval-required."),
    });
    const { pi, ctx } = setup(t3Sheet);
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const stopped = JSON.parse(resultText(await pi.call("stop_agent", { id: "long" }, ctx)));
    expect(stopped.status).toBe("stopped");
    const record = pi.entries.at(-1).data;
    expect(record).toMatchObject({ status: "stopped" });
    expect(record.finalText).toContain("T3 Code did not cancel task task-1, so thread thread-1 may still be running");
    expect(record.finalText).toContain("broader than parent mode");
    const waits = calls.filter((c) => c.name === "t3_thread_wait").length;
    await Bun.sleep(200);
    expect(calls.filter((c) => c.name === "t3_thread_wait").length).toBe(waits);
    await pi.emit("session_shutdown", {}, ctx);
  });

  test.each([
    ["waits for that turn's task to end once T3 Code cancels it", false],
    ["names that turn's task when T3 Code refuses to cancel it too", true],
  ])("stop_agent whose cancel T3 Code refuses for an ended task while it answers a steer with a new turn %s", async (_, refuse) => {
    let release;
    const answered = new Promise((resolve) => (release = resolve));
    const cancelled = new Set();
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_send: async () => (await answered, reply({ threadId: "thread-1", taskId: "task-2", runId: "run-2", status: "starting", delivery: "started" })),
      t3_thread_wait: async ({ runId }) => {
        if (runId === "run-1") return (await waitFor(() => calls.some((c) => c.name === "t3_thread_send")), reply({ timedOut: false }));
        return (await Bun.sleep(20), reply({ timedOut: !cancelled.has("task-2") }));
      },
      task_status: ({ taskId }) => reply(taskId === "task-1" ? { status: "completed", summary: "the first reply" } : { status: "interrupted", summary: null }),
      task_cancel: ({ taskId }) => {
        if (taskId === "task-1") return (setTimeout(release, 20), failure("Task task-1 has already ended."));
        if (refuse) return failure("Child runtime mode full-access is broader than parent mode approval-required.");
        cancelled.add(taskId);
        return reply({ taskId, status: "cancel_requested" });
      },
    });
    const { pi, ctx } = setup({ ...t3Sheet, settings: { killGraceMs: 5000 } });
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const sending = pi.call("send_message", { to: "long", message: "more" }, ctx).catch((e) => e);
    await waitFor(() => calls.some((c) => c.name === "task_status"));
    await pi.call("stop_agent", { id: "long" }, ctx);
    expect(calls.filter((c) => c.name === "task_cancel").map((c) => c.args.taskId)).toEqual(["task-1", "task-2"]);
    expect(calls.filter((c) => c.name === "task_status").map((c) => c.args.taskId)).toEqual(refuse ? ["task-1"] : ["task-1", "task-2"]);
    expect(pi.entries.findLast((e) => e.data.status === "running").data.t3TaskId).toBe("task-2");
    expect(pi.entries.at(-1).data).toMatchObject({ status: "stopped" });
    expect(pi.entries.at(-1).data.finalText).toContain(refuse ? "T3 Code did not cancel task task-2, so thread thread-1 may still be running" : "(stopped before it replied)");
    await sending;
    expect(calls.filter((c) => c.name === "t3_thread_send").length).toBe(1);
  });

  test("an agent that ran as a local process resumes as one, even once the line is added and its session file is gone", async () => {
    const { calls } = fakeT3(completing());
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "local", prompt: "x" }, ctx);
    const { sessionDir } = pi.entries[0].data.agent;
    for (const name of readdirSync(sessionDir).filter((n) => n.endsWith(".jsonl"))) renameSync(join(sessionDir, name), join(sessionDir, `${name}.moved`));
    const resumed = await restore(w, pi.entries, "resume");
    writeSheet(join(w.agentDir, "pstack-models.md"), "pi agent host: t3\n");
    await resumed.call("send_message", { to: pi.entries[0].data.agent.id, message: "more" }, ctx);
    await w.until("invocation", 2);
    expect(calls).toEqual([]);
  });

  test("a restored T3 agent is left to its live launching pi, and once that pi is gone its task is cancelled and it reads as stopped", async () => {
    const { calls } = fakeT3({
      ...completing(),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
      t3_thread_wait: () => reply({ status: "interrupted", timedOut: false }),
    });
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "in t3", prompt: "x" }, ctx);
    const launcher = w.spawn("sleep", ["30"], { detached: true });
    const gone = w.spawn("sleep", ["0.1"]);
    await new Promise((resolve) => gone.on("exit", resolve));
    const asT3 = (parentPid) => [agentEntry(recordWith(pi.entries[0].data, { agent: { host: "t3", t3ThreadId: "thread-1" }, status: "running", host: "t3", t3TaskId: "task-1", pid: undefined, parentPid }))];

    const kept = await restore(w, asT3(launcher.pid));
    expect((await listAgents(kept, ctx))[0].status).toBe("running");
    expect(calls).toEqual([]);

    const resumed = await restore(w, asT3(gone.pid));
    await waitFor(async () => (await listAgents(resumed, ctx))[0].status === "stopped");
    expect(calls.map((c) => [c.name, c.args.taskId ?? c.args.threadId])).toEqual([["task_cancel", "task-1"], ["t3_thread_wait", "thread-1"]]);
  });

  test("a restored T3 agent whose launch T3 Code had not answered is found again by its request id and cancelled", async () => {
    const { calls } = fakeT3({
      delegate_task: () => reply(delegated),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
      t3_thread_wait: () => reply({ status: "interrupted", timedOut: false }),
    });
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "in t3", prompt: "x" }, ctx);
    const gone = w.spawn("sleep", ["0.1"]);
    await new Promise((resolve) => gone.on("exit", resolve));
    const record = recordWith(pi.entries[0].data, { agent: { host: "t3" }, status: "running", host: "t3", t3RequestId: "request-1", pid: undefined, parentPid: gone.pid });
    const resumed = await restore(w, [agentEntry(record)]);
    await waitFor(async () => (await listAgents(resumed, ctx))[0].status === "stopped");
    expect(calls.map((c) => [c.name, c.args.clientRequestId ?? c.args.taskId ?? c.args.threadId])).toEqual([
      ["delegate_task", "request-1"],
      ["task_cancel", "task-1"],
      ["t3_thread_wait", "thread-1"],
    ]);
    expect(calls[0].args.title).toBe("in t3");
  });

  test("a restored T3 agent whose task T3 Code has not cancelled stays unavailable, and the next look tries again", async () => {
    let refuse = true;
    const { calls } = fakeT3({
      task_cancel: () => (refuse ? failure("T3 Code is restarting.") : reply({ taskId: "task-1", status: "cancel_requested" })),
      t3_thread_wait: () => reply({ status: "interrupted", timedOut: false }),
    });
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "in t3", prompt: "x" }, ctx);
    const gone = w.spawn("sleep", ["0.1"]);
    await new Promise((resolve) => gone.on("exit", resolve));
    const record = recordWith(pi.entries[0].data, { agent: { host: "t3", t3ThreadId: "thread-1" }, status: "running", host: "t3", t3TaskId: "task-1", pid: undefined, parentPid: gone.pid });
    const resumed = await restore(w, [agentEntry(record)]);
    await waitFor(() => calls.some((c) => c.name === "task_cancel"));
    await Bun.sleep(50);
    const err = await resumed.call("send_message", { to: record.agent.id, message: "more" }, ctx).catch((e) => e);
    expect(err.message).toContain("T3 Code task task-1 has not been cancelled");
    refuse = false;
    await waitFor(async () => (await listAgents(resumed, ctx))[0].status === "stopped");
    expect(calls.filter((c) => c.name === "task_cancel").length).toBeGreaterThan(1);
  });

  test("cancelOrphan treats a refused cancel as done only when T3 Code reports the task ended", async () => {
    let status = "running";
    fakeT3({ task_cancel: () => failure("Child runtime mode full-access is broader than parent mode approval-required."), task_status: () => reply({ status, summary: null }) });
    expect(await cancelOrphan({ taskId: "task-1", threadId: "thread-1" })).toBe(false);
    status = "completed";
    expect(await cancelOrphan({ taskId: "task-1", threadId: "thread-1" })).toBe(true);
  });

  test("a restored T3 agent whose cancel T3 Code always refuses reads as stopped once its task has ended", async () => {
    let status = "running";
    const { calls } = fakeT3({
      task_cancel: () => failure("Child runtime mode full-access is broader than parent mode approval-required."),
      task_status: () => reply({ status, summary: null }),
    });
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "in t3", prompt: "x" }, ctx);
    const gone = w.spawn("sleep", ["0.1"]);
    await new Promise((resolve) => gone.on("exit", resolve));
    const record = recordWith(pi.entries[0].data, { agent: { host: "t3", t3ThreadId: "thread-1" }, status: "running", host: "t3", t3TaskId: "task-1", pid: undefined, parentPid: gone.pid });
    const resumed = await restore(w, [agentEntry(record)]);
    await waitFor(() => calls.some((c) => c.name === "task_status"));
    expect((await listAgents(resumed, ctx))[0].status).toBe("running");
    status = "completed";
    await waitFor(async () => (await listAgents(resumed, ctx))[0].status === "stopped");
  });

  test("stop_agent stops waiting after the kill grace when T3 Code accepts the cancel but the thread never settles", async () => {
    const { calls } = fakeT3({
      orchestrator_capabilities: capabilities,
      delegate_task: () => reply(delegated),
      t3_thread_wait: async () => (await Bun.sleep(20), reply({ timedOut: true })),
      task_cancel: () => reply({ taskId: "task-1", status: "cancel_requested" }),
    });
    const { pi, ctx } = setup({ ...t3Sheet, settings: { killGraceMs: 300 } });
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);
    await waitFor(() => calls.some((c) => c.name === "t3_thread_wait"));
    const started = Date.now();
    const stopped = JSON.parse(resultText(await pi.call("stop_agent", { id: "long" }, ctx)));
    expect(Date.now() - started).toBeLessThan(3000);
    expect(stopped.status).toBe("stopped");
    expect(pi.entries.at(-1).data.finalText).toContain("T3 Code had not settled thread thread-1 300 ms after the cancel of task task-1");
    const waits = calls.filter((c) => c.name === "t3_thread_wait").length;
    await Bun.sleep(200);
    expect(calls.filter((c) => c.name === "t3_thread_wait").length).toBe(waits);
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
