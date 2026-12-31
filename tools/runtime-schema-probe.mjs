#!/usr/bin/env node
// Record the tools a runtime's CLI sends its model. The probe runs the CLI
// headless in a throwaway home against a loopback stub model, keeps every
// request the CLI sends, and prints a snapshot: each tool's parameter paths
// and enum values, both across the probe and per variant when they differ. tools/runtime-schemas.mjs
// checks the mapping files against these snapshots.
//
//   node tools/runtime-schema-probe.mjs <grok|codex|agy|freehand|opencode|pigo> <binary> > /tmp/<id>.json && mv /tmp/<id>.json tools/runtime-schemas/<id>.json
//
// The stub answers each request with "DONE", so no model call is made and no
// account is needed. It imports only node: built-ins, so it runs as-is inside
// a container, which is where the Antigravity probe runs (CONTRIBUTING.md).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PROMPT = "Say DONE.";

// Each probe names the runtime as RUNTIMES does, and the configurations it
// runs. A tool that only some variants send records which ones.
const PROBES = {
  grok: {
    runtime: "Grok Build",
    variants: {
      default: {},
      // grok.md: send_subagent_message is off by default.
      "active-agent-messages": { env: { GROK_ACTIVE_AGENT_MESSAGES: "1" } },
    },
    setup({ bin, root, port, variant }) {
      const grokHome = join(root, "home", ".grok");
      mkdirSync(grokHome, { recursive: true });
      writeFileSync(
        join(grokHome, "config.toml"),
        `[models]\ndefault = "probe"\n[model.probe]\nmodel = "probe"\nbase_url = "http://127.0.0.1:${port}/v1"\n` +
          `api_key = "dummy"\napi_backend = "chat_completions"\ncontext_window = 100000\n`,
      );
      return {
        argv: [bin, "-p", PROMPT, "-m", "probe", "--output-format", "json", "--always-approve", "--no-wait-for-background"],
        env: {
          GROK_HOME: grokHome,
          GROK_MODELS_BASE_URL: `http://127.0.0.1:${port}/v1`,
          XAI_API_KEY: "dummy",
          GROK_TELEMETRY_DISABLED: "1",
          ...variant.env,
        },
      };
    },
  },
  codex: {
    runtime: "Codex",
    // The slugs codex-tools.md's Model names section names, which Codex knows
    // and gives its code-mode tools, and one it does not know, which falls
    // back to its default metadata and the classic tools.
    variants: Object.fromEntries(
      ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna", "unlisted-model"].map((model) => [model, { model }]),
    ),
    setup({ bin, root, port, variant }) {
      const codexHome = join(root, "codex-home");
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(
        join(codexHome, "config.toml"),
        `model = "${variant.model}"\nmodel_provider = "probe"\n[model_providers.probe]\nname = "probe"\n` +
          `base_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`,
      );
      return { argv: [bin, "exec", "--skip-git-repo-check", PROMPT], env: { CODEX_HOME: codexHome } };
    },
  },
  agy: {
    runtime: "Antigravity",
    variants: { default: {} },
    setup({ bin, root, port }) {
      const settings = join(root, "home", ".gemini", "antigravity-cli");
      mkdirSync(settings, { recursive: true });
      writeFileSync(join(settings, "settings.json"), `{"modelProvider":"gemini"}\n`);
      return {
        argv: [bin, "-p", PROMPT],
        env: { GEMINI_API_KEY: "dummy", GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}` },
      };
    },
  },
  freehand: {
    runtime: "Freehand",
    variants: { default: {} },
    setup({ bin, root, port }) {
      return {
        argv: [
          bin, "-p", PROMPT, "--provider", "openai-chat", "--model", "probe",
          "--api-base", `http://127.0.0.1:${port}/v1`, "--api-key-env", "PSTACK_PROBE_KEY",
        ],
        env: { FREEHAND_HOME: join(root, "freehand-home"), PSTACK_PROBE_KEY: "dummy" },
      };
    },
  },
  pigo: {
    runtime: "pigo",
    variants: { default: {} },
    setup({ bin, root, port }) {
      return {
        argv: [
          bin, "-p", PROMPT, "--model", "probe", "--base-url", `http://127.0.0.1:${port}/v1`,
          "--protocol", "openai", "--api-key", "dummy", "--approve",
        ],
        env: { PIGO_HOME: join(root, "pigo-home") },
      };
    },
  },
  opencode: {
    runtime: "OpenCode 2",
    variants: { default: {} },
    checkVersion(version, bin) {
      if (!version.startsWith("2.")) {
        throw new Error(`${bin} is OpenCode ${version}; this probe requires OpenCode 2.x`);
      }
    },
    setup({ bin, root, port }) {
      const configDir = join(root, "xdg", "config", "opencode");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(
        join(configDir, "opencode.json"),
        `${JSON.stringify({
          provider: {
            probe: {
              npm: "@ai-sdk/openai-compatible",
              name: "Probe",
              options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "dummy" },
              models: { probe: { name: "Probe" } },
            },
          },
        })}\n`,
      );
      return {
        argv: [bin, "run", "--standalone", "--auto", "--model", "probe/probe", "--archived", PROMPT],
        env: {},
      };
    },
  },
};

