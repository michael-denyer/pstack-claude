// The pstack pigo plugin speaks pigo's line-delimited JSON-RPC 2.0 plugin
// protocol: initialize returns the manifest, tools/call runs skill and
// todo_write, and shutdown exits. No pigo binary is needed.
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

describe("pstack pigo plugin", () => {
  test("declares the skill and todo_write tools", async () => {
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
    const child = spawn(process.execPath, [plugin], { stdio: ["pipe", "pipe", "pipe"] });
    const inbox = [];
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        inbox.push(JSON.parse(buffer.slice(0, at)));
        buffer = buffer.slice(at + 1);
      }
    });
    const waitFor = async (predicate) => {
      for (let i = 0; i < 200; i++) {
        const found = inbox.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("timed out waiting for a plugin message");
    };
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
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
    const runAsk = async (reply) => {
      const child = spawn(process.execPath, [plugin], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
        for (const line of out.split("\n").filter(Boolean)) {
          const message = JSON.parse(line);
          if (message.method === "ui/ask") child.stdin.write(`${JSON.stringify(reply(message))}\n`);
        }
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "ask_user_question", arguments: { questions: [{ question: "Q?", options: [{ label: "a" }, { label: "b" }] }] } },
        })}\n`,
      );
      for (let i = 0; i < 200; i++) {
        const line = out.split("\n").find((l) => l.includes('"id":2'));
        if (line) {
          child.kill();
          return JSON.parse(line).result;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("timed out");
    };
    expect(await runAsk((m) => ({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "ui/ask unavailable" } }))).toEqual({
      content:
        "ask_user_question needs an interactive UI, and this session's host refused the question (ui/ask unavailable). Ask the user in plain text instead and wait for the reply.",
      isError: true,
    });
    expect(await runAsk((m) => ({ jsonrpc: "2.0", id: m.id, result: { cancelled: true } }))).toEqual({
      content: "The user dismissed the question without answering.",
    });
  });

  test("the installed file is executable", () => {
    const mode = statSync(plugin).mode;
    expect(mode & 0o111).not.toBe(0);
  });
});
