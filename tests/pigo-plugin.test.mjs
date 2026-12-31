// The pstack pigo plugin speaks pigo's line-delimited JSON-RPC 2.0 plugin
// protocol: initialize returns the manifest, tools/call runs its three tools,
// and shutdown exits. No pigo binary is needed.
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const plugin = fileURLToPath(new URL("../plugins/pstack/pigo/plugin.mjs", import.meta.url));

async function call(requests, env = {}) {
  const child = spawn(process.execPath, [plugin], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  const closed = new Promise((resolve) => child.on("close", resolve));
  for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
  child.stdin.end();
  const code = await closed;
  return { code, err, replies: out.split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}

// Keeps the plugin running, so a test can answer the requests it sends, as pigo does.
function session() {
  const child = spawn(process.execPath, [plugin], { stdio: ["pipe", "pipe", "pipe"] });
  const inbox = [];
  createInterface({ input: child.stdout }).on("line", (line) => inbox.push(JSON.parse(line)));
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const waitFor = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      const found = inbox.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("timed out waiting for a plugin message");
  };
  return { child, send, waitFor };
}

describe("pstack pigo plugin", () => {
  test("declares the skill, todo_write, and ask_user_question tools", async () => {
    const { code, replies } = await call([{ jsonrpc: "2.0", id: 1, method: "initialize" }]);
    expect(code).toBe(0);
    expect(replies).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          name: "pstack",
          version: "1",
          tools: [
            expect.objectContaining({ name: "skill", schema: expect.objectContaining({ required: ["name"] }) }),
            expect.objectContaining({ name: "todo_write", schema: expect.objectContaining({ required: ["todos"] }) }),
            expect.objectContaining({ name: "ask_user_question", schema: expect.objectContaining({ required: ["questions"] }) }),
          ],
          commands: [],
          events: [],
        },
      },
    ]);
  });

  test("skill returns the body, base directory, and arguments, and rejects a bad name", async () => {
    const skills = mkdtempSync(join(tmpdir(), "pstack-pigo-skills-"));
    try {
      mkdirSync(join(skills, "demo"));
      writeFileSync(join(skills, "demo", "SKILL.md"), "---\nname: demo\ndescription: demo skill\n---\n# Demo\nRun $ARGUMENTS.\n");
      writeFileSync(join(skills, "flat.md"), "---\nname: flat\ndescription: flat skill\n---\nFlat body.\n");
      const { replies } = await call(
        [
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "skill", arguments: { name: "demo", args: "tests" } } },
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "skill", arguments: { name: "pstack:flat" } } },
          { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "skill", arguments: { name: "missing" } } },
          { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "skill", arguments: { name: "../demo" } } },
        ],
        { PIGO_SKILLS_DIR: skills },
      );
      expect(replies[0].result).toEqual({ content: `Base directory for this skill: ${join(skills, "demo")}\n\n# Demo\nRun tests.` });
      expect(replies[1].result).toEqual({ content: `Base directory for this skill: ${skills}\n\nFlat body.` });
      expect(replies[2].result.isError).toBe(true);
      expect(replies[2].result.content).toContain("not installed");
      expect(replies[3].result.isError).toBe(true);
      expect(replies[3].result.content).toContain("invalid skill name");
    } finally {
      rmSync(skills, { recursive: true, force: true });
    }
  });

  test("skill lists linked skills as available and leaves a user-only skill to the user", async () => {
    const root = mkdtempSync(join(tmpdir(), "pstack-pigo-skills-"));
    try {
      const skills = join(root, "skills");
      mkdirSync(skills);
      for (const [name, extra] of [["linked", ""], ["mine", "disable-model-invocation: true\n"], ["mentions", ""]]) {
        mkdirSync(join(root, name));
        const body = name === "mentions" ? "disable-model-invocation: true\n" : "Body.\n";
        writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n${extra}---\n${body}`);
        symlinkSync(join(root, name), join(skills, name), process.platform === "win32" ? "junction" : "dir");
      }
      const ask = (id, name) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "skill", arguments: { name } } });
      const { replies } = await call([ask(1, "absent"), ask(2, "mine"), ask(3, "mentions")], { PIGO_SKILLS_DIR: skills });
      expect(replies[0].result.content).toContain("Available: linked, mentions, mine");
      expect(replies[1].result).toEqual({ content: 'skill "mine" can only be started by the user, with /mine. Ask them to run it.', isError: true });
      expect(replies[2].result.content).toContain("disable-model-invocation: true");
      expect(replies[2].result.isError).toBeUndefined();
      expect(replies[2].result.content).toContain("Open files in it with bash and cat.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("skill puts arguments into $ARGUMENTS exactly as given", async () => {
    const skills = mkdtempSync(join(tmpdir(), "pstack-pigo-args-"));
    try {
      mkdirSync(join(skills, "echo"));
      writeFileSync(join(skills, "echo", "SKILL.md"), "---\nname: echo\ndescription: d\n---\nRun $ARGUMENTS now.\n");
      const args = "x$&y$$z$'";
      const { replies } = await call([
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "skill", arguments: { name: "echo", args } } },
      ], { PIGO_SKILLS_DIR: skills });
      expect(replies[0].result.content).toContain(`Run ${args} now.`);
      expect(replies[0].result.content).not.toContain("bash and cat");
    } finally {
      rmSync(skills, { recursive: true, force: true });
    }
  });

  test("todo_write replaces the list and reports the statuses", async () => {
    const { replies } = await call([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "todo_write", arguments: { todos: [{ content: "one", status: "in_progress" }, { content: "two", status: "completed" }] } },
      },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "todo_write", arguments: { todos: [] } } },
    ]);
    expect(replies[0].result.content).toBe("Updated 2 todos:\n[~] one\n[x] two");
    expect(replies[1].result.content).toBe("Cleared the todo list.");
  });

  test("ask_user_question sends ui/ask to the host and returns the answers", async () => {
    const { child, send, waitFor } = session();
    send({ jsonrpc: "2.0", id: 1, method: "initialize" });
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "ask_user_question",
        arguments: {
          questions: [
            { header: "Pick", question: "Which one?", options: [{ label: "a" }, { label: "b", description: "second" }] },
            { question: "Which more?", options: [{ label: "x" }, { label: "y" }], multiSelect: true },
          ],
        },
      },
    });
    const first = await waitFor((m) => m.method === "ui/ask");
    expect(first.params).toEqual({
      header: "Pick",
      question: "Which one?",
      options: [{ label: "a" }, { label: "b", description: "second" }],
      multiSelect: false,
    });
    send({ jsonrpc: "2.0", id: first.id, result: { answer: "b" } });
    const second = await waitFor((m) => m.method === "ui/ask" && m.id !== first.id);
    expect(second.params).toMatchObject({ question: "Which more?", multiSelect: true });
    send({ jsonrpc: "2.0", id: second.id, result: { answer: "x, y" } });
    const result = await waitFor((m) => m.id === 2);
    expect(result.result).toEqual({
      content:
        `User has answered your questions: "Which one?"="b", "Which more?"="x, y". You can now continue with the user's answers in mind.`,
    });
    send({ jsonrpc: "2.0", method: "shutdown" });
    await new Promise((resolve) => child.on("close", resolve));
  });

  test("ask_user_question reports a host that has no interactive UI, and cancelled questions", async () => {
    const runAsk = async (answer) => {
      const { child, send, waitFor } = session();
      send({ jsonrpc: "2.0", id: 1, method: "initialize" });
      send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "ask_user_question", arguments: { questions: [{ question: "Q?", options: [{ label: "a" }, { label: "b" }] }] } },
      });
      const asked = await waitFor((m) => m.method === "ui/ask");
      send({ jsonrpc: "2.0", id: asked.id, ...answer });
      const { result } = await waitFor((m) => m.id === 2);
      child.kill();
      return result;
    };
    expect(await runAsk({ error: { code: -32000, message: "ui/ask unavailable" } })).toEqual({
      content:
        "ask_user_question needs an interactive UI, and this session's host refused the question (ui/ask unavailable). Ask the user in plain text instead and wait for the reply.",
      isError: true,
    });
    expect(await runAsk({ result: { cancelled: true } })).toEqual({
      content: "The user dismissed the question without answering.",
    });
  });

  test("the installed file is executable", () => {
    const mode = statSync(plugin).mode;
    expect(mode & 0o111).not.toBe(0);
  });
});
