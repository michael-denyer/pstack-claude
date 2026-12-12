// What the agent tool registers and the child command a call produces.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import pstack, { install } from "../../plugins/pstack/pi/index.ts";
import { SETTLE_POLL_MS, settledRun, withOrcaTimeouts } from "../../plugins/pstack/pi/orca-child.ts";
import { chmodDeniesReads } from "../session-hook-sheets.mjs";
import { agentBody, agentEntry, fakeCtx, fakePi, flag, gitRepo, listAgents, pluginRoot, readEntries, recordWith, restore, resultText, useWorld, waitFor, withEnv } from "./harness.mjs";

const setup = useWorld();

describe("agent tool", () => {
  test("a tool's prompt snippet does not repeat the name Pi already prints before it", () => {
    const { pi } = setup();
    const snippets = [...pi.tools.values()].filter((t) => t.promptSnippet);
    expect(snippets.map((t) => t.name)).toContain("agent");
    for (const t of snippets) expect(t.promptSnippet.toLowerCase().startsWith(`${t.name}:`)).toBe(false);
  });

  test("every pstack tool is model-only, so Pi declares it to the model in every codemode mode and never defers it", () => {
    const { pi } = setup();
    const exposures = Object.fromEntries([...pi.tools.values()].map((t) => [t.name, t.exposure]));
    expect(exposures).toEqual({
      agent: "model-only",
      send_message: "model-only",
      list_agents: "model-only",
      stop_agent: "model-only",
      ask_user_question: "model-only",
      schedule_wakeup: "model-only",
    });
  });

  test("readonly runs the child without the edit and write tools", async () => {
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "r", prompt: "x", readonly: true }, ctx);
    await pi.call("agent", { description: "w", prompt: "x" }, ctx);
    const [ro, rw] = w.invocations();
    expect(flag(ro, "--exclude-tools")).toBe("edit,write");
    expect(flag(rw, "--exclude-tools")).toBeNull();
    expect(pi.tools.get("agent").parameters.properties.readonly.type).toBe("boolean");
  });

  test("agents nest at most three layers below the main session, as on Claude Code", async () => {
    const { w } = setup();
    const excludedAt = async (depth, params = {}) => {
      const pi = fakePi();
      install(pi.api, { ...w.settings, depth });
      await pi.call("agent", { description: "d", prompt: "x", ...params }, fakeCtx({ cwd: w.cwd }));
      return flag(w.invocations().at(-1), "--exclude-tools");
    };
    expect(await excludedAt(0)).toBeNull();
    expect(await excludedAt(1)).toBeNull();
    expect(await excludedAt(2)).toBe("agent");
    expect(await excludedAt(2, { readonly: true })).toBe("edit,write,agent");
  });

  test("every pstack agent type reaches its child with its own agent file as the system prompt", async () => {
    const { w, pi, ctx } = setup();
    const files = {
      "pstack:poteto-agent": "agents/poteto-agent.md",
      "pstack:comment-sicko": "agents/comment-sicko.md",
    };
    for (const type of Object.keys(files)) await pi.call("agent", { description: type, prompt: "x", subagent_type: type }, ctx);
    expect(w.invocations().map((inv) => inv.systemPrompt)).toEqual(Object.values(files).map(agentBody));
  });

  test("unknown subagent_type is an error listing every valid type", async () => {
    const { w, pi, ctx } = setup();
    const err = await pi.call("agent", { description: "x", prompt: "x", subagent_type: "poteto-agent" }, ctx).catch((e) => e);
    expect(err.message).toContain('Unknown subagent_type "poteto-agent"');
    for (const t of ["general-purpose", "pstack:poteto-agent", "pstack:comment-sicko"]) {
      expect(err.message).toContain(t);
    }
    expect(err.message).not.toContain("effort-");
    expect(w.invocations()).toEqual([]);
  });

  test("the subagent_type description lists every type the session starts with and its file's description, the user's agent files included", async () => {
    const { w } = setup();
    mkdirSync(join(w.agentDir, "pstack-agents"));
    writeFileSync(join(w.agentDir, "pstack-agents", "scout.md"), "---\ndescription: Finds files fast.\n---\nScout.\n");
    writeFileSync(join(w.agentDir, "pstack-agents", "plain.md"), "Plain.\n");
    const pi = await restore(w, []);
    const lines = pi.tools.get("agent").parameters.properties.subagent_type.description.split("\n");
    const pluginLines = readdirSync(join(pluginRoot, "agents"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => `- pstack:${f.slice(0, -3)}: ${/^description: (.*)$/m.exec(readFileSync(join(pluginRoot, "agents", f), "utf8"))[1]}`);
    expect(pluginLines).toContainEqual(expect.stringMatching(/^- pstack:poteto-agent: \S/));
    expect(lines).toEqual(expect.arrayContaining([expect.stringMatching(/^- general-purpose \(default\): \S/), ...pluginLines, "- scout: Finds files fast.", "- plain"]));
  });

  test("a description: written as a YAML block scalar reads as its text, and the keys after it still read", async () => {
    const { w, ctx } = setup();
    const dir = join(w.agentDir, "pstack-agents");
    mkdirSync(dir);
    writeFileSync(join(dir, "literal.md"), "---\nname: literal\ndescription: |\n  Use when X.\n\n  Then Y.\neffort: low\n---\nL.\n");
    writeFileSync(join(dir, "folded.md"), "---\ndescription: >-\n  Reviews code\n  for bugs.\n\n  Says why.\nmodel: gw/folded\n---\nF.\n");
    const pi = await restore(w, []);
    const { description } = pi.tools.get("agent").parameters.properties.subagent_type;
    expect(description).toContain("\n- folded: Reviews code for bugs.\nSays why.\n");
    expect(description).toContain("\n- literal: Use when X.\n\nThen Y.\n");
    await pi.call("agent", { description: "l", prompt: "x", subagent_type: "literal" }, ctx);
    await pi.call("agent", { description: "f", prompt: "x", subagent_type: "folded" }, ctx);
    expect(w.invocations().map((inv) => [flag(inv, "--thinking"), flag(inv, "--model")])).toEqual([["low", "anthropic/parent-model"], ["medium", "gw/folded"]]);
  });

  test("frontmatter reads as Claude Code 2.1.310 reads it: comments and YAML escapes drop out, a repeated key keeps its last value, the retry reads a value holding YAML syntax as text and turns tabs into spaces, and a file that still does not parse is skipped", async () => {
    const { w, ctx } = setup();
    const dir = join(w.agentDir, "pstack-agents");
    mkdirSync(dir);
    writeFileSync(join(dir, "commented.md"), "---\ndescription: Commented # a comment\nmodel: inherit # the session model\neffort: low # a comment\n---\nC.\n");
    writeFileSync(join(dir, "escaped.md"), '---\ndescription: "Use for \\"x\\" words"\n---\nE.\n');
    writeFileSync(join(dir, "colon.md"), "---\ndescription: Use for a: b # not a comment\nmodel: gw/colon\n---\nK.\n");
    writeFileSync(join(dir, "quoted-word.md"), '---\ndescription: "Sharpen" a prompt: use when asked\r\n---\r\nQ.\r\n');
    writeFileSync(join(dir, "tabbed.md"), "---\ndescription: Tabbed\ntools:\n\t- Read\n---\nT.\n");
    writeFileSync(join(dir, "repeated.md"), "---\ndescription: First value\ndescription: Repeated value # a comment\n---\nR.\n");
    writeFileSync(join(dir, "repeated-block.md"), "---\ndescription: |\n  First\n  block\nmodel: gw/repeated\ndescription: Repeated block\n---\nRB.\n");
    writeFileSync(join(dir, "repeated-list.md"), "---\ntools:\n- Read\n- Grep\ndescription: Repeated list\ntools: Bash\n---\nRL.\n");
    writeFileSync(join(dir, "broken.md"), "---\ndescription: |\n Use for a\n  b: c\neffort: [low\n---\nB.\n");
    const pi = await restore(w, []);
    const lines = pi.tools.get("agent").parameters.properties.subagent_type.description.split("\n");
    expect(lines).toEqual(
      expect.arrayContaining(["- commented: Commented", '- escaped: Use for "x" words', "- colon: Use for a: b # not a comment", '- quoted-word: "Sharpen" a prompt: use when asked', "- tabbed: Tabbed", "- repeated: Repeated value", "- repeated-block: Repeated block", "- repeated-list: Repeated list"]),
    );
    expect(lines.filter((line) => line.startsWith("- broken"))).toEqual([]);
    await pi.call("agent", { description: "c", prompt: "x", subagent_type: "commented" }, ctx);
    await pi.call("agent", { description: "k", prompt: "x", subagent_type: "colon" }, ctx);
    await pi.call("agent", { description: "r", prompt: "x", subagent_type: "repeated-block" }, ctx);
    expect(w.invocations().map((inv) => [flag(inv, "--thinking"), flag(inv, "--model")])).toEqual([["low", "anthropic/parent-model"], ["medium", "gw/colon"], ["medium", "gw/repeated"]]);
  });

  test("the effort parameter passes --thinking to any agent type, keeps a pstack agent's body as a 0600 system prompt file, and no effort runs at the parent's level", async () => {
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "e", prompt: "x", subagent_type: "general-purpose", effort: "xhigh" }, ctx);
    await pi.call("agent", { description: "p", prompt: "x", subagent_type: "pstack:poteto-agent", effort: "high" }, ctx);
    await pi.call("agent", { description: "g", prompt: "x", subagent_type: "general-purpose" }, ctx);
    const [effort, poteto, general] = w.invocations();

    expect(flag(effort, "--thinking")).toBe("xhigh");
    expect(effort.systemPrompt).toBeNull();
    expect(flag(poteto, "--thinking")).toBe("high");
    expect(poteto.systemPrompt).toBe(agentBody("agents/poteto-agent.md"));
    expect(statSync(flag(poteto, "--append-system-prompt")).mode & 0o777).toBe(0o600);
    expect(flag(general, "--thinking")).toBe("medium");
    expect(general.systemPrompt).toBeNull();
  });

  test("an unknown effort is an error naming the valid levels, and no child starts or state is written", async () => {
    const { w, pi, ctx } = setup();
    const err = await pi.call("agent", { description: "x", prompt: "x", effort: "turbo" }, ctx).catch((e) => e);
    expect(err.message).toContain('effort "turbo" is not one of low, medium, high, xhigh, max');
    expect(w.invocations()).toEqual([]);
    expect(existsSync(join(w.agentDir, "pstack", "parent-session"))).toBe(false);
  });

  test("a resume whose system prompt file is gone writes it again, since pi would append the missing path as the prompt text", async () => {
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "p", prompt: "first", subagent_type: "pstack:poteto-agent" }, ctx);
    rmSync(join(w.agentDir, "pstack", "parent-session", "prompts"), { recursive: true });
    await pi.call("send_message", { to: "p", message: "again" }, ctx);
    await waitFor(() => pi.messages.length === 1);
    const [first, second] = w.invocations();
    expect(second.systemPrompt).toBe(agentBody("agents/poteto-agent.md"));
    expect(flag(second, "--append-system-prompt")).toBe(flag(first, "--append-system-prompt"));
    expect(statSync(flag(second, "--append-system-prompt")).mode & 0o777).toBe(0o600);
  });

  test("a resume whose system prompt file is gone and whose type no longer has one fails, no child starts, and the agent keeps its completed record", async () => {
    const { w, pi, ctx } = setup();
    await pi.call("agent", { description: "p", prompt: "first", subagent_type: "pstack:poteto-agent" }, ctx);
    rmSync(join(w.agentDir, "pstack", "parent-session", "prompts"), { recursive: true });
    const removedType = recordWith(pi.entries.at(-1).data, { agent: { subagentType: "pstack:removed" } });

    const resumed = await restore(w, [agentEntry(removedType)]);
    const err = await resumed.call("send_message", { to: "p", message: "again" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('its type "pstack:removed" no longer provides one');
    expect(w.invocations()).toHaveLength(1);
    expect((await listAgents(resumed, ctx)).map((a) => a.status)).toEqual(["completed"]);
    expect(resumed.entries).toEqual([]);
  });

  test.skipIf(!chmodDeniesReads)("a failed hc launch releases its new worktree and records the error", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n" });
    const git = gitRepo(w.cwd);
    const sessionDir = join(w.agentDir, "pstack", ctx.sessionManager.getSessionId(), "agents");
    mkdirSync(sessionDir, { recursive: true });
    chmodSync(sessionDir, 0o500);
    try {
      const launch = () => pi.call("agent", { description: "isolated", prompt: "work", isolation: "worktree" }, ctx);
      await withEnv({ HC_TERMINAL_ID: "fixture" }, () => expect(launch()).rejects.toMatchObject({ code: "EACCES" }));
      expect(git("worktree", "list").split("\n")).toHaveLength(1);
      expect(git("branch", "--list", "worktree-agent-*")).toBe("");
      expect(pi.entries.map((entry) => entry.data)).toEqual([
        expect.objectContaining({ status: "failed", worktreeKept: false, finalText: expect.stringContaining(".env") }),
      ]);
    } finally {
      chmodSync(sessionDir, 0o700);
    }
  });

  test("a system prompt file that cannot be written fails a fresh launch, recorded as failed, before a worktree or its branch is made", async () => {
    const { w, pi, ctx } = setup();
    const git = gitRepo(w.cwd);
    const state = join(w.agentDir, "pstack", "parent-session");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "prompts"), "a file where the prompts directory belongs");

    const err = await pi.call("agent", { description: "wt", prompt: "x", subagent_type: "pstack:poteto-agent", isolation: "worktree" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect((await listAgents(pi, ctx)).map((a) => a.status)).toEqual(["failed"]);
    expect(pi.entries.map((e) => e.data.status)).toEqual(["failed"]);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    expect(git("branch", "--list").split("\n")).toHaveLength(1);
    expect(w.invocations()).toEqual([]);
  });
});