// One stub for every wire format the probes meet, picked by request path.
function stubReply(path) {
  const sse = (events) => events.map((e) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("");
  if (path.includes("chat/completions")) {
    const chunk = (delta, finish = null) => ({
      id: "probe",
      object: "chat.completion.chunk",
      created: 1,
      model: "probe",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    return `${sse([chunk({ role: "assistant", content: "DONE" }), chunk({}, "stop")])}data: [DONE]\n\n`;
  }
  if (path.includes("/responses")) {
    const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
    return sse([
      { type: "response.created", response: { id: "probe" } },
      {
        type: "response.output_item.done",
        item: { type: "message", role: "assistant", id: "probe", content: [{ type: "output_text", text: "DONE" }] },
      },
      { type: "response.completed", response: { id: "probe", usage } },
    ]);
  }
  const candidate = {
    candidates: [{ content: { role: "model", parts: [{ text: "DONE" }] }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  };
  return path.includes("streamGenerateContent") ? `data: ${JSON.stringify(candidate)}\n\n` : JSON.stringify(candidate);
}

async function runVariant(probe, bin, label, variant) {
  const bodies = [];
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "probe", object: "model", created: 0, owned_by: "probe" }], models: [] }));
        return;
      }
      try {
        bodies.push(JSON.parse(data));
      } catch {
        process.stderr.write(`${label}: a ${req.url} request body is not JSON\n`);
      }
      const reply = stubReply(req.url);
      res.writeHead(200, { "Content-Type": reply.startsWith("{") ? "application/json" : "text/event-stream" });
      res.end(reply);
    });
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const root = mkdtempSync(join(tmpdir(), `runtime-schema-${label}-`));
  try {
    const home = join(root, "home");
    const work = join(root, "work");
    for (const dir of [home, work, join(root, "xdg")]) mkdirSync(dir, { recursive: true });
    const { argv, env } = probe.setup({ bin, root, port: server.address().port, variant });
    const child = spawn(argv[0], argv.slice(1), {
      cwd: work,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: join(root, "xdg", "config"),
        XDG_DATA_HOME: join(root, "xdg", "data"),
        XDG_CACHE_HOME: join(root, "xdg", "cache"),
        XDG_STATE_HOME: join(root, "xdg", "state"),
        NO_COLOR: "1",
        TERM: "dumb",
        ...env,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const { code, signal } = await new Promise((resolveChild, rejectChild) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), 150_000);
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectChild(new Error(`${label}: failed to spawn ${argv[0]}: ${error.message}; kept ${root}`));
      });
      child.once("close", (exitCode, exitSignal) => {
        clearTimeout(timer);
        resolveChild({ code: exitCode, signal: exitSignal });
      });
    });
    const found = bodies.flatMap(requestTools);
    if (code !== 0 || !found.length) {
      const status = signal ? `signal ${signal}` : `exit ${code}`;
      throw new Error(`${label}: ${status}, ${bodies.length} requests, ${found.length} tools; kept ${root}\n${output.slice(-2000)}`);
    }
    rmSync(root, { recursive: true, force: true });
    process.stderr.write(`${label}: exit 0, ${bodies.length} requests, ${new Set(found.map((t) => t.name)).size} tools\n`);
    return found;
  } finally {
    server.close();
  }
}

