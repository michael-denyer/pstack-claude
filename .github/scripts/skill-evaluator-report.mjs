#!/usr/bin/env node
// Usage: skill-evaluator-report.mjs <reports-dir> <trees-dir> <scan-root> <repo-path>
//
// Reports the SkillEvaluator findings that only the head has, as annotations and
// a job summary. <reports-dir> holds the JSON reports and <trees-dir> the
// scanned checkouts, each in base/ and head/. It always exits 0, because the job
// is advisory. SkillEvaluator's own report-diff command refuses a report whose
// security scan is partial, and pstack's always is.
//
// Some checks give paths under <scan-root>, the folder as the scanner saw it.
// <repo-path> is the same folder in the repository.
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const [reportsDir, treesDir, scanRoot, repoPath] = process.argv.slice(2);
const LISTED = ["critical", "high", "medium"];
const MAX_ROWS = 50;
const MAX_ANNOTATIONS = 10; // GitHub shows no more per step.

function readScan(side) {
  const name = readdirSync(join(reportsDir, side)).find((file) => file.endsWith(".json"));
  if (!name) throw new Error(`The ${side} scan left no report.`);
  const { results } = JSON.parse(readFileSync(join(reportsDir, side, name), "utf8"));
  // A scanner that ran but could not read every file is in both lists. One that
  // crashed or timed out is only in the first, and its findings are missing.
  const unfinished = results.flatMap(({ incomplete_scans = [], reported_incomplete_scans = [] }) =>
    incomplete_scans.filter((scan) => !reported_incomplete_scans.includes(scan)),
  );
  if (unfinished.length) {
    const scanners = [...new Set(unfinished)].join(", ");
    throw new Error(`The ${side} scan did not finish (${scanners}). The uploaded report says why.`);
  }
  const partial = results.filter((result) => result.incomplete_scans?.length).length;
  const findings = results
    .flatMap((result) => result.findings ?? [])
    .map((finding) => ({ ...finding, file_path: pathInPlugin(finding), severity: severityOf(finding) }))
    .map((finding) => ({ ...finding, source: sourceLine(side, finding) }));
  const omitted = results.reduce((sum, result) => sum + omittedEntries(result), 0);
  return { findings: [...findings, ...results.flatMap(incompleteEntries)], partial, omitted };
}

// A finding on the plugin as a whole has the scan root as its path, and no file.
const pathInPlugin = ({ file_path }) => (file_path === scanRoot ? null : file_path?.replace(`${scanRoot}/`, ""));

// SkillEvaluator rates its note on the folders that it skips, such as
// node_modules, as low. Their files are unread, so the note is listed as well.
const severityOf = ({ check_name, severity }) => (check_name === "plugin_unscanned_folders" ? "medium" : severity);

const incomplete = (where, source) => ({
  category: "COVERAGE",
  severity: "medium",
  check_name: "Partial scan",
  message: `The scan is incomplete ${where}.`,
  source,
});

// The scanners list where a scan is incomplete, such as at an archive nested too
// deep. A new entry is reported like a finding, because a change could hide text
// there. The message quotes the entry, because what the path stands for depends
// on the reason. The report does not say which skill a path belongs to.
//
// A reference_missing entry is a link that matches no file, and a
// reference_unresolved entry is one that matches several. Neither says that a
// file was not read.
const LINK_ONLY = ["reference_missing", "reference_unresolved"];
function incompleteEntries({ skillspector_completeness, semgrep_unparsed_files = [] }) {
  return (skillspector_completeness?.records ?? [])
    .flatMap((record) => record.ledger_exceptions)
    .filter(({ reason_code }) => !LINK_ONLY.includes(reason_code))
    .concat(semgrep_unparsed_files.map((path) => ({ path, reason_code: "semgrep_unparsed" })))
    .map(({ path, start_line, reason_code }) => {
      const place = start_line ? `${path}:${start_line}` : path;
      return incomplete(`at ${place}, relative to its skill or the plugin (${reason_code})`, `${path} ${reason_code}`);
    });
}

