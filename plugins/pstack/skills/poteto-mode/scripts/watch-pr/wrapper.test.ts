import { afterAll, beforeAll, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The wrappers install commander into the user cache on first run, so give
// them a scratch cache instead of the real one. The first run may fetch
// commander from the registry, since Bun keeps its own package cache there too
// when BUN_INSTALL is unset.
let cacheHome: string;
beforeAll(() => {
  cacheHome = mkdtempSync(join(tmpdir(), "poteto-mode-wrapper-cache-"));
});
afterAll(() => rmSync(cacheHome, { recursive: true, force: true }));

for (const name of ["watch-pr", "ship-pr"]) {
  it(`${name} --help runs from a foreign working directory`, () => {
    const result = spawnSync(
      process.execPath,
      ["run", join(import.meta.dir, name), "--help"],
      {
        cwd: tmpdir(),
        encoding: "utf8",
        env: { ...process.env, XDG_CACHE_HOME: cacheHome },
        timeout: 20_000,
      }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Usage: ${name}`);
  }, 30_000);
}
