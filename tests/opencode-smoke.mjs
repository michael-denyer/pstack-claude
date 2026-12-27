#!/usr/bin/env node
// Exercise the checkout's OpenCode 2 plugin against a real opencode 2.x binary
// and a loopback stub model, with no API calls or sign-in.
// Tested against OpenCode 2.4.6 on macOS.
//
//   node tests/opencode-smoke.mjs
//   OPENCODE=/path/to/opencode node tests/opencode-smoke.mjs
//   KEEP=1 node tests/opencode-smoke.mjs  # keep the temp dir; a failed run always keeps it
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROMPT = "Say DONE.";
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pluginRoot = join(repoRoot, "plugins", "pstack");
const pluginDir = join(pluginRoot, "opencode");
const rawBin = process.env.OPENCODE || "opencode";
const bin = /[\\/]/.test(rawBin) ? resolve(rawBin) : rawBin;
const keep = process.env.KEEP === "1";

const expectedSkillIds = ["pstack-setup-pstack"];

const expectedAgentIds = readdirSync(join(pluginRoot, "agents"))
  .filter((name) => name.endsWith(".md"))
  .map((name) => {
    const text = readFileSync(join(pluginRoot, "agents", name), "utf8");
    const match = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(text);
    assert.ok(match, `missing name in frontmatter: plugins/pstack/agents/${name}`);
    return `pstack:${match[1].trim()}`;
  })
  .sort();

function sseReply(skill) {
  const chunk = (delta, finish = null) => ({
    id: "probe",
    object: "chat.completion.chunk",
    created: 1,
    model: "probe",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const delta = skill ? {
    role: "assistant",
    tool_calls: [{
      index: 0,
      id: `call_${skill}`,
      type: "function",
      function: { name: "skill", arguments: JSON.stringify({ id: skill }) },
    }],
  } : { role: "assistant", content: "DONE" };
  return [chunk(delta), chunk({}, skill ? "tool_calls" : "stop")]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("") + "data: [DONE]\n\n";
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("\n");
  return "";
}

function systemText(body) {
  return (body.messages ?? [])
    .filter((msg) => msg.role === "system")
    .map((msg) => messageText(msg.content))
    .join("\n");
}

function toolResults(body) {
  return (body.messages ?? []).filter((msg) => msg.role === "tool").map((msg) => messageText(msg.content));
}

function findTool(body, name) {
  for (const tool of body.tools ?? []) {
    const fn = tool.function ?? tool;
    if (fn.name === name) return fn;
  }
  return null;
}

function completionRequest(bodies, prompt) {
  const req = bodies.find(
    (body) =>
      (body.tools?.length ?? 0) > 0 &&
      (body.messages ?? []).some((msg) => msg.role === "user" && messageText(msg.content).includes(prompt)),
  );
  assert.ok(req, `no tool-bearing completion request for ${JSON.stringify(prompt)} among ${bodies.length} requests`);
  return req;
}

function assertCatalog(req, label) {
  const sys = systemText(req);
  const listedSkills = Array.from(sys.matchAll(/<id>(pstack-[^<]+)<\/id>/g), (match) => match[1]);
  assert.deepEqual(listedSkills, expectedSkillIds, `${label}: PStack skills in the OpenCode system catalog`);

  const subagent = findTool(req, "subagent");
  assert.ok(subagent, `${label}: subagent tool missing from completion request`);
  const missingAgents = expectedAgentIds.filter((id) => !(subagent.description ?? "").includes(`- ${id}:`));
  assert.deepEqual(missingAgents, [], `${label}: missing agents from subagent tool description: ${missingAgents.join(", ")}`);
  return { sys, subagent };
}

const rawRoot = mkdtempSync(join(tmpdir(), "pstack-opencode-smoke-"));
const root = realpathSync(rawRoot);
const home = join(root, "home");
const work = join(root, "work");
const evidence = join(root, "evidence");
const configHome = join(root, "xdg", "config");
const opencodeConfigDir = join(configHome, "opencode");
for (const dir of [
  home,
  work,
  evidence,
  opencodeConfigDir,
  join(root, "xdg", "data"),
  join(root, "xdg", "cache"),
  join(root, "xdg", "state"),
]) {
  mkdirSync(dir, { recursive: true });
}

const env = {
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: configHome,
  XDG_DATA_HOME: join(root, "xdg", "data"),
  XDG_CACHE_HOME: join(root, "xdg", "cache"),
  XDG_STATE_HOME: join(root, "xdg", "state"),
  NO_COLOR: "1",
  TERM: "dumb",
};

function runCommand(label, argv, timeoutMs = 60_000) {
  return new Promise((resolveCmd, rejectCmd) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const saveEvidence = () => {
      writeFileSync(join(evidence, `${label}.stdout`), stdout);
      writeFileSync(join(evidence, `${label}.stderr`), stderr);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      saveEvidence();
      rejectCmd(new Error(`${label}: timeout after ${timeoutMs}ms: ${argv.join(" ")}`));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      saveEvidence();
      rejectCmd(new Error(`${label}: failed to spawn ${argv[0]}: ${error.message}`));
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      saveEvidence();
      resolveCmd({ code, signal, stdout, stderr });
    });
  });
}