// The report leaves entries out of a list that is too long, and counts them.
function omittedEntries({ skillspector_completeness, semgrep_unparsed_files_omitted = 0 }) {
  const records = skillspector_completeness?.records ?? [];
  return records.reduce((sum, record) => sum + (record.omitted_exceptions ?? 0), semgrep_unparsed_files_omitted);
}

// SkillSpector, the security scanner, counts every line break that Python's
// splitlines does. The other checks read files with universal newlines.
const SECURITY_LINE_BREAK = /\r\n|[\r\n\v\f\x1c-\x1e\x85\p{Zl}\p{Zp}]/u;
const LINE_BREAK = /\r\n?|\n/;

function pathIsInside(root, path) {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// The report's own line_content is a window of lines, cut to a length, so it
// changes when a neighbouring line does. It is all there is for a file inside an
// archive, which has a path like "bundle.zip!/notes.md".
function sourceLine(side, { category, file_path, line_number, line_content }) {
  if (!file_path || !line_number) return null;
  const root = resolve(treesDir, side, repoPath);
  const path = resolve(root, file_path);
  if (!pathIsInside(root, path)) return null;
  if (!existsSync(path)) return line_content;
  if (!pathIsInside(realpathSync(root), realpathSync(path))) return null;
  const lines = readFileSync(path, "utf8").split(category === "SECURITY" ? SECURITY_LINE_BREAK : LINE_BREAK);
  return lines[line_number - 1]?.trim();
}

// Counts in a message, such as the size of the skill list, change with every
// edit, so they are not part of what identifies a finding.
const identity = ({ category, check_name, file_path, message, source }) =>
  JSON.stringify([category, check_name, file_path, message.replace(/\d[\d,]*/g, "#"), source]);

// Matches on identical lines cannot be told apart, so a change that adds one
// gets all of them.
function newFindings(base, head) {
  const known = Map.groupBy(base, identity);
  return [...Map.groupBy(head, identity)].flatMap(([key, found]) =>
    found.length > (known.get(key)?.length ?? 0) ? found : [],
  );
}

const data = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const property = (text) => data(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
const cell = (text) => text.replace(/\s+/g, " ").replace(/[\\|`<>[\]*_]/g, "\\$&");
const code = (text) => `\`${text.replace(/\s+/g, " ").replaceAll("`", "").replaceAll("|", "\\|")}\``;

function annotation({ file_path, line_number, severity, message }) {
  const place = file_path ? `file=${property(join(repoPath, file_path))},line=${line_number ?? 1},` : "";
  return `::warning ${place}title=SkillEvaluator ${severity}::${data(message)}`;
}

function row({ file_path, line_number, severity, check_name, message }) {
  const place = file_path ? code(line_number ? `${file_path}:${line_number}` : file_path) : "";
  return `| ${severity} | ${place} | ${cell(check_name ?? "")} | ${cell(message)} |`;
}

function compare() {
  const base = readScan("base");
  const head = readScan("head");
  const added = newFindings(base.findings, head.findings);
  if (head.omitted > base.omitted) added.push(incomplete(`in ${head.omitted} more places, which the report does not name`));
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
  if (base.partial || head.partial) {
    summary.push(
      "",
      `The scanners could not read every file in full (${base.partial} partial scans on the base, ${head.partial} on the change), so findings there can be missing.`,
    );
  }
  return { annotations: listed.slice(0, MAX_ANNOTATIONS).map(annotation), summary };
}

function report() {
  try {
    return compare();
  } catch (error) {
    const text = `Nothing was compared, so this is not a clean result. ${error.message}`;
    return { annotations: [`::warning title=SkillEvaluator::${data(text)}`], summary: [cell(text)] };
  }
}

const { annotations, summary } = report();
for (const line of annotations) console.log(line);
appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["## SkillEvaluator (advisory)", "", ...summary, ""].join("\n"));
