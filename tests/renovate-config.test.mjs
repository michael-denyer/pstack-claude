// Verify .github/renovate.json stays aligned with Dependabot and upstream sync
// boundaries, and that its regex customManagers match the real pins in workflows.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const config = JSON.parse(readFileSync(join(repoRoot, ".github", "renovate.json"), "utf8"));
const workflowsDir = join(repoRoot, ".github", "workflows");
const workflowFiles = readdirSync(workflowsDir)
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .sort();

function parseFilePattern(pattern) {
  const m = pattern.match(/^\/(.+)\/([a-z]*)$/);
  if (!m) throw new Error(`Expected regex literal, got: ${pattern}`);
  return new RegExp(m[1], m[2]);
}

function collectMatches(manager) {
  const fileRegexes = manager.managerFilePatterns.map(parseFilePattern);
  const strRegexes = manager.matchStrings.map((s) => new RegExp(s, "g"));
  const hits = [];
  for (const name of workflowFiles) {
    const rel = `.github/workflows/${name}`;
    if (!fileRegexes.some((re) => re.test(rel))) continue;
    const text = readFileSync(join(workflowsDir, name), "utf8");
    for (const re of strRegexes) {
      for (const m of text.matchAll(re)) {
        hits.push({ file: rel, groups: { ...m.groups } });
      }
    }
  }
  return hits;
}

test("Renovate keeps a 7-day cooldown, defers github-actions to Dependabot, and ignores upstream skills", () => {
  expect(config.minimumReleaseAge).toBe("7 days");
  expect(config["github-actions"]?.enabled).toBe(false);
  expect(config.ignorePaths).toContain("plugins/pstack/skills/**");
});

test("every customManager regex matches its pinned entries in .github/workflows", () => {
  const dockerManager = config.customManagers.find((m) => m.datasourceTemplate === "docker");
  const dockerHits = collectMatches(dockerManager);
  const images = dockerHits.map((h) => h.groups.depName).sort();
  expect(images).toEqual([
    "ghcr.io/google/osv-scanner",
    "lycheeverse/lychee",
    "rhysd/actionlint",
  ]);
  for (const hit of dockerHits) {
    expect(hit.groups.currentValue).toBeTruthy();
    expect(hit.groups.currentDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
  }

  const bunManager = config.customManagers.find((m) => m.depNameTemplate === "oven-sh/bun");
  const bunHits = collectMatches(bunManager);
  expect(bunHits.length).toBeGreaterThan(0);
  expect(new Set(bunHits.map((h) => h.groups.currentValue)).size).toBe(1);

  const nodeManager = config.customManagers.find((m) => m.depNameTemplate === "node");
  const nodeHits = collectMatches(nodeManager);
  expect(nodeHits.length).toBeGreaterThan(0);
  for (const hit of nodeHits) {
    expect(hit.groups.currentValue).toMatch(/^\d+\.\d+\.\d+$/);
  }

  const zizmorManager = config.customManagers.find((m) => m.depNameTemplate === "zizmorcore/zizmor");
  const zizmorHits = collectMatches(zizmorManager);
  expect(zizmorHits).toHaveLength(1);
  expect(zizmorHits[0].groups.currentValue).toMatch(/^\d+\.\d+\.\d+$/);
});
