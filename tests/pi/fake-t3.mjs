// A T3 Code MCP server for the tests that talk to one: `useFakeT3` in each file, then `fakeT3(tools)` in a test.
import { afterEach } from "bun:test";

export const T3_ENV = ["T3_MCP_URL", "T3_MCP_BEARER_TOKEN"];

export const reply = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
export const failure = (message) => ({ content: [{ type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure", message }) }], isError: true });
export const delegated = { taskId: "task-1", childThreadId: "thread-1", childRunId: "run-1" };

const sse = (reply) => `event: message\ndata: ${JSON.stringify(reply)}\n\n`;

// Each file that calls this gets its own cleanup: an afterEach registered here at load would run for the first importer only.
export function useFakeT3() {
  const saved = Object.fromEntries(T3_ENV.map((name) => [name, process.env[name]]));
  let server;
  afterEach(() => {
    server?.stop(true);
    server = undefined;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  return function fakeT3(tools, frame = sse) {
    const calls = [];
    server?.stop(true);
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
  };
}

const levels = (...values) => [{ id: "thinking", values }];
const ALL_LEVELS = levels("low", "medium", "high", "xhigh", "max");
export const capabilities = () =>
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

export const completing = (summary = "the answer") => ({
  orchestrator_capabilities: capabilities,
  delegate_task: () => reply(delegated),
  t3_thread_send: () => reply({ taskId: "task-2", runId: "run-2", delivery: "started" }),
  t3_thread_wait: () => reply({ status: "completed", timedOut: false }),
  task_status: () => reply({ status: "completed", summary }),
});
