import { onTestFinished } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
