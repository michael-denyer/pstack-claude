#!/usr/bin/env node
// Check each runtime mapping's Tool actions table against the tools that
// runtime's own CLI sends its model, as tools/runtime-schema-probe.mjs
// recorded them in tools/runtime-schemas/<probe>.json. A mapping that names a
// tool or parameter the runtime lacks (#676) fails here.
//
// The check reads the right-hand cell of each Tool actions row. Each
// backticked name there, such as `todo_write`, `todo_write()`, `in-progress`
// or `"kill_all"`, must be a tool in the snapshot, or a parameter or enum
// value of the nearest tool named before it in the cell. A backticked
// `name: value` must be a parameter of that tool, and when the parameter has
// enum values, the value must be one of them. Other spans, such as paths,
// dotted names, and commands with arguments, are not checked. Each token the
// check cannot place needs an exception in declared.json, keyed by runtime,
// tool, and token, with a reason, and optionally a phrase the cell must
// contain. A runtime with no snapshot needs a reason there too.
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

// No snapshot tool or parameter has a hyphen, so a hyphenated name is
// checked as a likely misspelling rather than skipped.
const NAME = /^[A-Za-z_][\w-]*$/;
const QUOTED = /^"([A-Za-z_][\w-]*)"$/;
const ASSIGNMENT = /^([A-Za-z_][\w-]*)\s*[:=]\s*(\S.*)$/;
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
    const bare = span.replace(/\(\)$/, "");
    if (NAME.test(bare) && Object.hasOwn(tools, bare)) {
      tool = bare;
      refs.push({ tool, token: span, ok: true });
      continue;
    }
    const schema = tool ? tools[tool] : { params: [] };
    const assignment = ASSIGNMENT.exec(span);
    const name = NAME.test(bare) ? bare : QUOTED.exec(span)?.[1];
    if (assignment) {
      const [, name, value] = assignment;
      const path = schema.params.find((p) => leaf(p) === name);
      const allowed = path && schema.enums?.[path];
      const ok = Boolean(path) && (!allowed || schema.unrestrictedParams?.includes(path) || allowed.includes(value.replace(/^"(.*)"$/, "$1")));
      refs.push({ tool, token: span, ok });
    } else if (name) {
      const isParam = schema.params.some((p) => leaf(p) === name);
      const isValue = Object.values(schema.enums ?? {}).some((values) => values.includes(name));
      refs.push({ tool, token: span, ok: isParam || isValue });
    }
  }
  return refs;
}

// Every ref in a mapping's Tool actions table, with its line number and cell.
export function mappingRefs(markdown, snapshot) {
  return toolActionRows(markdown).flatMap(([line, cells]) =>
    cellRefs(cells.at(-1), snapshot.tools).map((ref) => ({ line, cell: cells.at(-1), ...ref })),
  );
}

// A snapshot that a failed probe left empty or cut short names its file.
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
}

export function loadSchemas(root = repoRoot) {
  const dir = join(root, SCHEMA_DIR);
  const declared = readJson(join(dir, DECLARED));
  const snapshots = readdirSync(dir)
    .filter((file) => file.endsWith(".json") && file !== DECLARED)
    .sort()
    .map((file) => ({ file: `${SCHEMA_DIR}/${file}`, ...readJson(join(dir, file)) }));
  return { declared, snapshots };
}

// Schemas for tools present in one variant. Older snapshots carry only
// membership and the union, which is enough for a tool exclusive to a variant.
export function variantTools(snapshot, variant) {
  if (!snapshot.variants?.includes(variant)) {
    throw new Error(`${snapshot.file ?? snapshot.id ?? snapshot.runtime}: unknown variant "${variant}"`);
  }
  return Object.fromEntries(
    Object.entries(snapshot.tools).flatMap(([name, { variants, unrestrictedParams, ...union }]) =>
      !variants || variants.includes(variant) ? [[name, snapshot.variantSchemas?.[variant]?.[name] ?? union]] : []),
  );
}

