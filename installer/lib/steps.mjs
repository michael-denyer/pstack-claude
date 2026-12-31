import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { which } from "./detect.mjs";
import { entryExists, stagePlugin, withoutNodeModules } from "./bundle.mjs";

export function describeStep(step) {
  switch (step.kind) {
    case "run":
      return `run: ${step.argv.join(" ")}`;
    case "copy":
      return `copy: ${step.from} -> ${step.to}`;
    case "stage":
      return `stage: ${step.from} -> ${step.to}${step.exclude?.length ? ` (without ${step.exclude.join(", ")})` : ""}${step.warning ? `\n    warning: ${step.warning}` : ""}`;
    case "link-skills":
      return `link each skill under ${step.from} into ${step.to}${step.warning ? `\n    warning: ${step.warning}` : ""}`;
    case "pigo-hooks":
      return `write the pstack SessionStart hook into ${step.path}`;
    case "pigo-plugin":
      return `install the pstack pigo plugin at ${step.to} and its config at ${step.config}`;
    case "manual":
      return ["in your agent session:", ...step.lines.map((l) => `    ${l}`)].join("\n");
  }
}

// A .cmd or .bat shim runs through cmd.exe (https://qntm.org/cmd). Each argument
// is quoted for the program's own parser, then each cmd.exe metacharacter gets a
// caret. Double quotes alone would still let cmd.exe expand %NAME%; with a caret
// before each %, the name it would look up ends in a caret and matches no
// variable. The shim's own expansion of %* or %~1 does not expand the text it
// inserts again, so one caret is enough, and a shim that reads %~1 gets the
// argument without carets. A path cannot hold the : of %NAME:a=b%.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const cmdEscape = (text) => text.replace(CMD_META, "^$1");
const programQuote = (arg) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
const shimArg = (arg) => cmdEscape(programQuote(arg));

function spawnArgv(argv, ctx) {
  const [bin, ...args] = argv;
  const file = which(bin, ctx) ?? bin;
  const result =
    ctx.platform === "win32" && /\.(cmd|bat)$/i.test(file)
      ? spawnSync([cmdEscape(file), ...args.map(shimArg)].join(" "), { stdio: "inherit", shell: true })
      : spawnSync(file, args, { stdio: "inherit" });
  if (result.error) return { ok: false, detail: result.error.message };
  return result.status === 0
    ? { ok: true }
    : { ok: false, detail: `exit ${result.status ?? result.signal}` };
}

export const PIGO_HOOK_START = "# pstack routing hook: managed by open-pstack";
export const PIGO_HOOK_END = "# pstack routing hook: end";

// The managed TOML block open-pstack writes into pigo's config.toml. pigo
// append-merges [hooks] from config.toml, so a separate [[hooks.SessionStart]]
// group leaves every hook the user already has in place.
export function pigoHookBlock(command) {
  return [
    PIGO_HOOK_START,
    "[[hooks.SessionStart]]",
    'matcher = "*"',
    "",
    "[[hooks.SessionStart.hooks]]",
    'type = "command"',
    `command = ${JSON.stringify(command)}`,
    PIGO_HOOK_END,
  ].join("\n");
}

// Inserts the managed block into config.toml text, or replaces the existing
// one, so rerunning the installer converges on the same file.
export function upsertPigoHooks(text, command) {
  const block = pigoHookBlock(command);
  const escape = (line) => line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const existing = new RegExp(`^${escape(PIGO_HOOK_START)}\\r?\\n[\\s\\S]*?^${escape(PIGO_HOOK_END)}(?:\\r?\\n|$)`, "m");
  if (existing.test(text)) return { text: text.replace(existing, () => `${block}\n`), changed: text.replace(existing, () => `${block}\n`) !== text };
  const base = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  const next = `${base}${base === "" ? "" : "\n"}${block}\n`;
  return { text: next, changed: next !== text };
}

// Each executor returns { ok, skipped?, detail? }.
const EXECUTORS = {
  run: (step, ctx) => spawnArgv(step.argv, ctx),
  manual: () => ({ ok: true, manual: true }),
  copy: (step) => {
    const present = { ok: true, skipped: true, detail: `${step.to} already present, see README update steps` };
    if (entryExists(step.to)) return present;
    const parent = dirname(step.to);
    mkdirSync(parent, { recursive: true });
    const temp = mkdtempSync(join(parent, ".pstack-copy-"));
    try {
      const plugin = join(temp, "plugin");
      cpSync(step.from, plugin, { recursive: true, filter: withoutNodeModules(step.from) });
      if (entryExists(step.to)) return present;
      try {
        renameSync(plugin, step.to);
      } catch (error) {
        // Another installer may have published its complete copy first.
        if (["EEXIST", "ENOTEMPTY", "EPERM", "ENOTDIR"].includes(error.code) && entryExists(step.to)) return present;
        throw error;
      }
      return { ok: true };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  },
  stage: (step) => {
    const warnings = stagePlugin(step.from, step.to, { exclude: step.exclude, add: step.add });
    return warnings.length ? { ok: true, detail: warnings.join("\n  ") } : { ok: true };
  },
  "pigo-plugin": (step) => {
    mkdirSync(dirname(step.to), { recursive: true });
    const source = readFileSync(step.from, "utf8");
    const config = `${JSON.stringify({ skillsDir: step.skillsDir }, null, 2)}\n`;
    const current = () => {
      try {
        return (statSync(step.to).mode & 0o111) !== 0 && readFileSync(step.to, "utf8") === source && existsSync(step.config) && readFileSync(step.config, "utf8") === config;
      } catch {
        return false;
      }
    };
    if (current()) return { ok: true, skipped: true, detail: `${step.to} already current` };
    writeFileSync(step.to, source);
    chmodSync(step.to, 0o755);
    writeFileSync(step.config, config);
    return { ok: true };
  },
  "pigo-hooks": (step) => {
    mkdirSync(dirname(step.path), { recursive: true });
    const existing = existsSync(step.path) ? readFileSync(step.path, "utf8") : "";
    const { text, changed } = upsertPigoHooks(existing, step.command);
    if (!changed) return { ok: true, skipped: true, detail: `${step.path} already current` };
    writeFileSync(step.path, text);
    return { ok: true };
  },
  "link-skills": (step, ctx) => {
    mkdirSync(step.to, { recursive: true });
    const names = readdirSync(step.from, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    const kept = [];
    for (const name of names) {
      const target = join(step.to, name);
      if (entryExists(target)) {
        kept.push(name);
        continue;
      }
      symlinkSync(join(step.from, name), target, ctx.platform === "win32" ? "junction" : "dir");
    }
    const linked = names.length - kept.length;
    return {
      ok: true,
      skipped: linked === 0,
      detail: `${linked} linked, ${kept.length} already present`,
    };
  },
};

export function execute(step, ctx) {
  try {
    return EXECUTORS[step.kind](step, ctx);
  } catch (error) {
    return { ok: false, detail: error.message };
  }
}