describe("model resolution", () => {
  const modelOf = (inv) => flag(inv, "--model");

  test("alias, sheet override, inherit-parent, auto, pass-through, and no parent model", async () => {
    const { w, pi, ctx } = setup({ sheet: "default effort: session\npi models: sonnet=openai/sheet-sonnet, haiku=openai/sheet-haiku\n" });
    for (const model of ["opus", "sonnet", "inherit-parent", "auto", "openai/gpt-x", undefined]) {
      await pi.call("agent", { description: "m", prompt: "x", model }, ctx);
    }
    await pi.call("agent", { description: "m", prompt: "x" }, fakeCtx({ cwd: w.cwd, model: null }));
    await pi.call("agent", { description: "m", prompt: "x", model: "opus" }, fakeCtx({ cwd: w.cwd, model: null }));
    expect(w.invocations().map(modelOf)).toEqual([
      "anthropic/fixture-opus",
      "openai/sheet-sonnet",
      "anthropic/parent-model",
      "anthropic/parent-model",
      "openai/gpt-x",
      "anthropic/parent-model",
      null,
      "anthropic/fixture-opus",
    ]);
  });

  test("a family name resolves in the table of the parent's provider, and in the fallback table on any other", async () => {
    const { w, pi } = setup({ sheet: "pi models: haiku=anthropic/sheet-haiku\n" });
    const on = (provider) => fakeCtx({ cwd: w.cwd, model: { provider, id: "parent" } });
    for (const model of ["opus", "fable", "haiku"]) await pi.call("agent", { description: "m", prompt: "x", model }, on("openai-codex"));
    await pi.call("agent", { description: "m", prompt: "x", model: "opus" }, on("openrouter"));
    await pi.call("agent", { description: "m", prompt: "x", model: "opus" }, on("constructor"));
    expect(w.invocations().map(modelOf)).toEqual([
      "openai-codex/fixture-opus",
      "openai-codex/fixture-fable",
      "anthropic/sheet-haiku",
      "anthropic/fixture-opus",
      "anthropic/fixture-opus",
    ]);
  });

  test.skipIf(!chmodDeniesReads)("an unreadable sheet leaves the default model until it is readable again", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi models: sonnet=openai/sheet-sonnet\n" });
    const sheet = join(w.agentDir, "pstack-models.md");
    chmodSync(sheet, 0o000);
    await pi.call("agent", { description: "m", prompt: "x", model: "sonnet" }, ctx);
    chmodSync(sheet, 0o600);
    await pi.call("agent", { description: "m", prompt: "x", model: "sonnet" }, ctx);
    expect(w.invocations().map(modelOf)).toEqual(["anthropic/fixture-sonnet", "openai/sheet-sonnet"]);
  });

  test("an unknown alias is an error naming the valid values", async () => {
    const { w, pi, ctx } = setup();
    const err = await pi.call("agent", { description: "m", prompt: "x", model: "opus @xhigh" }, ctx).catch((e) => e);
    expect(err.message).toContain('Unknown model "opus @xhigh"');
    expect(err.message).toContain("opus, fable, sonnet, haiku, inherit-parent, auto");
    expect(w.invocations()).toEqual([]);
  });

  test("the agent host comes from the sheet committed in the agent's working directory", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n" });
    mkdirSync(join(w.cwd, ".claude"));
    writeFileSync(join(w.cwd, ".claude", "pstack-models.md"), "bug-fix: opus\n");
    const terminal = process.env.HC_TERMINAL_ID;
    process.env.HC_TERMINAL_ID = "t-test";
    try {
      await pi.call("agent", { description: "h", prompt: "x" }, ctx);
    } finally {
      if (terminal === undefined) delete process.env.HC_TERMINAL_ID;
      else process.env.HC_TERMINAL_ID = terminal;
    }
    expect(w.invocations().map((inv) => flag(inv, "--mode"))).toEqual(["rpc"]);
  });

  test("an RPC agent stays one when messaged inside herdr-core, and an hc agent messaged outside it resumes as an RPC child", async () => {
    const terminal = process.env.HC_TERMINAL_ID;
    delete process.env.HC_TERMINAL_ID;
    try {
      const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n" });
      await pi.call("agent", { description: "r", prompt: "x" }, ctx);
      const ended = pi.entries.at(-1).data;
      expect(ended.agent.host).toBe("rpc");
      await withEnv({ HC_TERMINAL_ID: "t-test" }, () => pi.call("send_message", { to: ended.agent.id, message: "more" }, ctx));
      await w.until("invocation", 2);
      const resumed = await restore(w, [agentEntry(recordWith(ended, { agent: { host: "hc" } }))]);
      await resumed.call("send_message", { to: ended.agent.id, message: "again" }, ctx);
      await w.until("invocation", 3);
      expect(w.invocations().map((inv) => flag(inv, "--mode"))).toEqual(["rpc", "rpc", "rpc"]);
      await waitFor(() => resumed.entries.at(-1)?.data.status === "completed");
      const running = resumed.entries.findLast((e) => e.data.status === "running").data;
      expect(running).toMatchObject({ agent: { host: "hc" } });
      expect(running.host).toBeUndefined();
    } finally {
      if (terminal !== undefined) process.env.HC_TERMINAL_ID = terminal;
    }
  });

  test("a running RPC agent's record leaves host unset, the only form an older pstack restores besides hc", async () => {
    const { pi, ctx } = setup();
    await pi.call("agent", { description: "r", prompt: "x" }, ctx);
    const running = pi.entries.find((e) => e.data.status === "running").data;
    expect(running.agent.host).toBe("rpc");
    expect("host" in JSON.parse(JSON.stringify(running))).toBe(false);
  });

  test("a worktree agent's host comes from the session's sheet, not the worktree's checkout", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\n" });
    gitRepo(w.cwd);
    // Uncommitted, so the agent's worktree, a checkout of HEAD, has no sheet.
    mkdirSync(join(w.cwd, ".claude"));
    writeFileSync(join(w.cwd, ".claude", "pstack-models.md"), "bug-fix: opus\n");
    const terminal = process.env.HC_TERMINAL_ID;
    process.env.HC_TERMINAL_ID = "t-test";
    try {
      await pi.call("agent", { description: "h", prompt: "x", isolation: "worktree" }, ctx);
    } finally {
      if (terminal === undefined) delete process.env.HC_TERMINAL_ID;
      else process.env.HC_TERMINAL_ID = terminal;
    }
    expect(w.invocations().map((inv) => flag(inv, "--mode"))).toEqual(["rpc"]);
  });
});

