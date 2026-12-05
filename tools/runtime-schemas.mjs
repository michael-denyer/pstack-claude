#!/usr/bin/env node
// Check each runtime mapping's Tool actions table against the tools that
// runtime's own CLI sends its model, as tools/runtime-schema-probe.mjs
// recorded them in tools/runtime-schemas/<probe>.json. A mapping that names a
// tool or parameter the runtime lacks (#676) fails here.
//
// The check reads the right-hand cell of each Tool actions row. Each
// backticked identifier there must be a tool in the snapshot, or a parameter
// or enum value of the nearest tool named before it in the cell. A backticked
// `name: value` must be a parameter of that tool, and when the parameter has
// enum values, the value must be one of them. Other spans, such as paths,
// commands with arguments, and quoted values, are not checked. Each token the
// check cannot place needs an exception in declared.json, keyed by runtime,
// tool, and token, with a reason. A runtime with no snapshot needs a reason
// there too.
//
//   bun tools/runtime-schemas.mjs   prints each finding and one unknown: line per runtime with no snapshot
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "./plugin.mjs";
import { RUNTIMES } from "./runtimes.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
export const SCHEMA_DIR = "tools/runtime-schemas";
const DECLARED = "declared.json";

const IDENTIFIER = /^[A-Za-z_]\w*$/;
const ASSIGNMENT = /^([A-Za-z_]\w*)\s*[:=]\s*(\S.*)$/;
const LITERALS = new Set(["true", "false", "null"]);

// The rows of the table under `## Tool actions`, as [line number, cells].
// A `|` inside a code span does not split a cell.
export function toolActionRows(markdown) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === "## Tool actions");
  if (start < 0) return [];
  let first = start + 1;
  while (first < lines.length && !lines[first].startsWith("|") && !lines[first].startsWith("#")) first++;
  if (!lines[first]?.startsWith("|")) return [];
  const rows = [];
  for (let i = first + 2; i < lines.length && lines[i].startsWith("|"); i++) rows.push([i + 1, splitCells(lines[i])]);
  return rows;
}

function splitCells(line) {
  const cells = [""];
  let code = false;
  for (const c of line.trim().slice(1, -1)) {
    if (c === "`") code = !code;
    if (c === "|" && !code) cells.push("");
    else cells[cells.length - 1] += c;
  }
  return cells.map((cell) => cell.trim());
}

const leaf = (path) => path.slice(path.lastIndexOf(".") + 1);

