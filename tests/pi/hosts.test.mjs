// The rules every agent host has to answer: which one wins, who makes a worktree
// agent's checkout, what an empty prompt does, and where a resume outside the host
// runs. A new host joins each table here.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { HOSTS } from "../../plugins/pstack/pi/hosts.ts";
import { agentEntry, flag, gitRepo, listAgents, readEntries, recordWith, restore, useWorld, waitFor, withEnv } from "./harness.mjs";

// A Rex or Orca agent takes about 2 s to run to its end, and several times that on a busy machine.
setDefaultTimeout(20_000);
const setup = useWorld();
const fixture = (name) => fileURLToPath(new URL(`./${name}.mjs`, import.meta.url));
const tabPi = { pi: { command: fixture("fake-interactive-pi"), args: [] } };

const PRECEDENCE = ["t3", "hc", "rex", "orca"];
const sheetOf = (hosts) => hosts.map((host) => `pi agent host: ${host}\n`).join("");

const OUTSIDE = Object.fromEntries(
  ["T3_MCP_URL", "T3_MCP_BEARER_TOKEN", "HC_TERMINAL_ID", "REX_BLOCK", "REX_BIN_DIR", "ORCA_TERMINAL_HANDLE", "ORCA_STRUCTURED_SESSION", "ORCA_CLI_COMMAND", "ORCA_WORKTREE_ID", "ORCA_WORKSPACE_ID"].map((name) => [name, undefined]),
);

// The environment of a Pi running inside each of the hosts at once. Every host's CLI logs its calls to one file.
function inside(w, hosts) {
  const bin = join(w.agentDir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "hc"), `#!/bin/sh\necho '["hc"]' >> ${JSON.stringify(join(w.agentDir, "calls.jsonl"))}\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(bin, "rex"), `#!/bin/sh\nexec ${JSON.stringify(fixture("fake-rex"))} "$@"\n`, { mode: 0o755 });
  const variables = {
    t3: { T3_MCP_URL: "http://127.0.0.1:1/mcp", T3_MCP_BEARER_TOKEN: "tok" },
    hc: { HC_TERMINAL_ID: "t-test" },
    rex: { REX_BLOCK: "block:parent", REX_BIN_DIR: bin },
    orca: { ORCA_TERMINAL_HANDLE: "term_parent", ORCA_CLI_COMMAND: fixture("fake-orca"), ORCA_WORKTREE_ID: "repo::/path" },
  };
  return Object.assign({ ...OUTSIDE, PATH: `${bin}:${process.env.PATH}`, FAKE_ORCA_DIR: w.agentDir }, ...hosts.map((host) => variables[host]));
}

const hostCalls = (w) => (existsSync(join(w.agentDir, "calls.jsonl")) ? readEntries(join(w.agentDir, "calls.jsonl")) : []);
const setupFor = (host, sheet) => setup({ sheet, settings: host === "rex" || host === "orca" ? tabPi : {} });

// The first record of a new agent, whether or not its fake host then runs it to the end.
async function firstRecord({ w, pi, ctx }, hosts, params = {}) {
  await withEnv(inside(w, hosts), () => pi.call("agent", { description: "a", prompt: "x", ...params }, ctx).catch(() => undefined));
  return pi.entries[0].data;
}

// A finished agent recorded on `host`, in a new Pi session that has nothing running and whose sheet names `host`.
async function resumable(host) {
  const world = setup({ sheet: sheetOf([host]) });
  await withEnv(OUTSIDE, () => world.pi.call("agent", { description: "e", prompt: "x" }, world.ctx));
  const ended = world.pi.entries.at(-1).data;
  return { ...world, id: ended.agent.id, resumed: await restore(world.w, [agentEntry(recordWith(ended, { agent: { host } }))]) };
}

// Fails for a new host, which then belongs in this list and in each table below.
test("the tables here name every host, in order of precedence", () => {
  expect(Object.entries(HOSTS).map(([name, host]) => [name, host.name])).toEqual([...PRECEDENCE, "rpc"].map((name) => [name, name]));
});