// The tool list of one request, in any of the three wire formats: OpenAI
// chat completions, OpenAI Responses (with namespaces, and the tools Codex
// lists to the model inside its code-mode `exec` tool), and Gemini.
export function requestTools(body) {
  const lists = [body.tools, ...(body.input ?? []).filter((item) => item?.type === "additional_tools").map((item) => item.tools)];
  return lists.flatMap((list) => [...toolEntries(list ?? [])]);
}

function* toolEntries(list) {
  for (const tool of list) {
    if (tool.functionDeclarations) {
      for (const d of tool.functionDeclarations) yield { name: d.name, schema: d.parametersJsonSchema ?? d.parameters };
    } else if (tool.type === "namespace") {
      yield* toolEntries(tool.tools ?? []);
    } else if (tool.function) {
      yield { name: tool.function.name, schema: tool.function.parameters };
    } else if (tool.name) {
      yield { name: tool.name, schema: tool.parameters };
      if (tool.type === "custom") yield* codeModeTools(tool.description ?? "");
    } else if (tool.type) {
      // A hosted tool such as { "type": "web_search" } carries no name.
      yield { name: tool.type };
    }
  }
}

// Codex declares each tool its `exec` tool can call as TypeScript:
//   declare const tools: { create_goal(args: {
//     // comment
//     objective: string;
//     token_budget?: number;
//   }): Promise<unknown>; };
// A tool that takes `input: string` has no parameters.
function* codeModeTools(description) {
  for (const match of description.matchAll(/declare const tools: \{ (\w+)\(/g)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    for (; i < description.length && depth > 0; i++) {
      if ("({[".includes(description[i])) depth++;
      else if (")}]".includes(description[i])) depth--;
    }
    const args = description.slice(start, i - 1);
    const object = /^\s*\w+\??: \{/.exec(args);
    const params = [];
    if (object) {
      let level = 0;
      for (const line of args.slice(object[0].length - 1).split("\n")) {
        const key = /^\s*(\w+)\??:/.exec(line);
        if (level === 1 && key && !line.trim().startsWith("//")) params.push(key[1]);
        for (const c of line.replace(/\/\/.*/, "")) {
          if ("({[".includes(c)) level++;
          else if (")}]".includes(c)) level--;
        }
      }
    }
    yield { name: match[1], schema: { properties: Object.fromEntries(params.map((p) => [p, {}])) } };
  }
}

// Each property path in a JSON schema, with `parent.child` for nested objects
// and array items, and the enum values a path allows.
function flatten(schema, prefix, out) {
  if (!schema || typeof schema !== "object") return out;
  if (prefix && Array.isArray(schema.enum)) {
    out.enums[prefix] = [...new Set([...(out.enums[prefix] ?? []), ...schema.enum.filter((v) => v !== null).map(String)])].sort();
  }
  for (const key of ["anyOf", "oneOf", "allOf"]) for (const sub of schema[key] ?? []) flatten(sub, prefix, out);
  flatten(schema.items, prefix, out);
  for (const [name, sub] of Object.entries(schema.properties ?? {})) {
    const path = prefix ? `${prefix}.${name}` : name;
    out.params.add(path);
    flatten(sub, path, out);
  }
  return out;
}

export function snapshot(runtime, version, byVariant, id) {
  const labels = Object.keys(byVariant);
  const tools = new Map();
  const byMode = new Map();
  const newSchema = () => ({ params: new Set(), enums: Object.create(null) });
  for (const [label, found] of Object.entries(byVariant)) {
    const mode = new Map();
    byMode.set(label, mode);
    for (const { name, schema } of found) {
      if (!tools.has(name)) tools.set(name, { ...newSchema(), variants: new Set() });
      if (!mode.has(name)) mode.set(name, newSchema());
      flatten(schema, "", tools.get(name));
      flatten(schema, "", mode.get(name));
      tools.get(name).variants.add(label);
    }
  }
  const sorted = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));
  const serialize = ({ params, enums }) => ({
    params: [...params].sort(),
    ...(Object.keys(enums).length ? { enums: sorted(Object.entries(enums)) } : {}),
  });
  const union = new Map([...tools].map(([name, spec]) => [name, serialize(spec)]));
  const modes = [...byMode.values()];
  const variantSchemas = [];
  for (const [label, mode] of byMode) {
    const entries = [...mode].map(([name, spec]) => [name, serialize(spec)]);
    const differences = entries.filter(([name, spec]) => JSON.stringify(spec) !== JSON.stringify(union.get(name)));
    if (differences.length) variantSchemas.push([label, sorted(differences)]);
  }
  return {
    ...(id ? { id } : {}),
    runtime,
    version,
    probed: new Date().toISOString().slice(0, 10),
    variants: labels,
    tools: sorted([...tools].map(([name, { variants }]) => {
      const spec = union.get(name);
      // Keep named enum values for prose references, and record where any
      // mode with the parameter also accepts values outside that list.
      const unrestrictedParams = Object.keys(spec.enums ?? {}).filter((path) => modes.some((mode) => {
        const schema = mode.get(name);
        return schema?.params.has(path) && !Object.hasOwn(schema.enums, path);
      }));
      return [name, {
        ...spec,
        ...(variants.size < labels.length ? { variants: labels.filter((label) => variants.has(label)) } : {}),
        ...(unrestrictedParams.length ? { unrestrictedParams } : {}),
      }];
    })),
    variantSchemas: Object.fromEntries(variantSchemas),
  };
}

async function main([key, rawBin]) {
  const probe = PROBES[key];
  if (!probe || !rawBin) {
    process.stderr.write(`usage: node tools/runtime-schema-probe.mjs <${Object.keys(PROBES).join("|")}> <binary>\n`);
    process.exit(2);
  }
  const bin = /[\\/]/.test(rawBin) ? resolve(rawBin) : rawBin;
  // --version runs under a throwaway home too, so no probe step reads or
  // writes the user's own config.
  const versionHome = mkdtempSync(join(tmpdir(), "runtime-schema-version-"));
  let versionResult;
  try {
    versionResult = spawnSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 15_000,
      env: { PATH: process.env.PATH, HOME: versionHome },
    });
  } finally {
    rmSync(versionHome, { recursive: true, force: true });
  }
  if (versionResult.error) {
    throw new Error(`${bin} --version failed: ${versionResult.error.message}`);
  }
  if (versionResult.status !== 0) {
    const why = versionResult.signal ? `signal ${versionResult.signal}` : `exit ${versionResult.status}`;
    throw new Error(`${bin} --version failed (${why}): ${(versionResult.stderr || versionResult.stdout || "").trim()}`);
  }
  const versionText = versionResult.stdout ?? "";
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(versionText)?.[0];
  if (!version) throw new Error(`no version in ${bin} --version: ${JSON.stringify(versionText)}`);
  probe.checkVersion?.(version, bin);
  const byVariant = {};
  for (const [label, variant] of Object.entries(probe.variants)) byVariant[label] = await runVariant(probe, bin, label, variant);
  process.stdout.write(`${JSON.stringify(snapshot(probe.runtime, version, byVariant, key), null, 2)}\n`);
}

// Not isMain from plugin.mjs: the container gets this one file.
if (process.argv[1]?.endsWith("runtime-schema-probe.mjs")) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
