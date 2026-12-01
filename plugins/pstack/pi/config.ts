import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const PARENT_MODEL_ALIASES = ["inherit-parent", "auto"];

// A parent passes it to each agent it starts, so the agent knows its depth.
export const DEPTH_FLAG = "pstack-depth";
// Under agentDir, holds each session's agent sessions and prompts. The worktree
// audit scans it by this name, so a rename must reach that script too.
export const PSTACK_STATE_DIR = "pstack";
// Under agentDir, beside the pstack-models.md sheet, holds the user's agent
// files. Not Pi's `agents`, which other subagent extensions read with their
// own frontmatter.
export const USER_AGENTS_DIR = "pstack-agents";

export interface Settings {
  pluginRoot: string;
  modelsFile: string;
  agentDir: string;
  pi: { command: string; args: string[] };
  // Layers below the main session: 0 there, 1 in its agents, and so on.
  readonly depth: number;
  killGraceMs: number;
  // How long a settled child gets to exit after its stdin closes. It covers a
  // nested child's own shutdown, which stops its agents with killGraceMs each.
  exitGraceMs: number;
}

const isBunVirtualPath = (path: string, execPath: string) => {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith("/$bunfs/")) return true;
  const runtime = win32.basename(execPath).toLowerCase();
  return !/^(node|bun)(\.exe)?$/.test(runtime) && /^[A-Za-z]:\/~BUN\//i.test(normalized);
};

// Pi re-runs itself for children when it can: the same runtime and CLI script,
// so a child never picks up a different pi from PATH.
export function piInvocation({ execPath = process.execPath, argv = process.argv, fileExists = existsSync }: {
  execPath?: string;
  argv?: string[];
  fileExists?: (path: string) => boolean;
} = {}): Settings["pi"] {
  const script = argv[1];
  if (script && !isBunVirtualPath(script, execPath) && fileExists(script)) {
    return { command: execPath, args: [script] };
  }
  const exe = win32.basename(execPath).toLowerCase();
  return /^(node|bun)(\.exe)?$/.test(exe) ? { command: "pi", args: [] } : { command: execPath, args: [] };
}

// readDepth is called on each use: pi parses extension flags after it loads
// the extension.
export function defaultSettings(readDepth: () => number, agentDir = process.env.PI_CODING_AGENT_DIR): Settings {
  const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  return {
    pluginRoot,
    modelsFile: join(pluginRoot, "models.json"),
    agentDir: agentDir || join(homedir(), ".pi", "agent"),
    pi: piInvocation(),
    get depth() {
      return readDepth();
    },
    killGraceMs: 5000,
    exitGraceMs: 30_000,
  };
}

interface Sheet {
  text: string;
  hookOff: boolean;
  // Leaves ask_user_question to another extension: Pi refuses to start when two
  // extensions register the same tool name.
  askToolOff: boolean;
  // Drops agent, send_message, list_agents, stop_agent and /pstack-agents for a
  // profile that delegates through another extension, such as pi-subagents.
  agentToolsOff: boolean;
  hcHost: boolean;
  t3Host: boolean;
  orcaHost: boolean;
  piModels: Map<string, string>;
}

export function parseSheet(text: string): Sheet {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const piModels = new Map<string, string>();
  for (const line of lines) {
    const m = /^pi models:\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    for (const pair of m[1].split(",")) {
      const [alias, id] = pair.split("=").map((s) => s.trim());
      if (alias && id) piModels.set(alias, id);
    }
  }
  return {
    text,
    hookOff: lines.some((l) => l === "session hook: off"),
    askToolOff: lines.some((l) => l === "pi ask tool: off"),
    agentToolsOff: lines.some((l) => l === "pi agent tools: off"),
    hcHost: lines.some((l) => l === "pi agent host: hc"),
    t3Host: lines.some((l) => l === "pi agent host: t3"),
    orcaHost: lines.some((l) => l === "pi agent host: orca"),
    piModels,
  };
}

// A sheet committed with the project replaces the user's in that project, as the
// Claude session hook does: the git root of the working directory, or the
// directory itself when git cannot say (not a repository, or no git).
// A directory's git root does not change within a process, so it is asked once;
// the sheet itself is read again on every call.
const gitRoots = new Map<string, string>();
export function projectRoot(cwd: string): string {
  const cached = gitRoots.get(cwd);
  if (cached !== undefined) return cached;
  let root = cwd;
  try {
    root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ETIMEDOUT") return cwd;
    // The directory itself is the root, as in the session hook.
  }
  gitRoots.set(cwd, root);
  return root;
}

