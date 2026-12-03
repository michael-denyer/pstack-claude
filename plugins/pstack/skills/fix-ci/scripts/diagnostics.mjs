import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

function gh(args, statuses = [0]) {
  const result = spawnSync("gh", args, {encoding: "utf8", maxBuffer: 64 * 1024 * 1024});
  if (result.error) throw result.error;
  if (!statuses.includes(result.status)) throw Error(result.stderr.trim() || "gh exited " + result.status);
  return result.stdout;
}

export function excerpt(log, full = false) {
  const lines = log.trimEnd().split(/\r?\n/);
  if (!log.trim()) throw Error("The failed job returned an empty log");
  const hits = new Set();
  const diagnostic = /\b(?:fatal|error|AssertionError):|\bFAIL(?:ED)?\s|##\[error\](?!\s*(?:Process completed with exit code \d+\.?\s*)?$)/i;
  const step = /##\[group\]Run /;
  let lastStep = -1;
  for (let i = 0; i < lines.length; i++) {
    if (step.test(lines[i])) lastStep = i;
    if (!diagnostic.test(lines[i])) continue;
    if (lastStep !== -1) hits.add(lastStep);
    for (let j = Math.max(0, i - 1); j <= Math.min(lines.length - 1, i + 2); j++) hits.add(j);
  }
  const all = full || !hits.size;
  return {mode: all ? "full failed-step log" : "diagnostic excerpts", total_lines: lines.length,
    lines: lines.flatMap((line,i) => all || hits.has(i) ? [`${i+1} ${line}`] : [])};
}

function actionsJob(link, pr) {
  let url;
  try { url = new URL(link); } catch { return null; }
  const parts = url.pathname.split("/");
  const target = new URL(pr);
  const [owner, repo] = target.pathname.split("/").slice(1,3);
  if (url.origin !== target.origin || parts[1]?.toLowerCase() !== owner.toLowerCase() ||
      parts[2]?.toLowerCase() !== repo.toLowerCase() || parts[3] !== "actions" ||
      parts[4] !== "runs" || !/^\d+$/.test(parts[5])) return null;
  return {run: parts[5], job: parts[6] === "job" && /^\d+$/.test(parts[7]) ? parts[7] : null,
    repo: `${url.host}/${owner}/${repo}`};
}

export function diagnostics({selector, name, full}, run = gh) {
  if (selector && !/^\d+$|^https:\/\//.test(selector)) throw Error("Expected a PR number or URL");
  const target = selector ? [selector] : [];
  const view = () => JSON.parse(run(["pr","view",...target,"--json","url,headRefOid"]));
  const pr = view();
  const checks = JSON.parse(run(["pr","checks",...target,"--json","name,bucket,state,workflow,link"],[0,1,8]));
  if (!Array.isArray(checks)) throw Error("Invalid PR check inventory");
  const counts = Object.create(null);
  for (const c of checks) counts[c.bucket] = (counts[c.bucket] ?? 0) + 1;
  const failures = checks.filter(c => c.bucket === "fail" || c.bucket === "cancel");
  const result = {pr:pr.url, head:pr.headRefOid, counts, failures, gaps:[]};
  const eligible = name ? failures.filter(c => c.name === name) : failures;
  if (name && eligible.length !== 1) throw Error("Expected exactly one failed check named " + name);
  for (const c of eligible) {
    const action = actionsJob(c.link, pr.url);
    if (!action) continue; // External checks remain in failures with their original link.
    try {
      const args = ["run","view",action.run,"--repo",action.repo];
      const info = JSON.parse(run([...args,"--json","headSha,jobs"]));
      if (info.headSha !== pr.headRefOid) {
        result.gaps.push(`${c.name}: run is for ${info.headSha}, outside this PR head`);
        continue;
      }
      const jobs = info.jobs.filter(j => action.job ? String(j.databaseId) === action.job : j.name === c.name);
      if (jobs.length !== 1) throw Error("could not identify one matching job");
      result.diagnostic = {name:c.name, link:c.link,
        ...excerpt(run([...args,"--job",String(jobs[0].databaseId),"--log-failed"]),full)};
      break;
    } catch (error) {
      result.gaps.push(`${c.name}: ${error.message}`);
    }
  }
  if (view().headRefOid !== pr.headRefOid) {
    delete result.diagnostic;
    result.failures = [];
    result.counts = {};
    result.gaps.push("PR head changed; refresh checks before acting");
  }
  return result;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const options = {};
    while (args.length) {
      const arg = args.shift();
      if (arg === "--full") options.full = true;
      else if (arg === "--check" && args.length) options.name = args.shift();
      else if (!options.selector && !arg.startsWith("-")) options.selector = arg;
      else throw Error("Usage: diagnostics.mjs [PR] [--check NAME] [--full]");
    }
    console.log(JSON.stringify(diagnostics(options)));
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
