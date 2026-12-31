#!/usr/bin/env node
// Usage: skill-evaluator-report.mjs <base-dir> <head-dir> <scan-root> <repo-path>
//
// Reads the SkillEvaluator JSON report in each folder and reports the findings
// only the head has, as annotations and a job summary. It always exits 0,
// because the job is advisory. SkillEvaluator's own report-diff command refuses
// a report whose security scan is partial, and pstack's always is.
//
// Some checks give paths under <scan-root>, the folder as the scanner saw it.
// <repo-path> is the same folder in the repository.
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [baseDir, headDir, scanRoot, repoPath] = process.argv.slice(2);
const LISTED = ["critical", "high", "medium"];
const MAX_ROWS = 50;
const MAX_ANNOTATIONS = 10; // GitHub shows no more per step.

function readFindings(dir) {
  const name = readdirSync(dir).find((file) => file.endsWith(".json"));
  const { results } = JSON.parse(readFileSync(join(dir, name), "utf8"));
  return results
    .flatMap((result) => result.findings ?? [])
    .map((finding) => ({ ...finding, file_path: finding.file_path?.replace(`${scanRoot}/`, "") }));
}

// Counts in a message, such as the size of the skill list, change with every
// edit, so they are not part of what identifies a finding.
const identity = (finding) =>
  JSON.stringify([finding.category, finding.check_name, finding.file_path, finding.message.replace(/\d[\d,]*/g, "#")]);

function newFindings(base, head) {
  const known = Map.groupBy(base, identity);
  return [...Map.groupBy(head, identity)].flatMap(([key, found]) => {
    const before = known.get(key) ?? [];
    const lines = new Set(before.map((finding) => finding.line_content));
    const isOld = (finding) => Number(lines.has(finding.line_content));
    return found.toSorted((a, b) => isOld(b) - isOld(a)).slice(before.length);
  });
}

const data = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const property = (text) => data(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
const cell = (text) => text.replace(/\s+/g, " ").replace(/[\\|`<>[\]*_]/g, "\\$&");

function annotation({ file_path, line_number, severity, message }) {
  const place = file_path ? `file=${property(join(repoPath, file_path))},line=${line_number ?? 1},` : "";
  return `::warning ${place}title=SkillEvaluator ${severity}::${data(message)}`;
}

function row({ file_path, line_number, severity, check_name, message }) {
  const place = file_path ? `\`${file_path.replaceAll("`", "")}${line_number ? `:${line_number}` : ""}\`` : "";
  return `| ${severity} | ${place} | ${cell(check_name ?? "")} | ${cell(message)} |`;
}

function report() {
  let added;
  try {
    added = newFindings(readFindings(baseDir), readFindings(headDir));
  } catch (error) {
    const text = `A scan did not finish, so nothing was compared: ${error.message}`;
    return { annotations: [`::warning title=SkillEvaluator::${data(text)}`], summary: [cell(text)] };
  }
  const listed = LISTED.flatMap((severity) => added.filter((finding) => finding.severity === severity));
  const minor = added.length - listed.length;
  const summary = listed.length
    ? [
        `${listed.length} new findings. Many are false alarms, so judge each one.`,
        "",
        "| Severity | Place | Check | Finding |",
        "| --- | --- | --- | --- |",
        ...listed.slice(0, MAX_ROWS).map(row),
      ]
    : ["No new findings of medium severity or above."];
  if (listed.length > MAX_ROWS) summary.push("", `${listed.length - MAX_ROWS} more are in the uploaded report.`);
  if (minor) summary.push("", `${minor} new low or info findings are in the uploaded report.`);
  return { annotations: listed.slice(0, MAX_ANNOTATIONS).map(annotation), summary };
}

const { annotations, summary } = report();
for (const line of annotations) console.log(line);
appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["## SkillEvaluator (advisory)", "", ...summary, ""].join("\n"));