test("a tab that cannot write the settle entry requests shutdown", async () => {
  const { w, ctx } = setup();
  const pi = fakePi();
  let shutdown = false;
  await withEnv({ PI_CODING_AGENT_DIR: w.agentDir }, () => pstack({
    ...pi.api,
    registerFlag() {},
    getFlag: (name) => name === "pstack-tab-run" ? "current" : undefined,
    appendEntry() { throw new Error("disk full"); },
  }));
  try {
    await expect(pi.emit("agent_settled", { aborted: false }, { ...ctx, shutdown: () => { shutdown = true; } })).rejects.toThrow("disk full");
    expect(shutdown).toBe(true);
  } finally {
    await pi.emit("session_shutdown", {}, ctx);
  }
});

test("only the current tab launch can settle its latest reply", async () => {
  const { w, ctx } = setup();
  const pi = fakePi();
  const flags = new Map();
  await withEnv({ PI_CODING_AGENT_DIR: w.agentDir }, () => pstack({
    ...pi.api, registerFlag: (name) => flags.set(name, undefined), getFlag: (name) => flags.get(name),
  }));
  try {
    await pi.emit("agent_settled", { aborted: false }, ctx);
    expect(pi.entries).toEqual([]);
    expect(flags.has("pstack-tab-run")).toBe(true);
    flags.set("pstack-tab-run", "current");
    const turn = [{ type: "message", message: { role: "user" } }, { type: "message", message: { role: "assistant", stopReason: "stop" } }];
    await pi.emit("agent_settled", { aborted: false }, ctx);
    const entries = [...turn, ...pi.entries];
    expect(settledRun(entries, 0, "Rex", "current")).toEqual({ interruption: undefined });
    expect(settledRun(entries, 0, "Rex", "other")).toBeUndefined();
    expect(settledRun(entries, 1, "Rex", "current")).toBeUndefined();
    expect(settledRun([...entries, ...turn], 1, "Rex", "current")).toBeUndefined();
    await pi.emit("agent_settled", { aborted: true }, ctx);
    expect(settledRun([...turn, pi.entries.at(-1)], 0, "Rex", "current")).toEqual({ interruption: "stopped in Rex" });
  } finally {
    await pi.emit("session_shutdown", {}, ctx);
  }
});

