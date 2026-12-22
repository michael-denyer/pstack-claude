// Agents on T3 Code, driven through the agent tools against a fake T3 Code server.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";

import { cancelOrphan } from "../../plugins/pstack/pi/t3-child.ts";
import { writeSheet } from "../session-hook-sheets.mjs";
import { capabilities, completing, delegated, failure, reply, T3_ENV, useFakeT3 } from "./fake-t3.mjs";
import { agentBody, agentEntry, flag, gitRepo, listAgents, recordWith, restore, resultText, useWorld, waitFor } from "./harness.mjs";

const fakeT3 = useFakeT3();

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
