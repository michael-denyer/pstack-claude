import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

// This tooling is bun-only (import.meta.dir, Bun.spawnSync, bun.lock). Fail with a
// clear message instead of an opaque `import.meta.dir is undefined` crash under node.
if (typeof Bun === "undefined") {
  console.error(
    "pstack poteto-mode tooling requires bun (https://bun.sh). Install bun, then re-run."
  );
  process.exit(1);
}

function cacheHome(): string {
  const { XDG_CACHE_HOME, LOCALAPPDATA } = process.env;
  if (XDG_CACHE_HOME && isAbsolute(XDG_CACHE_HOME)) return XDG_CACHE_HOME;
  if (process.platform === "win32") {
    return LOCALAPPDATA && isAbsolute(LOCALAPPDATA)
      ? LOCALAPPDATA
      : join(homedir(), "AppData", "Local");
  }
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches");
  return join(homedir(), ".cache");
}

type CommanderModule = typeof import("commander");
const require = createRequire(import.meta.url);
let installedCommander: CommanderModule | undefined;

function readCommander(directory: string): CommanderModule | undefined {
  try {
    return require(join(directory, "node_modules", "commander"));
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND")
    ) {
      return undefined;
    }
    throw error;
  }
}

function cachedCommander(directory: string): CommanderModule | undefined {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("ready-")) continue;
    const commander = readCommander(join(directory, entry.name));
    if (commander) return commander;
  }
}

function installDependencies(
  directory: string,
  files: { packageJson: Buffer; lockfile: Buffer }
): CommanderModule {
  const staging = mkdtempSync(join(directory, "install-"));
  try {
    writeFileSync(join(staging, "package.json"), files.packageJson);
    writeFileSync(join(staging, "bun.lock"), files.lockfile);
    const result = Bun.spawnSync(
      [process.execPath, "install", "--frozen-lockfile", "--production"],
      { cwd: staging }
    );
    if (result.exitCode !== 0) {
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      throw new Error(
        `bun install --frozen-lockfile exited with status ${result.exitCode}`
      );
    }
    // Each ready directory is immutable. A partial eviction can be repaired
    // without removing files that another invocation may still be using.
    const concurrent = cachedCommander(directory);
    if (concurrent) return concurrent;
    const ready = join(directory, basename(staging).replace(/^install-/, "ready-"));
    renameSync(staging, ready);
    const commander = readCommander(ready);
    if (!commander) {
      throw new Error(
        "bun install --frozen-lockfile completed without installing commander"
      );
    }
    return commander;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function ensureDependenciesInstalled(): void {
  const packageJson = readFileSync(join(import.meta.dir, "package.json"));
  const lockfile = readFileSync(join(import.meta.dir, "bun.lock"));
  const installKey = createHash("sha256")
    .update(packageJson)
    .update("\0")
    .update(lockfile)
    .digest("hex");
  const directory = join(cacheHome(), "pstack", "poteto-mode-tools", installKey);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  installedCommander =
    cachedCommander(directory) ??
    installDependencies(directory, { packageJson, lockfile });
}

export async function loadCommander(): Promise<CommanderModule> {
  return installedCommander ?? import("commander");
}
