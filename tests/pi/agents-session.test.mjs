// The agent registry across a session's life: restore from persisted entries,
// shutdown, an abrupt parent exit, and the settle hold of a non-interactive run.
import { describe, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

import { agentEntry, alive, flag, listAgents, recordWith, restore, sleep, useWorld, waitFor, withEnv } from "./harness.mjs";

const setup = useWorld();

const exitOf = (proc) => new Promise((r) => proc.on("exit", r));

// A record's pid once another process has it: that one started at another time.
const reusedBy = (proc) => ({ pid: proc.pid, pidStart: "another time" });
// The start time as inspect() in agents.ts reads it: from /proc where it exists, else from ps.
const startOf = (pid) => {
  if (!fs.existsSync(`/proc/${pid}/stat`)) {
    const ps = childProcess.spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    return ps.stdout.trim();
  }
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
};

describe("registry", () => {
  test("list_agents survives a reload through the persisted entries", async () => {
    const { w, pi, ctx } = setup();
    const { details } = await pi.call("agent", { description: "remember me", prompt: "x", model: "haiku" }, ctx);

    const reloaded = await restore(w, pi.entries, "reload");
    const [listed] = await listAgents(reloaded, ctx);
    expect(listed).toMatchObject({
      id: details.agentId,
      description: "remember me",
      subagent_type: "general-purpose",
      model: "anthropic/fixture-haiku",
      status: "completed",
    });

    await reloaded.call("send_message", { to: details.agentId, message: "again" }, ctx);
    await waitFor(() => reloaded.messages.length === 1);
    const [first, second] = w.invocations();
    expect(flag(second, "--session-id")).toBe(flag(first, "--session-id"));
  });

  test("list_agents survives a reload on omo, whose getEntries returns a Promise", async () => {
    const { w, pi, ctx } = setup();
    const { details } = await pi.call("agent", { description: "remember me", prompt: "x", model: "haiku" }, ctx);

    const reloaded = await restore(w, pi.entries, "reload", { asyncEntries: true });
    expect(await listAgents(reloaded, ctx)).toMatchObject([{ id: details.agentId, status: "completed" }]);
  });

  test("a restored agent whose process outlived its parent is killed, and an unrelated pid is left alone", async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ spawn: "running" }, { sleep: 30000 }] } });
    await pi.call("agent", { description: "orphan", prompt: "x", run_in_background: true }, ctx);
    await w.until("grandchild");
    const stranger = w.spawn("sleep", ["30"], { detached: true });
    const entries = [...pi.entries, agentEntry(recordWith(pi.entries.at(-1).data, { agent: { id: "astranger" }, ...reusedBy(stranger) }))];

    const resumed = await restore(w, entries);
    await waitFor(() => w.log().every((r) => !alive(r.pid)));
    expect(alive(stranger.pid)).toBe(true);
    expect((await listAgents(resumed, ctx)).map((a) => a.status)).toEqual(["stopped", "stopped"]);
    expect(resumed.entries.map((e) => e.data.status)).toEqual(["stopped", "stopped"]);
  });

  test("a restored record whose pid now leads a dead-leader group of another process is left alone", async () => {
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "sound", prompt: "x" }, ctx);
    const leader = w.spawn("sh", ["-c", "sleep 300 & exec sleep 0.1"], { detached: true });
    const parent = w.spawn("sleep", ["0.1"]);
    await Promise.all([exitOf(leader), exitOf(parent)]);
    const member = await new Promise((r) => {
      let out = "";
      const p = w.spawn("pgrep", ["-g", String(leader.pid)], { stdio: ["ignore", "pipe", "ignore"] });
      p.stdout.on("data", (d) => (out += d));
      p.on("exit", () => r(Number(out.trim().split("\n")[0])));
    });
    expect(alive(member)).toBe(true);
    const entries = [...pi.entries, agentEntry(recordWith(pi.entries.at(0).data, { agent: { id: "agroup" }, status: "running", pid: leader.pid, parentPid: parent.pid }))];

    await restore(w, entries);
    await sleep(2 * w.settings.killGraceMs);
    expect(alive(member)).toBe(true);
  });

  test("a persisted record that does not match the schema is dropped at restore, and the rest load", async () => {
    const { w, pi, ctx } = setup();
    const { details } = await pi.call("agent", { description: "sound", prompt: "x" }, ctx);
    const bad = [
      { agent: { id: "anoparent" }, status: "running", pid: 1 },
      { agent: { id: 7 }, status: "completed" },
      recordWith(pi.entries.at(-1).data, { agent: { id: "abadstatus" }, status: "done" }),
      recordWith(pi.entries.at(-1).data, { agent: { id: "anoexit" }, exitCode: "0" }),
      recordWith(pi.entries.at(-1).data, { agent: { id: "anosession", sessionId: "" } }),
      // The shape before identity moved under `agent`.
      (({ agent, ...state }) => ({ ...agent, ...state, id: "aflat" }))(pi.entries.at(-1).data),
      "garbage",
      null,
    ];

    const resumed = await restore(w, [...pi.entries, ...bad.map(agentEntry)]);
    expect((await listAgents(resumed, ctx)).map((a) => a.id)).toEqual([details.agentId]);
    expect(resumed.entries).toEqual([]);
  });

  // The other pi: a second process that starts a background agent and prints
  // the entries a pi process opening the same session would read.
  async function otherPi(options = {}) {
    const { w, ctx } = setup({ script: { default: [{ spawn: "running" }, { sleep: 30000 }] }, ...options });
    const host = w.spawn(process.execPath, [join(import.meta.dir, "host.mjs"), JSON.stringify(w.settings), "stay"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let printed = "";
    host.stdout.on("data", (d) => (printed += d));
    await w.until("grandchild");
    await waitFor(() => printed.includes("\n"));
    return { w, ctx, host, entries: JSON.parse(printed) };
  }

  test("an orphan cannot resume its session while its process awaits SIGKILL", async () => {
    const { w, ctx, host, entries } = await otherPi({ script: { byPrompt: {
      x: [{ ignoreSigterm: true }, { spawn: "running" }, { sleep: 30000 }],
      again: [{ reply: "resumed" }],
    } } });
    const [first] = w.invocations();
    const exited = exitOf(host);
    host.kill("SIGKILL");
    await exited;
    const resumed = await restore(w, entries);
    const id = entries[0].data.agent.id;

    expect(alive(first.pid)).toBe(true);
    expect((await listAgents(resumed, ctx))[0].status).toBe("running");
    await expect(resumed.call("send_message", { to: id, message: "again" }, ctx)).rejects.toThrow(/process.*has not exited/);
    expect(w.invocations()).toHaveLength(1);
    await waitFor(() => !alive(first.pid));
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");

    await resumed.call("send_message", { to: id, message: "again" }, ctx);
    await waitFor(() => resumed.messages.length === 1);
    const second = w.invocations()[1];
    expect(flag(second, "--session-id")).toBe(flag(first, "--session-id"));
    expect(second.cwd).toBe(first.cwd);
    expect(alive(first.pid)).toBe(false);
  });

  test("a reap that ends after the session is replaced writes nothing to it, and the next look records the agent stopped", async () => {
    const { w, ctx, host, entries } = await otherPi();
    const [first] = w.invocations();
    const exited = exitOf(host);
    host.kill("SIGKILL");
    await exited;
    const resumed = await restore(w, entries);
    const appendEntry = resumed.api.appendEntry;
    resumed.api.appendEntry = () => {
      throw new Error("This extension ctx is stale after session replacement or reload.");
    };
    await waitFor(() => !alive(first.pid));
    await sleep(2 * w.settings.killGraceMs);
    resumed.api.appendEntry = appendEntry;
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
    expect(resumed.entries.map((e) => e.data.status)).toEqual(["stopped"]);
  });

  test("an orphan without recorded process identity cannot resume or be signalled until it exits", async () => {
    const { w, ctx, host, entries } = await otherPi();
    const [first] = w.invocations();
    delete entries[0].data.pidStart;
    const exited = exitOf(host);
    host.kill("SIGKILL");
    await exited;
    const resumed = await restore(w, entries);
    const id = entries[0].data.agent.id;

    expect((await listAgents(resumed, ctx))[0].status).toBe("running");
    for (const [tool, params] of [
      ["send_message", { to: id, message: "again" }],
      ["stop_agent", { id }],
    ]) await expect(resumed.call(tool, params, ctx)).rejects.toThrow(/process.*has not exited/);
    await sleep(2 * w.settings.killGraceMs);
    expect(alive(first.pid)).toBe(true);
    expect(w.invocations()).toHaveLength(1);

    process.kill(-first.pid, "SIGTERM");
    await waitFor(() => !alive(first.pid));
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
    await resumed.call("send_message", { to: id, message: "again" }, ctx);
    await w.until("invocation", 2);
    expect(flag(w.invocations()[1], "--session-id")).toBe(flag(first, "--session-id"));
    await resumed.emit("session_shutdown", {}, ctx);
  });

  for (const failure of ["restore", "escalation"]) test(`an orphan recovers from failed inspection at ${failure}, and resumes only after exit`, async () => {
    const { w, ctx, host, entries } = await otherPi({ script: { byPrompt: {
      x: [{ ignoreSigterm: true }, { spawn: "running" }, { sleep: 30000 }],
      again: [{ reply: "resumed" }],
    } } });
    const [first] = w.invocations();
    expect(entries[0].data.pidStart).toBeString();
    const id = entries[0].data.agent.id;
    const exited = exitOf(host);
    host.kill("SIGKILL");
    await exited;
    let resumed;
    if (failure === "escalation") {
      resumed = await restore(w, entries);
      await w.until("sigterm-ignored");
    }

    // Fail both process-inspection APIs while leaving the real child running.
    const readFile = fs.readFileSync;
    const spawn = childProcess.spawnSync;
    const proc = spyOn(fs, "readFileSync").mockImplementation((path, ...args) => {
      if (path === `/proc/${first.pid}/stat`) throw Object.assign(new Error("inspection unavailable"), { code: "EACCES" });
      return readFile(path, ...args);
    });
    const ps = spyOn(childProcess, "spawnSync").mockImplementation((command, args, ...options) =>
      command === "ps" && args.includes(String(first.pid)) ? { status: 1, stdout: "" } : spawn(command, args, ...options),
    );
    try {
      if (failure === "restore") resumed = await restore(w, entries);
      else await sleep(2 * w.settings.killGraceMs);
      expect((await listAgents(resumed, ctx))[0].status).toBe("running");
      await expect(resumed.call("send_message", { to: id, message: "again" }, ctx)).rejects.toThrow(/process.*has not exited/);
      expect(alive(first.pid)).toBe(true);
    } finally {
      proc.mockRestore();
      ps.mockRestore();
    }

    expect((await listAgents(resumed, ctx))[0].status).toBe("running");
    await expect(resumed.call("stop_agent", { id }, ctx)).rejects.toThrow(/process.*has not exited/);
    await expect(resumed.call("send_message", { to: id, message: "again" }, ctx)).rejects.toThrow(/process.*has not exited/);
    expect(w.invocations()).toHaveLength(1);
    await waitFor(() => !alive(first.pid));
    expect(w.logged("sigterm-ignored")).toHaveLength(failure === "restore" ? 1 : 2);
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");

    await resumed.call("send_message", { to: id, message: "again" }, ctx);
    await waitFor(() => resumed.messages.length === 1);
    expect(flag(w.invocations()[1], "--session-id")).toBe(flag(first, "--session-id"));
  });

  for (const [what, edit, env, status] of [
    ["is left running, untouched", (data) => data, {}, "running"],
    ["is left running on a record an earlier version wrote, which has no start time", ({ pidStart, ...data }) => data, {}, "running"],
    ["is left running when ps cannot be run", (data) => data, { PATH: "/nonexistent" }, "running"],
    ["is stopped, and that process left alone, when it started at another time than the record's", (data) => ({ ...data, pidStart: "another time" }), {}, "stopped"],
  ]) {
    test(`a restored agent whose process is a child of the live pi process that launched it ${what}`, async () => {
      const { w, ctx, entries } = await otherPi();
      const path = process.env.PATH;
      Object.assign(process.env, env);
      const resumed = await restore(w, entries.map((e) => agentEntry(edit(e.data)))).finally(() => (process.env.PATH = path));
      await sleep(500);
      expect(alive(w.invocations()[0].pid)).toBe(true);
      expect((await listAgents(resumed, ctx))[0].status).toBe(status);
      expect(resumed.entries.map((e) => e.data.status)).toEqual(status === "running" ? [] : [status]);
    });
  }

  test("a restored agent whose launching pi process was killed is stopped, and its process and the command it ran are ended", async () => {
    const { w, ctx, host, entries } = await otherPi();
    const exited = exitOf(host);
    host.kill("SIGKILL");
    await exited;
    expect(alive(w.invocations()[0].pid)).toBe(true);

    const resumed = await restore(w, entries);
    await waitFor(() => w.log().every((r) => !alive(r.pid)));
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
  });

  test("a restored agent whose recorded launcher pid now belongs to another live process is stopped, and its process is ended", async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ sleep: 30000 }] } });
    await pi.call("agent", { description: "theirs", prompt: "x", run_in_background: true }, ctx);
    await w.until("invocation");
    const reusedParent = w.spawn("sleep", ["30"], { detached: true });

    const resumed = await restore(w, pi.entries.map((e) => agentEntry(recordWith(e.data, { parentPid: reusedParent.pid }))));
    await waitFor(() => !alive(w.invocations()[0].pid));
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
    expect(alive(reusedParent.pid)).toBe(true);
  });

  for (const host of ["hc", "orca", "rex"]) test(`a restored ${host} agent is left to its live launching pi, and once that pi is gone its terminal's program is ended`, async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ sleep: 30000 }] } });
    await pi.call("agent", { description: "terminal", prompt: "x", run_in_background: true }, ctx);
    await w.until("invocation");
    const program = w.invocations()[0].pid;
    const launcher = w.spawn("sleep", ["30"], { detached: true });
    const gone = w.spawn("sleep", ["0.1"]);
    await exitOf(gone);
    const hosted = (parentPid, parentStart) => pi.entries.map((e) => agentEntry(recordWith(e.data, { host, parentPid, parentStart })));

    const kept = await restore(w, hosted(launcher.pid, startOf(launcher.pid)));
    await sleep(2 * w.settings.killGraceMs);
    expect(alive(program)).toBe(true);
    expect((await listAgents(kept, ctx))[0].status).toBe("running");

    const resumed = await restore(w, hosted(gone.pid));
    await waitFor(() => !alive(program));
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
  });

  for (const host of ["hc", "orca", "rex"]) test(`a restored ${host} agent whose launching pi's pid now belongs to another process is stopped, and its terminal's program is ended`, async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ sleep: 30000 }] } });
    await pi.call("agent", { description: "terminal", prompt: "x", run_in_background: true }, ctx);
    await w.until("invocation");
    const program = w.invocations()[0].pid;
    const stranger = w.spawn("sleep", ["30"], { detached: true });

    const resumed = await restore(w, pi.entries.map((e) => agentEntry(recordWith(e.data, { host, parentPid: stranger.pid }))));
    await waitFor(() => !alive(program));
    expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
    expect(alive(stranger.pid)).toBe(true);
  });

  for (const host of ["hc", "orca", "rex"]) test(`a restored ${host} agent is left running when only its launching pi cannot be inspected`, async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ sleep: 30000 }] } });
    await pi.call("agent", { description: "terminal", prompt: "x", run_in_background: true }, ctx);
    await w.until("invocation");
    const program = w.invocations()[0].pid;
    const launcher = w.spawn("sleep", ["30"], { detached: true });
    const entries = pi.entries.map((e) => agentEntry(recordWith(e.data, { host, parentPid: launcher.pid, parentStart: startOf(launcher.pid) })));

    const readFile = fs.readFileSync;
    const spawn = childProcess.spawnSync;
    const proc = spyOn(fs, "readFileSync").mockImplementation((path, ...args) => {
      if (path === `/proc/${launcher.pid}/stat`) throw Object.assign(new Error("inspection unavailable"), { code: "EACCES" });
      return readFile(path, ...args);
    });
    const ps = spyOn(childProcess, "spawnSync").mockImplementation((command, args, ...options) =>
      command === "ps" && args.includes(String(launcher.pid)) ? { status: 1, stdout: "" } : spawn(command, args, ...options),
    );
    try {
      const resumed = await restore(w, entries);
      await sleep(2 * w.settings.killGraceMs);
      expect(alive(program)).toBe(true);
      expect((await listAgents(resumed, ctx))[0].status).toBe("running");
    } finally {
      proc.mockRestore();
      ps.mockRestore();
    }
  });

  // The fake hc fails every call but `get`, which names the pid in the terminal's
  // pid file, fails without one, or never answers once a hang file exists.
  for (const [what, get] of [
    ["is found by its terminal name, and its program is ended", "names it"],
    ["is stopped, and nothing is signalled, when hc names no terminal", "fails"],
    ["is stopped, and nothing is signalled, when hc does not answer", "hangs"],
  ]) {
    test(`a restored hc agent whose launching pi died before hc reported its terminal's pid ${what}`, async () => {
      const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n" });
      const bin = join(w.cwd, "..", "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(
        join(bin, "hc"),
        `#!/bin/sh\n[ "$1" = get ] || exit 1\n[ -f "${bin}/hang" ] && exec sleep 30\n[ -f "${bin}/$3.pid" ] || exit 1\nprintf '{"pid":%s,"status":null,"turn":0}\\n' "$(cat "${bin}/$3.pid")"\n`,
        { mode: 0o755 },
      );
      const env = { PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: "t-test" };
      await withEnv(env, () => pi.call("agent", { description: "terminal", prompt: "x" }, ctx));
      const [launched] = pi.entries;
      expect(launched.data).toMatchObject({ status: "running", host: "hc" });
      expect(launched.data.pid).toBeUndefined();
      const program = w.spawn("sleep", ["30"], { detached: true });
      if (get === "names it") fs.writeFileSync(join(bin, `${launched.data.agent.id}.pid`), String(program.pid));
      if (get === "hangs") fs.writeFileSync(join(bin, "hang"), "");

      const started = Date.now();
      const resumed = await withEnv(env, () => restore(w, [launched]));
      expect(Date.now() - started).toBeLessThan(10_000);
      if (get === "names it") await waitFor(() => !alive(program.pid));
      else await sleep(2 * w.settings.killGraceMs);
      expect(alive(program.pid)).toBe(get !== "names it");
      expect((await listAgents(resumed, ctx))[0].status).toBe("stopped");
    }, 15_000);
  }

  test("send_message and stop_agent refuse an agent another live pi process is running, naming that process", async () => {
    const { w, ctx, host: liveParent, entries } = await otherPi();
    const id = entries[0].data.agent.id;

    const resumed = await restore(w, entries);
    const sent = await resumed.call("send_message", { to: id, message: "more" }, ctx).catch((e) => e);
    const stopped = await resumed.call("stop_agent", { id }, ctx).catch((e) => e);
    for (const err of [sent, stopped]) {
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain(String(liveParent.pid));
    }
    expect(w.invocations()).toHaveLength(1);
    expect(alive(w.invocations()[0].pid)).toBe(true);
  });

  test("a restored record whose own process is gone, or whose pid now belongs to another process, is stopped though the pid recorded as its launching pi is alive", async () => {
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "sound", prompt: "x" }, ctx);
    const reusedParent = w.spawn("sleep", ["300"], { detached: true });
    const stranger = w.spawn("sleep", ["300"], { detached: true });
    const gone = w.spawn("sleep", ["0.1"]);
    await exitOf(gone);
    const entries = Object.entries({ agone: { pid: gone.pid }, areused: reusedBy(stranger) }).map(([id, process]) =>
      agentEntry(recordWith(pi.entries.at(0).data, { agent: { id }, status: "running", ...process, parentPid: reusedParent.pid })),
    );

    const resumed = await restore(w, entries);
    expect((await listAgents(resumed, ctx)).map((a) => [a.id, a.status])).toEqual([["agone", "stopped"], ["areused", "stopped"]]);
    expect(resumed.entries.map((e) => e.data.status)).toEqual(["stopped", "stopped"]);
    expect((await resumed.call("stop_agent", { id: "agone" }, ctx)).details).toEqual({ agentId: "agone", status: "stopped" });
    await sleep(2 * w.settings.killGraceMs);
    expect([reusedParent.pid, stranger.pid].map(alive)).toEqual([true, true]);
  });

  test("session_shutdown stops every running agent without a notice, and a second shutdown is a no-op", async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ spawn: "running" }, { sleep: 30000 }] } });
    await pi.call("agent", { description: "one", prompt: "x", run_in_background: true }, ctx);
    await pi.call("agent", { description: "two", prompt: "x", run_in_background: true }, ctx);
    await w.until("grandchild", 2);

    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
    for (const inv of w.invocations()) expect(alive(inv.pid)).toBe(false);
    // A child kills its running command as it exits and does not wait for it.
    await waitFor(() => w.logged("grandchild").every((r) => !alive(r.pid)));
    expect((await listAgents(pi, ctx)).map((a) => a.status)).toEqual(["stopped", "stopped"]);
    expect(pi.messages).toEqual([]);

    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
    expect(pi.messages).toEqual([]);
  });

  for (const how of ["exit", "SIGINT"]) {
    test(`a print-mode parent that ends by ${how} takes its running agents with it`, async () => {
      const { w } = setup({ script: { default: [{ spawn: "running" }, { sleep: 30000 }] } });
      const host = w.spawn(process.execPath, [join(import.meta.dir, "host.mjs"), JSON.stringify(w.settings), how], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const exited = exitOf(host);
      await w.until("grandchild");
      if (how === "SIGINT") host.kill("SIGINT");
      await exited;
      await waitFor(() => w.log().every((r) => !alive(r.pid)));
      expect(w.log().length).toBeGreaterThan(1);
    });
  }
});

