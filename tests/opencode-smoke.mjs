#!/usr/bin/env node
// Exercise the checkout's OpenCode 2 plugin against a real opencode binary and
// a loopback stub model, with no API calls or sign-in.
//
//   node tests/opencode-smoke.mjs
//   OPENCODE=/path/to/opencode node tests/opencode-smoke.mjs
//   KEEP=1 node tests/opencode-smoke.mjs  # keep the temp dir; a failed run always keeps it
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pluginDir = join(repoRoot, "plugins", "pstack", "opencode");
const bin = process.env.OPENCODE || "opencode";
const keep = process.env.KEEP === "1";

function sseReply() {
  const chunk = (delta, finish = null) => ({
    id: "probe",
    object: "chat.completion.chunk",
    created: 1,
    model: "probe",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  return [chunk({ role: "assistant", content: "DONE" }), chunk({}, "stop")]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("") + "data: [DONE]\n\n";
}

function runCommand(argv, { cwd, env, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timeout after ${timeoutMs}ms: ${argv.join(" ")}`));
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function findTool(bodies, name) {
  for (const body of bodies) {
    for (const tool of body.tools ?? []) {
      const fn = tool.function ?? tool;
      if (fn.name === name) return fn;
    }
  }
  return null;
}

const rawRoot = mkdtempSync(join(tmpdir(), "pstack-opencode-smoke-"));
const root = realpathSync(rawRoot);
const home = join(root, "home");
const work = join(root, "work");
const configHome = join(root, "xdg", "config");
const opencodeConfigDir = join(configHome, "opencode");
for (const dir of [
  home,
  work,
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
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(sseReply());
  });
});

let failed = false;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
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

  // 1. Version check.
  const ver = await runCommand([bin, "--version"], { cwd: work, env });
  assert.equal(ver.code, 0, `opencode --version failed: ${ver.stderr}`);
  const versionMatch = /\d+\.\d+\.\d+[\w.-]*/.exec(ver.stdout);
  assert.ok(versionMatch, `unexpected --version output: ${JSON.stringify(ver.stdout)}`);
  console.log(`opencode ${versionMatch[0]} (${bin})`);

  // 2. Live run with plugin enabled: routing hook + skills + agents.
  const run1 = await runCommand([bin, "run", "--standalone", "--auto", "--model", "probe/probe", "Say DONE."], {
    cwd: work,
    env,
  });
  assert.equal(run1.code, 0, `enabled run failed (exit ${run1.code}):\n${run1.stdout}\n${run1.stderr}`);
  const firstPayload = JSON.stringify(requests);
  assert.ok(firstPayload.includes("You have pstack."), "routing mandate missing from enabled run");
  assert.ok(firstPayload.includes("references/opencode-tools.md"), "mapping pointer missing from enabled run");
  assert.ok(firstPayload.includes("pstack-poteto-mode"), "bundled pstack-poteto-mode skill missing from enabled run");
  assert.ok(firstPayload.includes("pstack:poteto-agent"), "bundled pstack:poteto-agent subagent missing from enabled run");

  // 3. subagent tool schema matches opencode-tools.md's documented contract.
  const subagent = findTool(requests, "subagent");
  assert.ok(subagent, "subagent tool missing from OpenCode request");
  const props = subagent.parameters?.properties ?? {};
  for (const name of ["agent", "description", "prompt", "model", "sessionID"]) {
    assert.ok(Object.hasOwn(props, name), `subagent tool missing expected parameter: ${name}`);
  }
  assert.match(props.model?.description ?? "", /providerID\/modelID#variant/, "subagent.model description no longer documents providerID/modelID#variant");
  for (const absent of ["run_in_background", "readonly", "directory"]) {
    assert.ok(!Object.hasOwn(props, absent), `subagent tool unexpectedly gained Claude-only parameter: ${absent}`);
  }
  console.log(`PASS: plugin loaded, routing mandate + skill/agent registration + subagent schema verified (${requests.length} requests)`);

  // 4. Session listing (JSON) matches the run directory.
  const list = await runCommand([bin, "session", "list", "--standalone", "--format", "json"], { cwd: work, env });
  assert.equal(list.code, 0, `session list failed: ${list.stderr}`);
  const sessions = JSON.parse(list.stdout);
  assert.ok(Array.isArray(sessions) && sessions.length >= 1, `expected >=1 session, got: ${list.stdout}`);
  const session = sessions.find((entry) => entry.directory === work);
  assert.ok(session, `no session for ${work} in: ${list.stdout}`);
  assert.equal(typeof session.id, "string");
  assert.equal(typeof session.updated, "number");

  // 5. Session export returns matching info.id and info.location.directory.
  const exported = await runCommand([bin, "session", "export", "--standalone", session.id], { cwd: work, env });
  assert.equal(exported.code, 0, `session export failed: ${exported.stderr}`);
  const exportedJson = JSON.parse(exported.stdout);
  assert.equal(exportedJson.info?.id, session.id, "exported session info.id mismatch");
  assert.equal(exportedJson.info?.location?.directory, work, "exported session info.location.directory mismatch");
  console.log(`PASS: session list + export verified (${session.id})`);

  // 6. Models listing and `session hook: off` override.
  const models = await runCommand([bin, "models", "--standalone"], { cwd: work, env });
  assert.equal(models.code, 0, `models command failed: ${models.stderr}`);
  assert.ok(models.stdout.includes("probe/probe"), `expected probe/probe in models output:\n${models.stdout}`);

  requests.length = 0;
  writeFileSync(join(opencodeConfigDir, "pstack-models.md"), "session hook: off\n");
  const run2 = await runCommand([bin, "run", "--standalone", "--auto", "--model", "probe/probe", "--archived", "Say DONE."], {
    cwd: work,
    env,
  });
  assert.equal(run2.code, 0, `hook-off run failed (exit ${run2.code}):\n${run2.stdout}\n${run2.stderr}`);
  const secondPayload = JSON.stringify(requests);
  assert.ok(!secondPayload.includes("You have pstack."), "routing mandate leaked when session hook: off is set");
  assert.ok(secondPayload.includes("pstack-poteto-mode"), "bundled skills disappeared when session hook: off is set");
  assert.ok(secondPayload.includes("pstack:poteto-agent"), "bundled agents disappeared when session hook: off is set");
  console.log("PASS: models list and session hook: off verified");
} catch (error) {
  failed = true;
  console.error(`FAIL: ${error.message}`);
  console.error(`Kept temp dir: ${root}`);
  process.exitCode = 1;
} finally {
  server.close();
  if (!failed && !keep) {
    rmSync(root, { recursive: true, force: true });
  } else if (!failed && keep) {
    console.log(`Kept temp dir: ${root}`);
  }
}