describe("which host an agent starts on", () => {
  for (const [i, host] of [...PRECEDENCE, "rpc"].entries()) {
    const available = PRECEDENCE.slice(i);
    test(`with every host's line in the sheet, a Pi inside ${available.join(", ") || "none of them"} starts it on ${host}`, async () => {
      const record = await firstRecord(setupFor(host, sheetOf(PRECEDENCE.toReversed())), available);
      expect(record.agent.host).toBe(host);
      expect(record.host).toBe(host === "rpc" ? undefined : host);
    });
  }

  for (const host of PRECEDENCE) {
    test(`with only the ${host} line, a Pi inside every host starts it on ${host}`, async () => {
      expect((await firstRecord(setupFor(host, sheetOf([host])), PRECEDENCE)).agent.host).toBe(host);
    });
  }

  test("with no host line, a Pi inside every host starts it on rpc", async () => {
    expect((await firstRecord(setupFor("rpc", "bug-fix: opus\n"), PRECEDENCE)).agent.host).toBe("rpc");
  });

  // Orca is the one host that may have to be asked, so an agent there registers later.
  for (const host of ["t3", "hc", "rex", "rpc"]) {
    test(`an agent started on ${host} is in a list_agents call sent in the same batch`, async () => {
      const { w, pi, ctx } = setupFor(host, sheetOf([host]));
      await withEnv(inside(w, PRECEDENCE), async () => {
        const started = pi.call("agent", { description: "a", prompt: "x", run_in_background: true }, ctx);
        const listed = listAgents(pi, ctx);
        await started;
        expect((await listed).map((agent) => agent.description)).toEqual(["a"]);
        await waitFor(() => pi.entries.at(-1).data.status !== "running", 15_000);
      });
    });
  }
});

describe("who makes a worktree agent's checkout", () => {
  for (const [host, hostMakesIt] of [["t3", true], ["orca", true], ["hc", false], ["rex", false], ["rpc", false]]) {
    test(`${hostMakesIt ? "the host" : "the extension"} does for ${host}`, async () => {
      const world = setupFor(host, sheetOf([host]));
      gitRepo(world.w.cwd);
      const { agent } = await firstRecord(world, PRECEDENCE, { isolation: "worktree" });
      expect(agent.host).toBe(host);
      expect({ worktree: agent.worktree !== undefined, hostWorktree: agent.hostWorktree !== undefined }).toEqual({ worktree: !hostMakesIt, hostWorktree: hostMakesIt });
    });
  }
});

describe("a prompt that is empty once trimmed", () => {
  for (const host of ["hc", "orca", "rex"]) {
    test(`${host} refuses it at a launch, and at a resume inside or outside the host, before any terminal opens`, async () => {
      const { w, ctx, resumed, id } = await resumable(host);
      const refusal = "The prompt is empty once trimmed";
      await withEnv(inside(w, [host]), async () => {
        await expect(resumed.call("agent", { description: "new", prompt: "" }, ctx)).rejects.toThrow(refusal);
        await expect(resumed.call("send_message", { to: id, message: " \n\t" }, ctx)).rejects.toThrow(refusal);
      });
      await withEnv(OUTSIDE, () => expect(resumed.call("send_message", { to: id, message: " \n\t" }, ctx)).rejects.toThrow(refusal));
      expect(resumed.entries).toEqual([]);
      expect(hostCalls(w)).toEqual([]);
      expect(w.invocations()).toHaveLength(1);
    });
  }

  for (const host of ["t3", "rpc"]) {
    test(`${host} takes it, since nothing types it into an editor`, async () => {
      expect(await firstRecord(setupFor(host, sheetOf([host])), PRECEDENCE, { prompt: " " })).toMatchObject({ status: "running", agent: { host } });
    });
  }
});

describe("a finished agent messaged outside its host", () => {
  for (const host of ["hc", "orca", "rex"]) {
    test(`${host}: runs as an RPC child and keeps its recorded host`, async () => {
      const { w, ctx, resumed, id } = await resumable(host);
      await withEnv(OUTSIDE, () => resumed.call("send_message", { to: id, message: "again" }, ctx));
      await waitFor(() => resumed.entries.at(-1)?.data.status === "completed");
      const running = resumed.entries.find((e) => e.data.status === "running").data;
      expect({ run: running.host, agent: running.agent.host }).toEqual({ run: undefined, agent: host });
      expect(w.invocations().map((inv) => flag(inv, "--mode"))).toEqual(["rpc", "rpc"]);
    });
  }

  test("t3: is refused, since only T3 Code holds its thread", async () => {
    const { w, ctx, resumed, id } = await resumable("t3");
    await withEnv(OUTSIDE, () => expect(resumed.call("send_message", { to: id, message: "again" }, ctx)).rejects.toThrow("message it from a Pi session inside T3 Code"));
    expect(resumed.entries).toEqual([]);
    expect(w.invocations()).toHaveLength(1);
  });
});