// Plays Pi's settle loop: a follow-up queued during agent_before_settle starts
// another turn, and a settle that queues nothing ends the run.
async function settleLoop(pi, ctx) {
  const turns = [];
  for (let i = 0; i < 5; i++) {
    const before = pi.messages.length;
    await pi.emit("agent_before_settle", { entries: [], continue: false, outcome: "completed" }, ctx);
    const queued = pi.messages.slice(before);
    if (!queued.length) return turns;
    turns.push(queued);
  }
  throw new Error("settle never ended");
}

describe("non-interactive settle", () => {
  for (const mode of ["json", "print"]) {
    test(`in ${mode} mode the run settles only after every background agent's notice has run as a turn`, async () => {
      const { pi, ctx } = setup({
        script: { byPrompt: { fast: [{ sleep: 150 }, { reply: "fast done" }], slow: [{ sleep: 700 }, { reply: "slow done" }] } },
        ctx: { mode },
      });
      const fast = (await pi.call("agent", { description: "fast", prompt: "fast", run_in_background: true }, ctx)).details.agentId;
      const slow = (await pi.call("agent", { description: "slow", prompt: "slow", run_in_background: true }, ctx)).details.agentId;

      const turns = await settleLoop(pi, ctx);

      expect(turns.map((t) => t.map(({ message }) => message.details.agentId))).toEqual([[fast], [slow]]);
      for (const [{ message, options }] of turns) {
        expect(message.customType).toBe("pstack-agent");
        expect(options).toEqual({ triggerTurn: true, deliverAs: "steer" });
      }
      expect(turns[1][0].message.content).toContain("slow done");
      expect((await listAgents(pi, ctx)).map((a) => a.status)).toEqual(["completed", "completed"]);
    });
  }

  for (const mode of ["tui", "rpc"]) {
    test(`in ${mode} mode the main session's settle does not wait for a running agent`, async () => {
      const { pi, ctx } = setup({ script: { default: [{ sleep: 5000 }] }, ctx: { mode } });
      await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);

      expect(await settleLoop(pi, ctx)).toEqual([]);
      expect((await listAgents(pi, ctx))[0].status).toBe("running");
    });
  }

  test("a child agent (rpc, depth 1) holds its settle for its own background agents, since its parent closes stdin once it settles", async () => {
    const { pi, ctx } = setup({ script: { default: [{ sleep: 150 }, { reply: "grandchild done" }] }, settings: { depth: 1 }, ctx: { mode: "rpc" } });
    await pi.call("agent", { description: "g", prompt: "x", run_in_background: true }, ctx);
    const turns = await settleLoop(pi, ctx);
    expect(turns).toHaveLength(1);
    expect(turns[0][0].message.content).toContain("grandchild done");
  });

  test("a message from the parent ends a child's settle hold while its background agent still runs", async () => {
    let pending = false;
    const { pi, ctx } = setup({ script: { default: [{ sleep: 5000 }] }, settings: { depth: 1 }, ctx: { mode: "rpc", pending: () => pending } });
    await pi.call("agent", { description: "long", prompt: "x", run_in_background: true }, ctx);

    let released = false;
    const hold = pi.emit("agent_before_settle", { entries: [], continue: false, outcome: "completed" }, ctx).then(() => (released = true));
    await sleep(300);
    expect(released).toBe(false);
    pending = true;
    await hold;
    expect((await listAgents(pi, ctx))[0].status).toBe("running");
  });
});
