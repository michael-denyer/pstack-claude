import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// Every path in the tree with a hash of each file's bytes. Codex fingerprints
// the plugin bundle, so any added, removed, or changed file re-prompts hook
// approval, not only a node_modules directory.
const bundleSnapshot = (directory: string) =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .sort()
    .map((entry) => {
      const path = join(directory, entry);
      return statSync(path).isDirectory()
        ? `${entry}/`
        : `${entry} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    });

// A plugin update ships the scripts without node_modules, so the first run of
// each entry point installs commander. --no-install turns off Bun's
// auto-install, which otherwise fetches commander from the registry and hides
// a process that cannot see the node_modules it just installed.
const scriptsDirectory = join(import.meta.dir, "..");

for (const [name, entry] of [
  ["watch-pr", "watch-pr/watch-pr"],
  ["ship-pr", "watch-pr/ship-pr"],
]) {
  it(`${name} --help runs without adding dependencies to the plugin`, () => {
    const root = mkdtempSync(join(tmpdir(), "poteto-mode-scripts-"));
    const copy = join(root, "scripts");
    const cacheHome = join(root, "cache");
    try {
      cpSync(scriptsDirectory, copy, {
        recursive: true,
        filter: (source) => basename(source) !== "node_modules",
      });
      const unrelatedPackage = join(root, "node_modules", "commander");
      mkdirSync(unrelatedPackage, { recursive: true });
      writeFileSync(
        join(unrelatedPackage, "index.js"),
        'throw new Error("Unrelated Commander ran");\n'
      );
      const bundleBefore = bundleSnapshot(copy);

      const runHelp = (run: string) => {
        const result = spawnSync(
          process.execPath,
          ["--no-install", join(copy, entry), "--help"],
          {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, XDG_CACHE_HOME: cacheHome },
            timeout: 20_000,
          }
        );
        expect(result.status, `${run}: ${result.stderr}`).toBe(0);
        expect(result.stdout).toContain(`Usage: ${name}`);
        expect(bundleSnapshot(copy), run).toEqual(bundleBefore);
      };

      runHelp("first run");
      runHelp("subsequent run");
      const toolsCache = join(cacheHome, "pstack", "poteto-mode-tools");
      const packages = readdirSync(toolsCache, {
        recursive: true,
        encoding: "utf8",
      }).filter((entry) => basename(entry) === "commander");
      expect(packages).toHaveLength(1);
      for (const entry of packages) {
        rmSync(join(toolsCache, entry), { recursive: true });
      }
      runHelp("after partial cache eviction");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
}
