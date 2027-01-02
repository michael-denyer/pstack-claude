import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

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
    case "pigo-hook":
      return `add the pstack routing hook to ${step.to}`;
    case "pigo-plugin":
      return `install the pstack pigo plugin at ${step.to} and its config at ${step.config}`;
    case "unsupported":
      return `cannot install: ${step.why}`;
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
const CMD_META = /([()\][%!^"`<>&|;,= *?])/g;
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

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const PIGO_COMMAND = /[\\/]hooks[\\/]session-start\.sh' pigo\b/;

// Returns pigo's config.json with the shipped hook groups in place of any hook
// that an earlier install added, under whichever event it used. Throws on a config
// whose hooks pigo would reject, so the caller leaves the file as it is.
function mergePigoHooks(config, shipped) {
  if (!isObject(config)) throw new Error("it does not hold a JSON object");
  const hooks = config.hooks ?? {};
  if (!isObject(hooks)) throw new Error('its "hooks" is not an object');
  const merged = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) throw new Error(`its "hooks.${event}" is not an array`);
    const kept = groups.flatMap((group) => {
      if (!Array.isArray(group?.hooks)) return [group];
      const theirs = group.hooks.filter((hook) => !PIGO_COMMAND.test(hook?.command));
      if (theirs.length === group.hooks.length) return [group];
      return theirs.length ? [{ ...group, hooks: theirs }] : [];
    });
    if (kept.length || !groups.length) merged[event] = kept;
  }
  for (const [event, groups] of Object.entries(shipped)) merged[event] = [...(merged[event] ?? []), ...groups];
  return { ...config, hooks: merged };
}

// Replaces `path` in one rename, so a crash leaves the old file or the new one.
// A link keeps pointing at the file it names, which keeps its mode. config.json
// can hold credentials, so a new one is private, as pigo's own files are.
function replaceFile(path, text) {
  if (entryExists(path) && !existsSync(path)) throw new Error(`${path} is a link to a missing file. Fix it and run again.`);
  const target = existsSync(path) ? realpathSync(path) : path;
  const temp = mkdtempSync(join(dirname(target), ".pstack-config-"));
  try {
    const next = join(temp, "config");
    writeFileSync(next, text, { mode: 0o600 });
    if (existsSync(target)) chmodSync(next, statSync(target).mode & 0o777);
    renameSync(next, target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// Each executor returns { ok, skipped?, detail? }.
const EXECUTORS = {
  run: (step, ctx) => spawnArgv(step.argv, ctx),
  manual: () => ({ ok: true, manual: true }),
  unsupported: (step) => ({ ok: false, detail: step.why }),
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
        return (statSync(step.to).mode & 0o111) !== 0 && readFileSync(step.to, "utf8") === source && readFileSync(step.config, "utf8") === config;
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
  "pigo-hook": (step) => {
    // The path sits inside a single-quoted sh word.
    const pluginRoot = step.pluginDir.replaceAll("'", "'\\''");
    const shipped = JSON.parse(readFileSync(step.from, "utf8"), (key, value) =>
      key === "command" ? value.replace("PLUGIN_ROOT", () => pluginRoot) : value,
    ).hooks;
    const text = existsSync(step.to) ? readFileSync(step.to, "utf8") : "{}";
    const unchanged = (why) => ({ ok: false, detail: `${step.to} was left unchanged: ${why}. Fix it and run again.` });
    let config;
    try {
      config = JSON.parse(text);
    } catch {
      // The parser's message quotes the file, which can hold credentials.
      return unchanged("it is not valid JSON");
    }
    let merged;
    try {
      merged = mergePigoHooks(config, shipped);
    } catch (error) {
      return unchanged(error.message);
    }
    if (isDeepStrictEqual(merged, config)) return { ok: true, skipped: true, detail: `${step.to} already current` };
    mkdirSync(dirname(step.to), { recursive: true });
    replaceFile(step.to, `${JSON.stringify(merged, null, 2)}\n`);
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