function variantCellFaults(snapshot, claim, present, markdown) {
  const rows = toolActionRows(markdown).filter(([, cells]) => cells[0] === claim.row);
  const [line, cells] = rows[0] ?? [];
  const cell = cells?.at(-1);
  const missing = `missing variant-scoped phrasing for \`${claim.tool}\` in Tool actions row "${claim.row}"`;
  if (rows.length !== 1 || !claim.cell || cell !== claim.cell) return [missing];
  const isClaimedTool = ({ tool, token }) => tool === claim.tool && token.replace(/\(\)$/, "") === tool;
  const unionRefs = cellRefs(cell, snapshot.tools);
  if (!unionRefs.some(isClaimedTool)) return [missing];
  if (!Object.hasOwn(present, claim.tool)) return [];

  const unionArguments = new Set(unionRefs.filter((ref) => ref.ok && ref.tool === claim.tool && !isClaimedTool(ref)).map(({ token }) => token));
  if (!unionArguments.size) return [];
  const membership = snapshot.tools[claim.tool].variants ?? snapshot.variants;
  if (!Object.hasOwn(snapshot, "variantSchemas") && membership.length !== 1) {
    return [`${line}: re-probe ${snapshot.file} for variant-specific parameters of \`${claim.tool}\``];
  }
  const tools = { ...snapshot.tools, [claim.tool]: present[claim.tool] };
  return cellRefs(cell, tools)
    .filter(({ tool, token, ok }) => !ok && tool === claim.tool && unionArguments.has(token))
    .map(({ token }) => `${line}: \`${token}\` is not in \`${claim.tool}\` for variant "${claim.variant}" (${snapshot.file})`);
}