// Each backticked token of one cell, resolved against a snapshot's tools.
// Returns [{ tool, token, ok }], with `tool` the nearest tool named before the
// token, or null.
export function cellRefs(cell, tools) {
  const refs = [];
  let tool = null;
  for (const [, span] of cell.matchAll(/`([^`]+)`/g)) {
    if (LITERALS.has(span)) continue;
    if (IDENTIFIER.test(span) && Object.hasOwn(tools, span)) {
      tool = span;
      refs.push({ tool, token: span, ok: true });
      continue;
    }
    const assignment = ASSIGNMENT.exec(span);
    if (!assignment && !IDENTIFIER.test(span)) continue;
    const schema = tool ? tools[tool] : { params: [] };
    if (assignment) {
      const [, name, value] = assignment;
      const path = schema.params.find((p) => leaf(p) === name);
      const allowed = path && schema.enums?.[path];
      const ok = Boolean(path) && (!allowed || allowed.includes(value.replace(/^"(.*)"$/, "$1")));
      refs.push({ tool, token: span, ok });
    } else {
      const isParam = schema.params.some((p) => leaf(p) === span);
      const isValue = Object.values(schema.enums ?? {}).some((values) => values.includes(span));
      refs.push({ tool, token: span, ok: isParam || isValue });
    }
  }
  return refs;
}

// Every ref in a mapping's Tool actions table, with its line number.
export function mappingRefs(markdown, snapshot) {
  return toolActionRows(markdown).flatMap(([line, cells]) =>
    cellRefs(cells.at(-1), snapshot.tools).map((ref) => ({ line, ...ref })),
  );
}

export function loadSchemas(root = repoRoot) {
  const dir = join(root, SCHEMA_DIR);
  const declared = JSON.parse(readFileSync(join(dir, DECLARED), "utf8"));
  const snapshots = readdirSync(dir)
    .filter((file) => file.endsWith(".json") && file !== DECLARED)
    .sort()
    .map((file) => ({ file: `${SCHEMA_DIR}/${file}`, ...JSON.parse(readFileSync(join(dir, file), "utf8")) }));
  return { declared, snapshots };
}

const sameRef = (a, b) => a.tool === b.tool && a.token === b.token;

// The faults in the declarations and each mapping, as strings, plus the
// runtimes declared unknown. An exception lists `tokens` that share one
// runtime, one tool (null for none), and one reason.
export function checkRuntimes({ declared, snapshots }, read = (path) => readFileSync(join(repoRoot, path), "utf8")) {
  const faults = [];
  const names = new Set(RUNTIMES.map((runtime) => runtime.name));
  const unknown = declared.unknown ?? {};
  for (const name of Object.keys(unknown)) {
    if (!names.has(name)) faults.push(`${DECLARED}: unknown names ${name}, which is no RUNTIMES row`);
    else if (!unknown[name]?.trim()) faults.push(`${DECLARED}: ${name}'s unknown reason is empty`);
  }
  const excepted = [];
  for (const { runtime, tool = null, tokens, why } of declared.exceptions ?? []) {
    if (!Array.isArray(tokens) || !tokens.length || !why?.trim()) {
      faults.push(`${DECLARED}: a ${runtime} exception needs a non-empty tokens list and a why`);
    } else {
      excepted.push(...tokens.map((token) => ({ runtime, tool, token, used: false })));
    }
  }
  for (const { file, runtime } of snapshots) {
    if (!names.has(runtime)) faults.push(`${file}: runtime ${runtime} is no RUNTIMES row`);
    if (snapshots.filter((s) => s.runtime === runtime).length > 1) faults.push(`${file}: ${runtime} has more than one snapshot`);
  }
  for (const runtime of RUNTIMES) {
    const snapshot = snapshots.find((s) => s.runtime === runtime.name);
    if (!snapshot) {
      if (!(runtime.name in unknown)) faults.push(`${runtime.name}: no snapshot in ${SCHEMA_DIR} and no unknown reason in ${DECLARED}`);
      continue;
    }
    if (runtime.name in unknown) faults.push(`${runtime.name}: has a snapshot and an unknown reason in ${DECLARED}`);
    const refs = mappingRefs(read(runtime.tools), snapshot);
    if (!refs.some((ref) => ref.ok && ref.tool === ref.token)) {
      faults.push(`${runtime.tools}: its Tool actions table names no tool from ${snapshot.file}`);
    }
    for (const ref of refs.filter((r) => !r.ok)) {
      const matches = excepted.filter((e) => e.runtime === runtime.name && sameRef(e, ref));
      for (const exception of matches) exception.used = true;
      if (matches.length) continue;
      const where = ref.tool ? `next to \`${ref.tool}\`` : "with no tool before it";
      faults.push(`${runtime.tools}:${ref.line}: \`${ref.token}\` ${where} is not in ${runtime.name} ${snapshot.version}'s tools (${snapshot.file})`);
    }
  }
  for (const { runtime, tool, token } of excepted.filter((e) => !e.used)) {
    faults.push(`${DECLARED}: the ${runtime} exception for \`${token}\` (tool ${tool}) matches no unresolved token`);
  }
  return { faults, unknown: Object.entries(unknown).map(([name, why]) => `${name}: ${why}`) };
}

if (isMain(import.meta.url)) {
  const { faults, unknown } = checkRuntimes(loadSchemas());
  for (const line of unknown) console.log(`unknown: ${line}`);
  for (const fault of faults) console.error(fault);
  process.exit(faults.length ? 1 : 0);
}
