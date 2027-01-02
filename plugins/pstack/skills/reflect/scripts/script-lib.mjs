// Helpers that the skills' standalone scripts share. The generator copies this
// file to poteto-mode/scripts/shared/, because a skill can be installed without
// the others, so a script imports only from its own skill.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export function isAgyLogsDir(dir) {
  return basename(dir) === "logs" && basename(dirname(dir)) === ".system_generated";
}

// node leaves argv[1] unresolved and may set it to a non-file (`node -e ... arg`).
export function invokedDirectly(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(metaUrl) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

// readline also breaks on U+2028 and U+2029, which JSON leaves unescaped.
export async function* jsonlLines(stream) {
  let rest = "";
  for await (const chunk of stream) {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop();
    yield* parts;
  }
  if (rest) yield rest;
}

// Session cleanup can delete a transcript or its session directory while a
// search runs. Anything under the root that vanishes after it was listed is
// skipped; a missing root still throws.
export function rethrowUnlessRemoved(error) {
  if (error.code !== "ENOENT") throw error;
}

export function candidates(projectsDir, maxDepth = 2, { includeCompressed = false, preferCompact = false } = {}) {
  const files = [];
  const walk = (dir, depth) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    const hasCompact =
      preferCompact && isAgyLogsDir(dir) && entries.some((entry) => entry.isFile() && entry.name === "transcript.jsonl");
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isFile()) {
        if (hasCompact && entry.name === "transcript_full.jsonl") continue;
        if (entry.name.endsWith(".jsonl") || (includeCompressed && entry.name.endsWith(".jsonl.zst"))) files.push(full);
      } else if (entry.isDirectory() && (depth < maxDepth || (depth === 2 && isAgyLogsDir(full)))) {
        try {
          walk(full, depth + 1);
        } catch (error) {
          rethrowUnlessRemoved(error);
        }
      }
    }
  };
  walk(projectsDir, 0);
  return files
    .flatMap((path) => {
      const stat = statSync(path, { throwIfNoEntry: false });
      return stat ? [{ path, mtime: stat.mtimeMs }] : [];
    })
    .sort((a, b) => b.mtime - a.mtime);
}