// The faults in the declarations and each mapping, as strings, plus the
// runtimes declared unknown. Entries in declared.json and snapshots join to
// RUNTIMES by stable runtime `id`. An exception lists `tokens` that share one
// runtime id, one tool (null for none), and one reason. With a `phrase`, it
// matches only in a cell that contains the phrase, so a token one row names
// on purpose still fails in another row, or in the same row reworded.
// `variantClaims` check mode-specific tool claims against the specific probed
// variants where the tool is present or absent rather than the merged union.
export function checkRuntimes({ declared, snapshots }, read = (path) => readFileSync(join(repoRoot, path), "utf8")) {
  const faults = [];
  const byId = new Map(RUNTIMES.map((runtime) => [runtime.id, runtime]));
  const unknown = declared.unknown ?? {};
  for (const id of Object.keys(unknown)) {
    if (!byId.has(id)) faults.push(`${DECLARED}: unknown names "${id}", which is no RUNTIMES id`);
    else if (!unknown[id]?.trim()) faults.push(`${DECLARED}: ${byId.get(id).name}'s unknown reason is empty`);
  }
  const excepted = [];
  for (const { runtime: id, tool = null, tokens, phrase, why } of declared.exceptions ?? []) {
    if (!byId.has(id)) {
      faults.push(`${DECLARED}: exception names "${id}", which is no RUNTIMES id`);
    } else if (!Array.isArray(tokens) || !tokens.length || !why?.trim()) {
      faults.push(`${DECLARED}: a ${byId.get(id).name} exception needs a non-empty tokens list and a why`);
    } else {
      excepted.push(...tokens.map((token) => ({ id, name: byId.get(id).name, tool, token, phrase, used: false })));
    }
  }
  for (const { file, id, runtime } of snapshots) {
    const row = byId.get(id);
    if (!row) faults.push(`${file}: id "${id}" is no RUNTIMES id`);
    else if (runtime !== row.name) faults.push(`${file}: runtime "${runtime}" != RUNTIMES name "${row.name}" for id "${id}"`);
    if (id && snapshots.filter((s) => s.id === id).length > 1) faults.push(`${file}: ${id} has more than one snapshot`);
  }
  const snapshotById = new Map(snapshots.filter((s) => s.id).map((s) => [s.id, s]));
  for (const claim of declared.variantClaims ?? []) {
    const row = byId.get(claim.runtime);
    const snapshot = snapshotById.get(claim.runtime);
    if (!row) {
      faults.push(`${DECLARED}: variantClaim names "${claim.runtime}", which is no RUNTIMES id`);
      continue;
    }
    if (!snapshot) {
      faults.push(`${DECLARED}: variantClaim for ${row.name} (${claim.tool}) has no snapshot`);
      continue;
    }
    if (!snapshot.variants?.includes(claim.variant)) {
      faults.push(`${DECLARED}: variantClaim for ${row.name} names unknown variant "${claim.variant}"`);
      continue;
    }
    const required = [[claim.variant, claim.tool]];
    for (const absent of claim.absentIn ?? []) {
      if (!snapshot.variants?.includes(absent)) {
        faults.push(`${DECLARED}: variantClaim for ${row.name} names unknown absentIn variant "${absent}"`);
        continue;
      }
      if (Object.hasOwn(variantTools(snapshot, absent), claim.tool)) {
        faults.push(`${DECLARED}: ${row.name} variant "${absent}" unexpectedly exposes \`${claim.tool}\` (${snapshot.file})`);
      }
      if (claim.fallbackTool) required.push([absent, claim.fallbackTool]);
    }
    const markdown = read(row.tools);
    const cellFaults = new Set();
    for (const [variant, tool] of required) {
      const present = variantTools(snapshot, variant);
      if (!Object.hasOwn(present, tool)) {
        faults.push(`${DECLARED}: ${row.name} variant "${variant}" does not expose \`${tool}\` (${snapshot.file})`);
      }
      for (const fault of variantCellFaults(snapshot, { ...claim, tool, variant }, present, markdown)) cellFaults.add(fault);
    }
    for (const fault of cellFaults) faults.push(`${row.tools}: ${fault}`);
  }
  for (const runtime of RUNTIMES) {
    const snapshot = snapshotById.get(runtime.id);
    if (!snapshot) {
      if (!(runtime.id in unknown)) faults.push(`${runtime.name}: no snapshot in ${SCHEMA_DIR} and no unknown reason in ${DECLARED}`);
      continue;
    }
    if (runtime.id in unknown) faults.push(`${runtime.name}: has a snapshot and an unknown reason in ${DECLARED}`);
    const refs = mappingRefs(read(runtime.tools), snapshot);
    if (!refs.some((ref) => ref.ok && ref.token.replace(/\(\)$/, "") === ref.tool)) {
      faults.push(`${runtime.tools}: its Tool actions table names no tool from ${snapshot.file}`);
    }
    for (const ref of refs.filter((r) => !r.ok)) {
      const matches = excepted.filter(
        (e) => e.id === runtime.id && e.tool === ref.tool && e.token === ref.token && (!e.phrase || ref.cell.includes(e.phrase)),
      );
      for (const exception of matches) exception.used = true;
      if (matches.length) continue;
      const where = ref.tool ? `next to \`${ref.tool}\`` : "with no tool before it";
      faults.push(`${runtime.tools}:${ref.line}: \`${ref.token}\` ${where} is not in ${runtime.name} ${snapshot.version}'s tools (${snapshot.file})`);
    }
  }
  for (const { name, tool, token } of excepted.filter((e) => !e.used)) {
    faults.push(`${DECLARED}: the ${name} exception for \`${token}\` (tool ${tool}) matches no unresolved token`);
  }
  return { faults, unknown: Object.entries(unknown).map(([id, why]) => `${byId.get(id)?.name ?? id}: ${why}`) };
}

if (isMain(import.meta.url)) {
  const { faults, unknown } = checkRuntimes(loadSchemas());
  for (const line of unknown) console.log(`unknown: ${line}`);
  for (const fault of faults) console.error(fault);
  process.exit(faults.length ? 1 : 0);
}
