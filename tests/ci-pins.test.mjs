// Workflow hardening invariants: keep gitleaks aligned with pre-commit,
// enforce HTTPS-only curl redirects, and keep Docker workspace mounts read-only.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
// The workflows and the scripts they run, as paths under .github.
const ciFiles = ["workflows", "scripts"].flatMap((folder) =>
  readdirSync(join(repoRoot, ".github", folder))
    .filter((name) => /\.(?:ya?ml|sh)$/.test(name))
    .sort()
    .map((name) => `${folder}/${name}`),
);
const readCi = (name) => readFileSync(join(repoRoot, ".github", name), "utf8");

function insecureCurlDownloads(text) {
  const joined = text.replace(/\\\r?\n/g, " ");
  const missing = [];
  for (const match of joined.matchAll(/\bcurl\b[^\n]*/g)) {
    const cmd = match[0];
    if (!cmd.includes("--location")) continue;
    if (!cmd.includes("--proto '=https'") || !cmd.includes("--tlsv1.2")) {
      missing.push(cmd.replace(/\s+/g, " ").trim());
    }
  }
  return missing;
}

test("gitleaks.yml and .pre-commit-config.yaml pin the same gitleaks version", () => {
  const workflow = readCi("workflows/gitleaks.yml");
  const preCommit = readFileSync(join(repoRoot, ".pre-commit-config.yaml"), "utf8");
  const workflowVersion = workflow.match(/gitleaks_([0-9]+\.[0-9]+\.[0-9]+)_linux_x64\.tar\.gz/)?.[1];
  const preCommitVersion = preCommit.match(/gitleaks\/gitleaks[\s\S]*?rev:\s*[0-9a-f]{40}\s*#\s*v([0-9]+\.[0-9]+\.[0-9]+)/)?.[1];
  expect(workflowVersion).toBeTruthy();
  expect(preCommitVersion).toBe(workflowVersion);
});

test("every curl --location download in workflows and their scripts pins HTTPS and TLS 1.2+", () => {
  const missing = [];
  for (const name of ciFiles) {
    for (const cmd of insecureCurlDownloads(readCi(name))) {
      missing.push(`${name}: ${cmd}`);
    }
  }
  expect(missing).toEqual([]);
});

test("insecureCurlDownloads catches multiline curl with --location on a continuation line", () => {
  const sample = "curl --fail \\\n  --location https://example.com/archive.tgz\n";
  expect(insecureCurlDownloads(sample)).toEqual(["curl --fail --location https://example.com/archive.tgz"]);
});

test("every Docker workspace mount in workflows and their scripts is read-only", () => {
  const writable = [];
  for (const name of ciFiles) {
    for (const match of readCi(name).matchAll(/-v\s+"?\$GITHUB_WORKSPACE:([^"\s]+)"?/g)) {
      if (!match[1].endsWith(":ro")) {
        writable.push(`${name}: ${match[0]}`);
      }
    }
  }
  expect(writable).toEqual([]);
});
