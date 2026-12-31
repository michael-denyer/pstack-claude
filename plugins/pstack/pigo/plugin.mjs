#!/usr/bin/env node
// pstack's pigo plugin. pigo discovers executable files in $PIGO_HOME/plugins and
// speaks line-delimited JSON-RPC 2.0 over stdio (initialize, tools/call,
// shutdown). The plugin adds three tools the pigo CLI does not ship:
//   - skill: returns a pstack skill's instructions by name, the same content
//     the skill's slash command expands to, with the skill directory named so
//     relative references resolve.
//   - todo_write: replaces the session's Markdown checklist with a structured
//     todo list kept in this plugin process.
//   - ask_user_question: asks the user structured questions. It sends the host
//     a ui/ask JSON-RPC request and waits for the REPL or TUI dialog to answer;
//     a headless session has no UI, so the host returns an error instead.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const SKILL_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "Skill name from <available_skills>, for example poteto-mode." },
    args: { type: "string", description: "Optional arguments appended to the skill instructions." },
  },
  required: ["name"],
  additionalProperties: false,
};

const TODO_SCHEMA = {
  type: "object",
  properties: {
    todos: {
      type: "array",
      description: "The complete todo list, replacing any earlier list.",
      items: {
        type: "object",
        properties: {
          content: { type: "string", description: "The task in one short sentence." },
          status: { type: "string", enum: ["pending", "in_progress", "completed"] },
          activeForm: { type: "string", description: "Optional present-continuous label while in progress." },
        },
        required: ["content", "status"],
      },
    },
  },
  required: ["todos"],
  additionalProperties: false,
};

const ASK_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      minItems: 1,
      maxItems: 4,
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "The complete question to ask the user." },
          header: { type: "string", description: "Very short label for the question." },
          options: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                description: { type: "string" },
              },
              required: ["label"],
            },
          },
          multiSelect: { type: "boolean", description: "Allow more than one answer." },
        },
        required: ["question", "options"],
      },
    },
  },
  required: ["questions"],
  additionalProperties: false,
};

const MANIFEST = {
  name: "pstack",
  version: "1",
  tools: [
    {
      name: "skill",
      description:
        "Load a pstack skill's instructions by name from the installed skills directory. Use it instead of reading the SKILL.md file when the user asks for a skill such as poteto-mode.",
      schema: SKILL_SCHEMA,
    },
    {
      name: "todo_write",
      description:
        "Replace the session todo list with the complete list of tasks and their statuses (pending, in_progress, completed).",
      schema: TODO_SCHEMA,
    },
    {
      name: "ask_user_question",
      description:
        "Ask the user 1-4 structured questions, each with 2-4 options; the user can also type their own answer. Use it for genuine preference calls that the user must make. Fails in a headless session with no interactive UI.",
      schema: ASK_SCHEMA,
    },
  ],
  commands: [],
  events: [],
};

// pigo scrubs PIGO_* variables from plugin environments, so the installer also
// writes the skills directory into pstack.json beside the installed plugin.
function skillsDir() {
  if (process.env.PIGO_SKILLS_DIR) return process.env.PIGO_SKILLS_DIR;
  try {
    const installed = process.argv[1] ? resolve(process.argv[1]) : "";
    if (installed) {
      const config = JSON.parse(readFileSync(join(dirname(installed), "pstack.json"), "utf8"));
      if (typeof config.skillsDir === "string" && config.skillsDir) return config.skillsDir;
    }
  } catch {
    // no installer config beside the plugin; fall through to pigo's default
  }
  return join(homedir(), ".agents", "skills");
}

function skillPath(name) {
  const dir = skillsDir();
  const nested = join(dir, name, "SKILL.md");
  try {
    if (statSync(nested).isFile()) return { path: nested, base: join(dir, name) };
  } catch {
    // fall through to the flat layout
  }
  const flat = join(dir, `${name}.md`);
  try {
    if (statSync(flat).isFile()) return { path: flat, base: dir };
  } catch {
    // not found
  }
  return null;
}

function stripFrontmatter(text) {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

function callSkill(args) {
  const raw = typeof args?.name === "string" ? args.name.trim().replace(/^pstack:/, "") : "";
  if (!NAME_PATTERN.test(raw)) {
    return { content: `skill: invalid skill name ${JSON.stringify(args?.name ?? "")}`, isError: true };
  }
  const found = skillPath(raw);
  if (!found) {
    let names = [];
    try {
      names = readdirSync(skillsDir(), { withFileTypes: true })
        // The installer links each skill, and a linked directory is not isDirectory().
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink() || entry.name.endsWith(".md"))
        .map((entry) => entry.name.replace(/\.md$/, ""))
        .sort();
    } catch {
      // the directory is missing; report that below
    }
    const hint = names.length ? ` Available: ${names.slice(0, 40).join(", ")}${names.length > 40 ? ", ..." : ""}` : "";
    return { content: `skill "${raw}" is not installed under ${skillsDir()}.${hint}`, isError: true };
  }
  const text = readFileSync(found.path, "utf8");
  let body = stripFrontmatter(text).trim();
  // pigo leaves such a skill out of <available_skills>, for its user to start.
  if (/^disable-model-invocation:[ \t]*true[ \t]*\r?$/m.test(text.slice(0, text.length - stripFrontmatter(text).length))) {
    return { content: `skill "${raw}" can only be started by the user, with /${raw}. Ask them to run it.`, isError: true };
  }
  const extra = typeof args?.args === "string" ? args.args.trim() : "";
  if (extra) body = body.includes("$ARGUMENTS") ? body.replaceAll("$ARGUMENTS", extra) : `${body}\n\n${extra}`;
  return { content: `Base directory for this skill: ${found.base}\n\n${body}` };
}

