import { onTestFinished } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

// A new temporary directory, removed once the test that made it has finished and
// its afterEach hooks have run. Bun throws at the top level of a file and in a
// concurrent test. In beforeAll it does not throw, and removes the directory
// before the first test starts.
export function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  // Bun gives a hook 5 s by default. A large tree on a loaded machine can need more.
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }), 30000);
  return dir;
}

// A copy of this checkout in a scratch directory. It leaves out .claude/worktrees,
// where another session can delete a file while the copy runs.
export function scratchCheckout(prefix) {
  const dir = scratch(prefix);
  const skipped = [".git", "node_modules", "worktrees"];
  cpSync(fileURLToPath(new URL("..", import.meta.url)), dir, { recursive: true, filter: (src) => !skipped.includes(basename(src)) });
  return dir;
}