function projectSheetFile(cwd: string): string | undefined {
  const file = join(projectRoot(cwd), ".claude", "pstack-models.md");
  return existsSync(file) ? file : undefined;
}

export function readSheet(agentDir: string, cwd?: string): Sheet | undefined {
  const file = (cwd ? projectSheetFile(cwd) : undefined) ?? join(agentDir, "pstack-models.md");
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    // An absent or unreadable sheet leaves the defaults in place, as the session hooks do.
    return undefined;
  }
  // Windows PowerShell 5.1's `>` writes UTF-16 LE with a byte-order mark. A
  // sheet that is not valid UTF-16 LE counts as absent, as in the session hooks.
  if (bytes[0] !== 0xff || bytes[1] !== 0xfe) return parseSheet(bytes.toString("utf8"));
  try {
    // ignoreBOM keeps the byte-order mark, so parseSheet drops exactly one, as for
    // UTF-8. A Node built without ICU throws here, and the sheet counts as absent.
    return parseSheet(new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

// The parts of models.json the extension reads; the generator checks the rest.
const singleModelTiers = Type.Object({ default: Type.String(), strongest: Type.String(), worker: Type.String() });
const modelsConfig = Type.Object({
  tiers: Type.Optional(singleModelTiers),
  codex: Type.Optional(singleModelTiers),
  available: Type.Array(Type.String()),
  efforts: Type.Array(Type.String()),
  pi: Type.Object({ fallback: Type.String(), models: Type.Record(Type.String(), Type.Record(Type.String(), Type.String())) }),
});

function readModels(modelsFile: string): Static<typeof modelsConfig> {
  const text = readFileSync(modelsFile, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`${modelsFile} is not valid JSON: ${(e as Error).message}`);
  }
  if (!Value.Check(modelsConfig, raw)) throw new Error(`${modelsFile} is not a pstack models file: it needs available[], efforts[] and pi.{fallback, models}.`);
  return raw;
}

// A model or effort value that is not valid, unlike a models.json that cannot be read.
export class InvalidValueError extends Error {}

// Returns the provider/id for --model, or undefined when the child should run
// on Pi's default because the parent model is unknown.
export function resolveModel(
  requested: string | undefined,
  settings: Settings,
  sheet: Sheet | undefined,
  parentModel: string | undefined,
  registry: Pick<ExtensionContext["modelRegistry"], "find">,
): string | undefined {
  if (!requested || PARENT_MODEL_ALIASES.includes(requested)) return parentModel;
  if (requested.includes("/")) return requested;
  const models = readModels(settings.modelsFile);
  if (!models.available.includes(requested)) {
    const valid = [...models.available, ...PARENT_MODEL_ALIASES, "<provider>/<model-id>"];
    throw new InvalidValueError(`Unknown model "${requested}". Valid values: ${valid.join(", ")}.`);
  }
  // Family names follow the provider the session is signed in to, so a ChatGPT
  // subscription gets OpenAI models without any configuration.
  const provider = parentModel?.split("/")[0] ?? "";
  const override = sheet?.piModels.get(requested);
  if (override) return override;
  if (provider === "openai" || provider === "openai-codex") {
    const tier = (["default", "strongest", "worker"] as const).find((name) => models.tiers?.[name] === requested);
    const preferred = tier && models.codex?.[tier];
    if (preferred && registry.find(provider, preferred)) return `${provider}/${preferred}`;
  }
  const table = models.pi.models[Object.hasOwn(models.pi.models, provider) ? provider : models.pi.fallback];
  const id = table[requested];
  if (!id) {
    throw new InvalidValueError(`No Pi model mapped for "${requested}": add a "pi models: ${requested}=<provider>/<id>" line to the override sheet.`);
  }
  return id;
}

export const GENERAL_PURPOSE = "general-purpose";

export interface AgentDefinition {
  // The agent file it was read from; general-purpose has none.
  file?: string;
  // When to use it, as the agent tool's type list shows it.
  description?: string;
  body: string;
  model?: string;
  effort?: string;
}

// The agent tool's effort parameter: one of models.json's levels.
export function checkEffort(effort: string, settings: Pick<Settings, "modelsFile">): string {
  const { efforts } = readModels(settings.modelsFile);
  if (!efforts.includes(effort)) throw new InvalidValueError(`effort "${effort}" is not one of ${efforts.join(", ")}`);
  return effort;
}
