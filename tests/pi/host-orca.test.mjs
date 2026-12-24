// Agents in Orca tabs, driven through the agent tools against a fake Orca CLI.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { SETTLE_POLL_MS } from "../../plugins/pstack/pi/tab-child.ts";
import { entriesIn, fakeCtx, flag, gitRepo, listAgents, readEntries, restore, resultText, useWorld, waitFor, withEnv } from "./harness.mjs";

const setup = useWorld();

describe("pi agent host: orca", () => {
  const fakeOrca = fileURLToPath(new URL("./fake-orca.mjs", import.meta.url));
  const interactivePi = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
  const sheet = "pi agent host: orca\n";
  const tabPi = { pi: { command: interactivePi, args: [] } };
  const inOrca = (w) => ({ ORCA_TERMINAL_HANDLE: "term_parent", ORCA_CLI_COMMAND: fakeOrca, ORCA_WORKTREE_ID: "repo::/path", FAKE_HOST_DIR: w.agentDir, HC_TERMINAL_ID: undefined });
  const outsideOrca = (w) => ({ ...inOrca(w), ORCA_TERMINAL_HANDLE: undefined, ORCA_STRUCTURED_SESSION: undefined });
  const orcaCalls = (w) => entriesIn(w.agentDir, "calls.jsonl");
  const modes = (w) => w.invocations().map((inv) => flag(inv, "--mode"));
  const callsOf = (w, command) => orcaCalls(w).filter((argv) => argv.slice(0, 2).join(" ") === command);
  const worktreeFlags = (w) => callsOf(w, "terminal create").map((argv) => argv.find((a) => a.startsWith("--worktree=")));
  const created = (w) => entriesIn(w.agentDir, "worktrees.jsonl");
  const tabs = (w) => entriesIn(w.agentDir, "pi.jsonl");
  const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
  const script = (w, value) => writeFileSync(join(w.agentDir, "script.json"), JSON.stringify(value));
  const workspaceOf = (w, id) => join(w.agentDir, "workspaces", `agent-${id}`);

  test("Orca keeps the tab open while an extension holds settlement", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    script(w, { holdBeforeSettle: true, pollMs: SETTLE_POLL_MS });
    const result = await withEnv(inOrca(w), () => pi.call("agent", { description: "held", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply after the hold");
  }, 10_000);

  test("an agent runs as an interactive pi in an Orca terminal, and its record names the host and the pid", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    const result = await withEnv(inOrca(w), () => pi.call("agent", { description: "watch me", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply to hello");
    const [child] = readEntries(join(w.agentDir, "pi.jsonl"));
    expect(child.argv).toContain("--no-approve");
    expect(child.argv).not.toContain("--mode");
    expect(orcaCalls(w)[0]).toEqual(expect.arrayContaining(["--worktree=id:repo::/path", `--title=watch me (${pi.entries[0].data.agent.id})`]));
    expect(pi.entries.map((e) => [e.data.status, e.data.host, e.data.pid])).toContainEqual(["running", "orca", child.pid]);
    expect(pi.entries.at(-1).data.status).toBe("completed");
  });

  test("an orca agent whose first launch Orca refuses ends failed with its host kept, and a message opens a tab", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ fail: { "terminal create": "selector_not_found: no such worktree" } }));
    await withEnv(inOrca(w), async () => {
      const failed = await pi.call("agent", { description: "o", prompt: "x" }, ctx);
      expect(failed.details.status).toBe("failed");
      expect(resultText(failed)).toContain("no such worktree");
      const { id, host } = pi.entries.at(-1).data.agent;
      expect(host).toBe("orca");
      writeFileSync(join(w.agentDir, "script.json"), "{}");
      await pi.call("send_message", { to: id, message: "again" }, ctx);
      await waitFor(() => pi.entries.at(-1).data.status === "completed");
    });
    expect(w.invocations()).toEqual([]);
    expect(orcaCalls(w).filter((argv) => argv[1] === "create")).toHaveLength(2);
  });

  test("a message Orca types but answers too late is an error, and the agent does not get it a second time", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: { ...tabPi, hostCallMs: 1_000 } });
    script(w, { awaitSteer: true, pollMs: SETTLE_POLL_MS, slow: { "terminal send": 5_000 } });
    await withEnv(inOrca(w), async () => {
      await pi.call("agent", { description: "tagger", prompt: "start", run_in_background: true }, ctx);
      await waitFor(() => tabs(w).length === 1);
      const { id } = pi.entries.at(-1).data.agent;
      await expect(pi.call("send_message", { to: id, message: "push the tag" }, ctx)).rejects.toThrow("orca terminal send did not answer within 1 s; the message may be in the agent's Orca tab, so pstack does not send it again");
      await waitFor(() => pi.entries.at(-1).data.status === "completed");
    });
    expect(pi.entries.at(-1).data.finalText).toBe("steered: push the tag");
    expect(callsOf(w, "terminal create")).toHaveLength(1);
    expect(callsOf(w, "terminal send")).toHaveLength(1);
  }, 15_000);

  test("without a workspace id, as in a structured worker, the tab opens in the worktree at the session's cwd, and a worktree agent's workspace is its child", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    gitRepo(w.cwd);
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    await withEnv(env, () => pi.call("agent", { description: "worker", prompt: "x" }, ctx));
    await withEnv(env, () => pi.call("agent", { description: "own tree", prompt: "x", isolation: "worktree" }, ctx));
    expect(created(w)[0].argv).toContain(`--parent-worktree=path:${w.cwd}`);
    expect(worktreeFlags(w)).toEqual([`--worktree=path:${w.cwd}`, `--worktree=id:repo-1::${pi.entries.at(-1).data.agent.cwd}`]);
  });

  test("without a workspace id, a session started in a subdirectory opens the tab in the worktree at the repo's top level", async () => {
    const { w, pi } = setup({ sheet, settings: tabPi });
    gitRepo(w.cwd);
    const sub = join(w.cwd, "sub");
    mkdirSync(sub);
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    await withEnv(env, () => pi.call("agent", { description: "sub", prompt: "x" }, fakeCtx({ cwd: sub })));
    expect(worktreeFlags(w)).toEqual([`--worktree=path:${w.cwd}`]);
  });

  test("in Orca's chat panel, which sets no terminal handle and no workspace id, the tab opens in the worktree at the session's cwd", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    const env = { ...outsideOrca(w), ORCA_STRUCTURED_SESSION: "1", ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    const result = await withEnv(env, () => pi.call("agent", { description: "chat", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply to hello");
    expect(w.invocations()).toEqual([]);
    expect(orcaCalls(w)[0]).toEqual(["worktree", "show", `--worktree=path:${w.cwd}`, "--json"]);
    expect(orcaCalls(w).filter((argv) => argv[1] === "create").map((argv) => argv.find((a) => a.startsWith("--worktree=")))).toEqual([`--worktree=path:${w.cwd}`]);
  });

  test("without a workspace id, a session in a directory Orca has not registered runs its agents and their messages as RPC children", async () => {
    const { w, pi, ctx } = setup({ sheet });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ unregistered: [`path:${w.cwd}`] }));
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    await withEnv(env, async () => {
      const result = await pi.call("agent", { description: "unregistered", prompt: "x" }, ctx);
      expect(result.details.status).toBe("completed");
      const { agent } = pi.entries.at(-1).data;
      expect(agent.host).toBe("rpc");
      await pi.call("send_message", { to: agent.id, message: "more" }, ctx);
      await w.until("invocation", 2);
    });
    expect(modes(w)).toEqual(["rpc", "rpc"]);
    expect(pi.entries.map((e) => e.data.host)).not.toContain("orca");
    expect(orcaCalls(w)).toEqual([["worktree", "show", `--worktree=path:${w.cwd}`, "--json"]]);
  });

  test("without a workspace id, a worktree agent in a directory Orca has not registered runs as an RPC child in a worktree the extension makes", async () => {
    const { w, pi, ctx } = setup({ sheet });
    gitRepo(w.cwd);
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ unregistered: [`path:${w.cwd}`] }));
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    const result = await withEnv(env, () => pi.call("agent", { description: "unregistered tree", prompt: "x", isolation: "worktree" }, ctx));
    expect(result.details.status).toBe("completed");
    const { agent } = pi.entries.at(-1).data;
    expect(agent).toMatchObject({ host: "rpc", cwd: agent.worktree.path });
    expect(agent.hostWorktree).toBeUndefined();
    expect(w.invocations()[0].cwd).toBe(agent.worktree.path);
    expect(orcaCalls(w)).toEqual([["worktree", "show", `--worktree=path:${w.cwd}`, "--json"]]);
  });

  test.each([
    ["missing, as on macOS with no orca on PATH", "no-such-orca"],
    ["on a path that runs through a file", "a-file/orca"],
  ])("without a workspace id and with the Orca CLI %s, agents run as RPC children", async (_, cli) => {
    const { w, pi, ctx } = setup({ sheet });
    writeFileSync(join(w.cwd, "..", "a-file"), "");
    const env = { ...outsideOrca(w), ORCA_STRUCTURED_SESSION: "1", ORCA_CLI_COMMAND: join(w.cwd, "..", cli), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    const result = await withEnv(env, () => pi.call("agent", { description: "no cli", prompt: "x" }, ctx));
    expect(result.details.status).toBe("completed");
    expect(pi.entries.at(-1).data.agent.host).toBe("rpc");
    expect(modes(w)).toEqual(["rpc"]);
  });

  test("an Orca CLI path that runs through a file fails an agent only Orca can run, with an error that names the path", async () => {
    const { w, pi, ctx } = setup({ sheet });
    const file = join(w.cwd, "..", "a-file");
    writeFileSync(file, "");
    const result = await withEnv({ ...inOrca(w), ORCA_CLI_COMMAND: join(file, "orca") }, () => pi.call("agent", { description: "no cli", prompt: "x" }, ctx));
    expect(result.details.status).toBe("failed");
    expect(resultText(result)).toContain(`cannot start ${join(file, "orca")}: not a directory (ENOTDIR)`);
  });

  test("without a workspace id, a worktree show that Orca does not answer in time leaves the agent an RPC child, and Pi's event loop runs while it waits", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: { hostCallMs: 1_000 } });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ delay: { "worktree show": 10_000 } }));
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 20);
    const started = Date.now();
    const result = await withEnv(env, () => pi.call("agent", { description: "silent", prompt: "x" }, ctx)).finally(() => clearInterval(ticker));
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(ticks).toBeGreaterThan(15);
    expect(result.details.status).toBe("completed");
    expect(pi.entries.at(-1).data.agent.host).toBe("rpc");
    expect(modes(w)).toEqual(["rpc"]);
  }, 10_000);

  test("a foreground agent call aborted while worktree show waits ends stopped", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: { hostCallMs: 1_000 } });
    script(w, { delay: { "worktree show": 10_000 } });
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await withEnv(env, () => pi.call("agent", { description: "aborted", prompt: "x" }, ctx, controller.signal));
    expect(result.details.status).toBe("stopped");
  }, 10_000);

  test("outside an Orca terminal, the orca line leaves the child on rpc", async () => {
    const { w, pi, ctx } = setup({ sheet });
    await withEnv(outsideOrca(w), () => pi.call("agent", { description: "o", prompt: "x" }, ctx));
    expect(modes(w)).toEqual(["rpc"]);
    expect(orcaCalls(w)).toEqual([]);
  });

  test("with both lines in an hc terminal inside Orca, hc wins", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\npi agent host: orca\n" });
    const bin = join(w.cwd, "..", "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await withEnv({ ...inOrca(w), PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: "t-test" }, () => pi.call("agent", { description: "both", prompt: "x" }, ctx));
    expect(pi.entries[0].data).toMatchObject({ status: "running", host: "hc" });
    expect(orcaCalls(w)).toEqual([]);
  });

  test("t3 wins over orca, for a read-only agent, a worktree agent, and one at the depth limit too", async () => {
    const both = "pi agent host: t3\npi agent host: orca\n";
    for (const [depth, params] of [[0, {}], [0, { readonly: true }], [0, { isolation: "worktree", readonly: true }], [2, {}]]) {
      const { w, pi, ctx } = setup({ sheet: both, settings: { ...tabPi, depth } });
      gitRepo(w.cwd);
      await withEnv({ ...inOrca(w), T3_MCP_URL: "http://127.0.0.1:1/mcp", T3_MCP_BEARER_TOKEN: "tok" }, () => pi.call("agent", { description: "t3", prompt: "x", ...params }, ctx).catch(() => undefined));
      expect(pi.entries[0].data.agent).toMatchObject({ host: "t3", cwd: w.cwd });
      expect(pi.entries[0].data.agent.worktree).toBeUndefined();
      expect(orcaCalls(w)).toEqual([]);
      expect(existsSync(join(w.cwd, ".claude"))).toBe(false);
    }
  });

  test("a worktree agent gets a workspace Orca makes from the parent's commit, a child of the session's workspace, and runs in a tab there", async () => {
    const { w, pi } = setup({ sheet, settings: tabPi });
    const run = gitRepo(w.cwd);
    const sub = join(w.cwd, "sub");
    mkdirSync(sub);
    const ctx = fakeCtx({ cwd: sub });
    const head = run("rev-parse", "HEAD");
    const result = await withEnv(inOrca(w), () => pi.call("agent", { description: "own tree", prompt: "x", isolation: "worktree" }, ctx));
    const { agent } = pi.entries.at(-1).data;
    const path = workspaceOf(w, agent.id);
    expect(created(w)).toEqual([{ argv: ["worktree", "create", `--name=agent-${agent.id}`, "--parent-worktree=id:repo::/path", `--base-branch=${head}`, "--json"], cwd: sub }]);
    expect(worktreeFlags(w)).toEqual([`--worktree=id:repo-1::${path}`]);
    expect(tabs(w)[0].cwd).toBe(path);
    expect(git(path, "rev-parse", "HEAD")).toBe(head);
    expect(agent).toMatchObject({ host: "orca", cwd: path, hostWorktree: { id: `repo-1::${path}`, path, branch: `agent-${agent.id}` } });
    expect(agent.worktree).toBeUndefined();
    expect(pi.entries.some((e) => e.data.status === "running" && e.data.agent.hostWorktree.path === path)).toBe(true);
    expect(existsSync(join(w.cwd, ".claude"))).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(resultText(result)).toContain(`worktree: ${path} (branch agent-${agent.id}; Orca keeps it until you remove the workspace, e.g. with the Orca CLI's worktree rm)`);
    expect((await listAgents(pi, ctx))[0]).toMatchObject({ worktree: path, branch: `agent-${agent.id}` });
  });

  test("messages on their way or waiting when the agent is stopped are reported as not delivered", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    script(w, { hang: true, delay: { "terminal send": 1000 } });
    await withEnv(inOrca(w), async () => {
      const { details } = await pi.call("agent", { description: "worker", prompt: "start", run_in_background: true }, ctx);
      await waitFor(() => tabs(w).length === 2);
      const sent = ["first", "second"].map((message) => pi.call("send_message", { to: details.agentId, message }, ctx).then(() => "delivered", (e) => e.message));
      await waitFor(() => callsOf(w, "terminal send").length === 1);
      await pi.call("stop_agent", { id: details.agentId }, ctx);
      const notDelivered = `Agent ${details.agentId} was stopped before it read the message; it was not delivered.`;
      expect(await Promise.all(sent)).toEqual([notDelivered, notDelivered]);
      expect(callsOf(w, "terminal send")).toHaveLength(1);
    });
  }, 15_000);

  test("a finished worktree agent resumes in its workspace, with no second one, in a tab inside Orca and as an RPC child outside", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    gitRepo(w.cwd);
    await withEnv(inOrca(w), () => pi.call("agent", { description: "own tree", prompt: "x", isolation: "worktree" }, ctx));
    const { id } = pi.entries[0].data.agent;
    const path = workspaceOf(w, id);
    await withEnv(inOrca(w), async () => {
      await pi.call("send_message", { to: id, message: "more" }, ctx);
      await waitFor(() => tabs(w).length === 2 && pi.entries.at(-1).data.status === "completed");
    });
    expect(created(w)).toHaveLength(1);
    expect(worktreeFlags(w)).toEqual([`--worktree=id:repo-1::${path}`, `--worktree=id:repo-1::${path}`]);
    expect(tabs(w)[1].cwd).toBe(path);

    const outside = await restore(w, pi.entries);
    await withEnv(outsideOrca(w), () => outside.call("send_message", { to: id, message: "again" }, ctx));
    await w.until("invocation", 1);
    expect(w.invocations()[0].cwd).toBe(path);
  }, 15_000);

  test("a worktree agent whose workspace Orca cannot make fails with Orca's error, runs nowhere else, and asks again when messaged inside Orca", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    gitRepo(w.cwd);
    script(w, { fail: { "worktree create": "repo_not_found" } });
    const failed = await withEnv(inOrca(w), () => pi.call("agent", { description: "own tree", prompt: "x", isolation: "worktree" }, ctx));
    expect(failed.details.status).toBe("failed");
    expect(resultText(failed)).toContain("repo_not_found");
    expect(callsOf(w, "terminal create")).toEqual([]);
    expect(w.invocations()).toEqual([]);
    expect(existsSync(join(w.cwd, ".claude"))).toBe(false);
    const { id } = pi.entries[0].data.agent;
    await expect(withEnv(outsideOrca(w), () => pi.call("send_message", { to: id, message: "more" }, ctx))).rejects.toThrow("has no Orca workspace yet");
    expect(w.invocations()).toEqual([]);
    script(w, {});
    await withEnv(inOrca(w), async () => {
      await pi.call("send_message", { to: id, message: "again" }, ctx);
      await waitFor(() => pi.entries.at(-1).data.status === "completed");
    });
    expect(created(w)).toHaveLength(1);
    expect(tabs(w)[0].cwd).toBe(workspaceOf(w, id));
  }, 15_000);

  test("a worktree agent whose workspace Orca does not make within the create limit fails, and the limit on other commands does not apply", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: { ...tabPi, hostCreateMs: 1_000 } });
    gitRepo(w.cwd);
    script(w, { delay: { "worktree create": 5_000 } });
    const failed = await withEnv(inOrca(w), () => pi.call("agent", { description: "slow tree", prompt: "x", isolation: "worktree" }, ctx));
    expect(failed.details.status).toBe("failed");
    expect(resultText(failed)).toContain("orca worktree create did not answer within 1 s");
    expect(callsOf(w, "terminal create")).toEqual([]);
  }, 15_000);

  test("a worktree agent whose worktree create made the workspace but lost its reply resumes in that workspace, with no second create", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    gitRepo(w.cwd);
    script(w, { lost: ["worktree create"] });
    const failed = await withEnv(inOrca(w), () => pi.call("agent", { description: "own tree", prompt: "x", isolation: "worktree" }, ctx));
    expect(failed.details.status).toBe("failed");
    const { id } = pi.entries[0].data.agent;
    const path = workspaceOf(w, id);
    expect(existsSync(path)).toBe(true);
    expect(pi.entries.at(-1).data.agent.hostWorktree).toEqual({});
    script(w, {});
    await withEnv(inOrca(w), async () => {
      await pi.call("send_message", { to: id, message: "again" }, ctx);
      await waitFor(() => pi.entries.at(-1).data.status === "completed");
    });
    expect(callsOf(w, "worktree create")).toHaveLength(1);
    expect(tabs(w).map((tab) => tab.cwd)).toEqual([path]);
    expect(pi.entries.at(-1).data.agent).toMatchObject({ cwd: path, hostWorktree: { id: `repo-1::${path}`, path, branch: `agent-${id}` } });
  }, 15_000);

  test("a worktree agent in a directory that is no git repository fails with git's error, and Orca is not asked for a workspace", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    const failed = await withEnv({ ...inOrca(w), LC_ALL: "C" }, () => pi.call("agent", { description: "no git", prompt: "x", isolation: "worktree" }, ctx));
    expect(failed.details.status).toBe("failed");
    expect(resultText(failed)).toContain("git rev-parse HEAD, for the commit of the Orca workspace, failed: fatal: not a git repository");
    expect(orcaCalls(w)).toEqual([]);
    expect(w.invocations()).toEqual([]);
  });

  test("stop_agent while Orca is making the workspace ends the agent stopped, opens no tab, and keeps the workspace for a resume", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    gitRepo(w.cwd);
    script(w, { delay: { "worktree create": 1000 } });
    await withEnv(inOrca(w), async () => {
      await pi.call("agent", { description: "slow", prompt: "x", isolation: "worktree", run_in_background: true }, ctx);
      await waitFor(() => callsOf(w, "worktree create").length === 1);
      await pi.call("stop_agent", { id: "slow" }, ctx);
    });
    const ended = pi.entries.at(-1).data;
    expect(ended.status).toBe("stopped");
    expect(ended.agent.hostWorktree.path).toBe(workspaceOf(w, ended.agent.id));
    expect(callsOf(w, "terminal create")).toEqual([]);
    expect(tabs(w)).toEqual([]);
  }, 15_000);

  test("an RPC agent stays one when messaged inside Orca", async () => {
    const { w, pi, ctx } = setup({ sheet });
    await withEnv(outsideOrca(w), () => pi.call("agent", { description: "r", prompt: "x" }, ctx));
    const { agent } = pi.entries.at(-1).data;
    expect(agent.host).toBe("rpc");
    await withEnv(inOrca(w), () => pi.call("send_message", { to: agent.id, message: "more" }, ctx));
    await w.until("invocation", 2);
    expect(modes(w)).toEqual(["rpc", "rpc"]);
    expect(orcaCalls(w)).toEqual([]);
  });

  test("an orca agent messaged outside Orca resumes as an RPC child that keeps its recorded host, and inside Orca it opens a tab again", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    await withEnv(inOrca(w), () => pi.call("agent", { description: "o", prompt: "x" }, ctx));
    const { id } = pi.entries[0].data.agent;
    const runs = ({ entries }) => entries.filter((e) => e.data.status === "running").map((e) => [e.data.host, e.data.agent.host]);

    const outside = await restore(w, pi.entries);
    await withEnv(outsideOrca(w), () => outside.call("send_message", { to: id, message: "more" }, ctx));
    await waitFor(() => outside.entries.at(-1)?.data.status === "completed");
    expect(modes(w)).toEqual(["rpc"]);
    expect(runs(outside)).toEqual([[undefined, "orca"]]);

    const inside = await restore({ ...w, settings: { ...w.settings, ...tabPi } }, [...pi.entries, ...outside.entries]);
    await withEnv(inOrca(w), async () => {
      await inside.call("send_message", { to: id, message: "again" }, ctx);
      await waitFor(() => inside.entries.at(-1)?.data.status === "completed");
    });
    expect(runs(inside)[0]).toEqual(["orca", "orca"]);
    expect(orcaCalls(w).filter((argv) => argv[1] === "create")).toHaveLength(2);
  }, 15_000);

  test("a run stopped with Escape in Orca ends stopped, and its notice starts a turn", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ stopReason: "aborted" }));
    await withEnv(inOrca(w), async () => {
      await pi.call("agent", { description: "esc", prompt: "x", run_in_background: true }, ctx);
      await waitFor(() => pi.messages.length === 1);
    });
    expect(pi.entries.at(-1).data).toMatchObject({ status: "stopped", finalText: "reply to x\n\nstopped in Orca" });
    expect(pi.messages[0].options).toEqual({ triggerTurn: true, deliverAs: "steer" });
    expect(pi.messages[0].message.details.triggerTurn).toBe(true);
  });
});