let todos = [];

function callTodoWrite(args) {
  const list = Array.isArray(args?.todos) ? args.todos : [];
  todos = list
    .filter((item) => item && typeof item.content === "string")
    .map((item) => ({
      content: item.content,
      status: ["pending", "in_progress", "completed"].includes(item.status) ? item.status : "pending",
    }));
  const lines = todos.map((item) => `${item.status === "completed" ? "[x]" : item.status === "in_progress" ? "[~]" : "[ ]"} ${item.content}`);
  return { content: lines.length ? `Updated ${todos.length} todo${todos.length === 1 ? "" : "s"}:\n${lines.join("\n")}` : "Cleared the todo list." };
}

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  write({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  write({ jsonrpc: "2.0", id, error: { code, message } });
}

function replyResultError(id, message) {
  reply(id, { content: message, isError: true });
}

// Requests this plugin sends to the pigo host (currently only ui/ask) while a
// tool call is in flight. pigo answers them on the same stdio stream.
let hostSeq = 0;
const pendingHost = new Map();

function hostRequest(method, params) {
  const id = `pstack-${++hostSeq}`;
  return new Promise((resolve, reject) => {
    pendingHost.set(id, { resolve, reject });
    write({ jsonrpc: "2.0", id, method, params });
  });
}

async function callAskUserQuestion(args) {
  const questions = Array.isArray(args?.questions) ? args.questions : [];
  const answers = [];
  let dismissed = false;
  for (const q of questions) {
    if (!q || typeof q.question !== "string") continue;
    const options = Array.isArray(q.options)
      ? q.options.filter((opt) => opt && typeof opt.label === "string").map((opt) => ({ label: opt.label, ...(opt.description ? { description: String(opt.description) } : {}) }))
      : [];
    let res;
    try {
      res = await hostRequest("ui/ask", {
        ...(q.header ? { header: String(q.header) } : {}),
        question: q.question,
        ...(options.length ? { options } : {}),
        multiSelect: Boolean(q.multiSelect),
      });
    } catch (error) {
      return {
        content: `ask_user_question needs an interactive UI, and this session's host refused the question (${error.message}). Ask the user in plain text instead and wait for the reply.`,
        isError: true,
      };
    }
    if (!res || res.cancelled || typeof res.answer !== "string" || res.answer === "") {
      dismissed = true;
      break;
    }
    answers.push({ question: q.question, answer: res.answer });
  }
  const text = answers.map((a) => `"${a.question}"="${a.answer}"`).join(", ");
  const prefix = answers.length ? `User has answered your questions: ${text}. ` : "";
  if (dismissed) {
    return {
      content:
        prefix +
        (answers.length
          ? "The user dismissed the remaining questions without answering."
          : "The user dismissed the question without answering."),
    };
  }
  return { content: `${prefix}You can now continue with the user's answers in mind.` };
}

async function callTool(name, args) {
  switch (name) {
    case "skill":
      return callSkill(args);
    case "todo_write":
      return callTodoWrite(args);
    case "ask_user_question":
      return callAskUserQuestion(args);
    default:
      return { content: `unknown tool ${JSON.stringify(name)}`, isError: true };
  }
}

function handle(message) {
  const { id, method, params } = message;
  if (method === undefined && id !== undefined) {
    const waiter = pendingHost.get(id);
    if (waiter) {
      pendingHost.delete(id);
      if (message.error) waiter.reject(new Error(message.error.message || "host request failed"));
      else waiter.resolve(message.result);
    }
    return;
  }
  if (method === "initialize") {
    if (id !== undefined) reply(id, MANIFEST);
    return;
  }
  if (method === "shutdown") {
    process.exit(0);
  }
  if (method === "event") return; // notifications need no reply
  if (method === "tools/call") {
    if (id === undefined) return;
    // Tool calls run asynchronously so a ui/ask request can be answered while
    // the line reader stays free for the host's response.
    callTool(params?.name, params?.arguments ?? {})
      .then((result) => reply(id, result))
      .catch((error) => replyResultError(id, `tool call failed: ${error.message}`));
    return;
  }
  if (id !== undefined) replyError(id, -32601, `method not found: ${method}`);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    process.stderr.write(`pstack pigo plugin: invalid JSON: ${error.message}\n`);
    return;
  }
  handle(message);
});
lines.on("close", () => process.exit(0));