describe("pi agent host: orca", () => {
  const fakeOrca = fileURLToPath(new URL("./fake-orca.mjs", import.meta.url));
  const interactivePi = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
  const sheet = "pi agent host: orca\n";
  const tabPi = { pi: { command: interactivePi, args: [] } };
  const inOrca = (w) => ({ ORCA_TERMINAL_HANDLE: "term_parent", ORCA_CLI_COMMAND: fakeOrca, ORCA_WORKTREE_ID: "repo::/path", FAKE_ORCA_DIR: w.agentDir, HC_TERMINAL_ID: undefined });
  const outsideOrca = (w) => ({ ...inOrca(w), ORCA_TERMINAL_HANDLE: undefined, ORCA_STRUCTURED_SESSION: undefined });
  const orcaCalls = (w) => (existsSync(join(w.agentDir, "calls.jsonl")) ? readEntries(join(w.agentDir, "calls.jsonl")) : []);
  const modes = (w) => w.invocations().map((inv) => flag(inv, "--mode"));
  const callsOf = (w, command) => orcaCalls(w).filter((argv) => argv.slice(0, 2).join(" ") === command);
  const worktreeFlags = (w) => callsOf(w, "terminal create").map((argv) => argv.find((a) => a.startsWith("--worktree=")));
  const created = (w) => (existsSync(join(w.agentDir, "worktrees.jsonl")) ? readEntries(join(w.agentDir, "worktrees.jsonl")) : []);
  const tabs = (w) => (existsSync(join(w.agentDir, "pi.jsonl")) ? readEntries(join(w.agentDir, "pi.jsonl")) : []);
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

  test("without a workspace id and without the Orca CLI, as on macOS with no orca on PATH, agents run as RPC children", async () => {
    const { w, pi, ctx } = setup({ sheet });
    const env = { ...outsideOrca(w), ORCA_STRUCTURED_SESSION: "1", ORCA_CLI_COMMAND: join(w.cwd, "..", "no-such-orca"), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    const result = await withEnv(env, () => pi.call("agent", { description: "no cli", prompt: "x" }, ctx));
    expect(result.details.status).toBe("completed");
    expect(pi.entries.at(-1).data.agent.host).toBe("rpc");
    expect(modes(w)).toEqual(["rpc"]);
  });

  test("without a workspace id, a worktree show that Orca does not answer in time leaves the agent an RPC child, and Pi's event loop runs while it waits", async () => {
    const { w, pi, ctx } = setup({ sheet });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ delay: { "worktree show": 10_000 } }));
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 20);
    const started = Date.now();
    const result = await withOrcaTimeouts({ callMs: 1_000 }, () =>
      withEnv(env, () => pi.call("agent", { description: "silent", prompt: "x" }, ctx)),
    ).finally(() => clearInterval(ticker));
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(ticks).toBeGreaterThan(15);
    expect(result.details.status).toBe("completed");
    expect(pi.entries.at(-1).data.agent.host).toBe("rpc");
    expect(modes(w)).toEqual(["rpc"]);
  }, 10_000);

  test("a foreground agent call aborted while worktree show waits ends stopped", async () => {
    const { w, pi, ctx } = setup({ sheet });
    script(w, { delay: { "worktree show": 10_000 } });
    const env = { ...inOrca(w), ORCA_WORKTREE_ID: undefined, ORCA_WORKSPACE_ID: undefined };
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await withOrcaTimeouts({ callMs: 1_000 }, () =>
      withEnv(env, () => pi.call("agent", { description: "aborted", prompt: "x" }, ctx, controller.signal)),
    );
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

  for (const host of ["hc", "orca"]) test(`an ${host} agent refuses a prompt that is empty once trimmed, at its launch and at a resume, before any terminal opens`, async () => {
    const { w, pi, ctx } = setup({ sheet: `pi agent host: ${host}\n` });
    const bin = join(w.cwd, "..", "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "hc"), `#!/bin/sh\necho "$1" >> '${bin}/calls'\nexit 1\n`, { mode: 0o755 });
    await withEnv(outsideOrca(w), () => pi.call("agent", { description: "e", prompt: "x" }, ctx));
    const ended = pi.entries.at(-1).data;
    const resumed = await restore({ ...w, settings: { ...w.settings, ...tabPi } }, [agentEntry(recordWith(ended, { agent: { host } }))]);
    const inside = host === "hc" ? { ...outsideOrca(w), PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: "t-test" } : inOrca(w);
    await withEnv(inside, async () => {
      await expect(resumed.call("agent", { description: "new", prompt: "" }, ctx)).rejects.toThrow("The prompt is empty once trimmed");
      await expect(resumed.call("send_message", { to: ended.agent.id, message: " \n\t" }, ctx)).rejects.toThrow("The prompt is empty once trimmed");
    });
    expect(resumed.entries).toEqual([]);
    expect(existsSync(join(bin, "calls"))).toBe(false);
    expect(orcaCalls(w)).toEqual([]);
    expect(w.invocations()).toHaveLength(1);
  });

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

describe("pi agent host: rex", () => {
  const fakeRex = fileURLToPath(new URL("./fake-rex.mjs", import.meta.url));
  const interactivePi = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
  const sheet = "pi agent host: rex\n";
  const tabPi = { pi: { command: interactivePi, args: [] } };
  const rexBin = (w) => {
    const bin = join(w.agentDir, "rex-bin");
    if (!existsSync(bin)) {
      mkdirSync(bin);
      writeFileSync(join(bin, "rex"), `#!/bin/sh\nexec ${JSON.stringify(fakeRex)} "$@"\n`, { mode: 0o755 });
    }
    return bin;
  };
  const inRex = (w) => ({ REX_BLOCK: "block:parent", REX_BIN_DIR: rexBin(w), FAKE_ORCA_DIR: w.agentDir, HC_TERMINAL_ID: undefined, ORCA_TERMINAL_HANDLE: undefined, ORCA_STRUCTURED_SESSION: undefined });
  const rexCalls = (w) => (existsSync(join(w.agentDir, "calls.jsonl")) ? readEntries(join(w.agentDir, "calls.jsonl")) : []);
  const modes = (w) => w.invocations().map((inv) => flag(inv, "--mode"));

  test("an agent runs as an interactive pi in a Rex tab named after it, and its record names the host and the pid", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    const result = await withEnv(inRex(w), () => pi.call("agent", { description: "watch me", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply to hello");
    const [child] = readEntries(join(w.agentDir, "pi.jsonl"));
    expect(child.argv).toContain("--no-approve");
    expect(child.argv).not.toContain("--mode");
    expect(child.rexBlock).toBe("block:child");
    const id = pi.entries[0].data.agent.id;
    expect(rexCalls(w)).toContainEqual(["window", "rename", "-s", "block:parent", "window:child", "--", `watch me (${id})`]);
    expect(pi.entries.map((e) => [e.data.status, e.data.host, e.data.pid])).toContainEqual(["running", "rex", child.pid]);
    expect(pi.entries.at(-1).data.status).toBe("completed");
  });

  test("Rex keeps the tab open while an extension holds settlement", async () => {
    const { w, pi, ctx } = setup({ sheet, settings: tabPi });
    writeFileSync(join(w.agentDir, "script.json"), JSON.stringify({ holdBeforeSettle: true, pollMs: SETTLE_POLL_MS }));
    const result = await withEnv(inRex(w), () => pi.call("agent", { description: "held", prompt: "hello" }, ctx));
    expect(resultText(result)).toContain("reply after the hold");
  }, 10_000);

  test("outside a Rex terminal, the rex line leaves the child on rpc", async () => {
    const { w, pi, ctx } = setup({ sheet });
    await withEnv({ ...inRex(w), REX_BLOCK: undefined }, () => pi.call("agent", { description: "r", prompt: "x" }, ctx));
    expect(modes(w)).toEqual(["rpc"]);
    expect(rexCalls(w)).toEqual([]);
  });

  test("with both lines in an hc terminal inside Rex, hc wins", async () => {
    const { w, pi, ctx } = setup({ sheet: "pi agent host: hc\npi agent host: rex\n" });
    const bin = join(w.cwd, "..", "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await withEnv({ ...inRex(w), PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: "t-test" }, () => pi.call("agent", { description: "both", prompt: "x" }, ctx));
    expect(pi.entries[0].data).toMatchObject({ status: "running", host: "hc" });
    expect(rexCalls(w)).toEqual([]);
  });
});