let activeLabel = "requests";
const requests = [];
const server = createServer((req, res) => {
  let data = "";
  req.on("data", (chunk) => (data += chunk));
  req.on("end", () => {
    if (req.method !== "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "probe", object: "model", created: 0, owned_by: "probe" }] }));
      return;
    }
    try {
      requests.push(JSON.parse(data));
    } catch {
      requests.push({ raw: data });
    }
    writeFileSync(join(evidence, `${activeLabel}-requests.json`), `${JSON.stringify(requests, null, 2)}\n`);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const body = requests.at(-1);
    const results = toolResults(body);
    let skill;
    if (findTool(body, "skill")) {
      if (activeLabel === "enabled" && results.length === 0) skill = "pstack-poteto-mode";
      if (activeLabel === "enabled" && results.length === 1 && results[0].includes("# Poteto mode")) skill = "pstack-how";
      if (activeLabel === "hook-off" && results.length === 0) skill = "pstack-how";
    }
    res.end(sseReply(skill));
  });
});

let failed = false;
try {
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const { port } = server.address();

  writeFileSync(
    join(opencodeConfigDir, "opencode.json"),
    `${JSON.stringify({
      plugins: [pluginDir],
      provider: {
        probe: {
          npm: "@ai-sdk/openai-compatible",
          name: "Probe",
          options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "dummy" },
          models: { probe: { name: "Probe" } },
        },
      },
    }, null, 2)}\n`,
  );

  // 1. Version check (must be OpenCode 2.x).
  const ver = await runCommand("version", [bin, "--version"], 15_000);
  assert.equal(ver.code, 0, `opencode --version failed: ${ver.stderr}`);
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(ver.stdout)?.[0];
  assert.ok(version, `unexpected --version output: ${JSON.stringify(ver.stdout)}`);
  assert.ok(version.startsWith("2."), `expected OpenCode 2.x, got ${version} (${bin})`);
  console.log(`opencode ${version} (${bin})`);

  const runArgs = [bin, "run", "--standalone", "--auto", "--model", "probe/probe", PROMPT];

  // 2. Live run with plugin enabled: mandate and discoverable skill in system message, bundled agents, and reply text.
  activeLabel = "enabled";
  const run1 = await runCommand("enabled", runArgs);
  assert.equal(run1.code, 0, `enabled run failed (exit ${run1.code}):\n${run1.stdout}\n${run1.stderr}`);
  assert.ok(run1.stdout.includes("DONE"), `enabled run did not print stub reply DONE:\n${run1.stdout}`);
  const req1 = completionRequest(requests, PROMPT);
  const { sys: sys1, subagent } = assertCatalog(req1, "enabled");
  assert.ok(sys1.includes("You have pstack."), "routing mandate missing from enabled system message");
  assert.ok(sys1.includes("references/opencode-tools.md"), "mapping pointer missing from enabled system message");
  const routed = requests.flatMap(toolResults);
  assert.ok(routed.some((text) => text.includes("# Poteto mode") && text.includes("references/opencode-tools.md")), "named Poteto load did not return its instructions");
  assert.ok(routed.some((text) => text.includes("# How")), "named pstack-how load failed after Poteto");
  console.log("PASS: startup mandate, named Poteto load, and named pstack-how load");

  // 3. subagent tool schema matches opencode-tools.md's documented contract.
  const props = subagent.parameters?.properties ?? {};
  for (const name of ["agent", "description", "prompt", "model", "sessionID"]) {
    assert.ok(Object.hasOwn(props, name), `subagent tool missing expected parameter: ${name}`);
  }
  assert.match(props.model?.description ?? "", /providerID\/modelID#variant/, "subagent.model description no longer documents providerID/modelID#variant");
  for (const absent of ["run_in_background", "readonly", "directory"]) {
    assert.ok(!Object.hasOwn(props, absent), `subagent tool unexpectedly gained Claude-only parameter: ${absent}`);
  }
  console.log(
    `PASS: plugin loaded, mandate + ${expectedSkillIds.join(", ")} + ${expectedAgentIds.length} agents + subagent schema verified (${requests.length} requests)`,
  );

  // 4. Session listing (JSON) matches the run directory.
  const list = await runCommand("session-list", [bin, "session", "list", "--standalone", "--format", "json"]);
  assert.equal(list.code, 0, `session list failed: ${list.stderr}`);
  const sessions = JSON.parse(list.stdout);
  assert.ok(Array.isArray(sessions) && sessions.length >= 1, `expected >=1 session, got: ${list.stdout}`);
  const session = sessions.find((entry) => entry.directory === work);
  assert.ok(session, `no session for ${work} in: ${list.stdout}`);
  assert.equal(typeof session.id, "string");
  assert.equal(typeof session.updated, "number");

  // 5. Session export returns matching metadata and exported conversation turns.
  const exported = await runCommand("session-export", [bin, "session", "export", "--standalone", session.id]);
  assert.equal(exported.code, 0, `session export failed: ${exported.stderr}`);
  const exportedJson = JSON.parse(exported.stdout);
  assert.equal(exportedJson.info?.id, session.id, "exported session info.id mismatch");
  assert.equal(exportedJson.info?.location?.directory, work, "exported session info.location.directory mismatch");
  const exportedText = JSON.stringify(exportedJson.messages ?? exportedJson);
  assert.ok(exportedText.includes(PROMPT), "exported session missing user prompt");
  assert.ok(exportedText.includes("DONE"), "exported session missing assistant reply");
  console.log(`PASS: session list + export metadata and conversation verified (${session.id})`);

  // 6. Models listing and `session hook: off` override with identical run flags.
  const models = await runCommand("models", [bin, "models", "--standalone"]);
  assert.equal(models.code, 0, `models command failed: ${models.stderr}`);
  assert.ok(models.stdout.includes("probe/probe"), `expected probe/probe in models output:\n${models.stdout}`);

  requests.length = 0;
  activeLabel = "hook-off";
  writeFileSync(join(opencodeConfigDir, "pstack-models.md"), "session hook: off\n");
  const run2 = await runCommand("hook-off", runArgs);
  assert.equal(run2.code, 0, `hook-off run failed (exit ${run2.code}):\n${run2.stdout}\n${run2.stderr}`);
  assert.ok(run2.stdout.includes("DONE"), `hook-off run did not print stub reply DONE:\n${run2.stdout}`);
  const req2 = completionRequest(requests, PROMPT);
  const { sys: sys2 } = assertCatalog(req2, "hook-off");
  assert.ok(!sys2.includes("You have pstack."), "routing mandate leaked when session hook: off is set");
  assert.ok(requests.flatMap(toolResults).some((text) => text.includes("# How")), "direct named pstack-how load failed with the hook off");
  console.log(`PASS: models list and session hook: off verified (${expectedSkillIds.join(", ")} and ${expectedAgentIds.length} agents kept)`);
} catch (error) {
  failed = true;
  console.error(`FAIL: ${error.message}`);
  console.error(`Kept temp dir (evidence in ${evidence}): ${root}`);
  process.exitCode = 1;
} finally {
  server.close();
  if (!failed && !keep) {
    rmSync(root, { recursive: true, force: true });
  } else if (!failed && keep) {
    console.log(`Kept temp dir (evidence in ${evidence}): ${root}`);
  }
}
