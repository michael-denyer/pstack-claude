// Fixtures the sync-*.test.mjs files share.
import { afterAll, afterEach, beforeAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseSubstitutions, syncComponent } from "../tools/sync.mjs";

export const RULES = parseSubstitutions(JSON.parse(readFileSync(join(import.meta.dir, "../tools/substitutions.json"), "utf8")));

const fixtures = [];

// Call this at the top level of every file that uses these fixtures. Bun runs a
// hook only for the file that registers it, and it loads this module once.
export function useSyncFixtures() {
  // A developer's own PSTACK_UPSTREAM_CLONE would point the CLI fixtures at the
  // real upstream instead of their fixture repository.
  const names = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "PSTACK_UPSTREAM_CLONE"];
  let saved;
  let gitConfigDir;
  // Bun's child_process reads the environment at startup unless `env` is passed,
  // so each spawn in these files passes process.env.
  beforeAll(() => {
    saved = names.map((name) => [name, process.env[name]]);
    gitConfigDir = mkdtempSync(join(tmpdir(), "sync-gitconfig-"));
    delete process.env.PSTACK_UPSTREAM_CLONE;
    writeFileSync(join(gitConfigDir, "gitconfig"), "");
    process.env.GIT_CONFIG_GLOBAL = join(gitConfigDir, "gitconfig");
    process.env.GIT_CONFIG_NOSYSTEM = "1";
  });
  afterEach(() => {
    for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  afterAll(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(gitConfigDir, { recursive: true, force: true });
  });
}

export function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), "sync-fixture-"));
  fixtures.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

export function sync(overrides) {
  return syncComponent({ rules: RULES.substitutions, denylist: RULES.denylist, ...overrides });
}

export function underUmask(mask, body) {
  const saved = process.umask(mask);
  try {
    return body();
  } finally {
    process.umask(saved);
  }
}
