#!/usr/bin/env bun
// Stamps facts that live in one source file into every file that carries a
// copy, and validates cross-file contracts. Idempotent; run it after editing
// a source of truth. CI contract: `bun tools/generate.mjs --check` writes
// nothing and fails when a committed copy is stale, so it cannot ship.
//
// Sources of truth:
//   VERSION  -> the "version" field in the Claude Code manifests and each RUNTIMES row's manifest
//   CHANGES.md must carry a heading for the current VERSION (release completeness)
//   each skill's frontmatter (name + description) defines the shared Agent
//   Skills boundary consumed natively by Codex, Prime, opencode, and Gemini CLI
//   plugins/pstack/models.json (the model policy: role defaults, diverse panel,
//   available slugs, and one block per RUNTIMES row: Codex equivalents, Pi IDs)
//     -> each model-consuming skill's "## Models" and "## Reasoning effort" sections
//     -> setup-pstack's Models section and override-sheet block
//     -> the "## Model names" section of each runtime's mapping file
//        (poteto-mode/references/codex-tools.md, pi-tools.md, copilot-tools.md)
//   the Per-skill notes table in poteto-mode/references/codex-tools.md
//     -> the Codex preamble under the first heading of each listed skill's SKILL.md
//   the Per-skill notes table in poteto-mode/references/copilot-tools.md
//     -> the GitHub Copilot preamble under the same heading, after any Codex one
//   DRIVER_PLAYBOOKS -> the driver-skill line under each playbook's first heading
//   plugins/pstack/models.json's roles, again
//     -> the role list in setup-pstack's scripts/sheet.awk, which checks a Copilot sheet
//     -> the list of skills that dispatch on role models in hooks/session-start-copilot.md
//   plugins/pstack/agents/comment-sicko.md, LICENSE, LICENSE-cursor-team-kit,
//   and NOTICE-skills.md
//     -> portable copies under poteto-mode/references/{agents,licenses}/
//   each principle-* skill name
//     -> its agents/openai.yaml, which keeps it out of Codex's implicit catalog
//   No other model name (a claude-* ID or a backticked family name) may appear
//   in skill prose; the scan below fails on strays.
//
// Also validated: each RUNTIMES row's packaging, through the row's `validate`
// (tools/runtimes.mjs), and every hooks file, the Claude Code plugin's and the
// ones each row's manifest names. docs/reference.md's "Slash commands" table
// must hold one row per public skill (every Agent Skill not marked
// user-invocable: false); a skill without a row or a row without a skill
// fails by name.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { CLAUDE_CODE } from "./harnesses/claude.mjs";
import { obligationFaults, renderWakeUpVerdicts } from "./harnesses/obligations.mjs";
import { validateHooks } from "./hook-schema.mjs";
import {
  between,
  fenceUnder,
  lineStartingWith,
  parseFrontmatter,
  proseLines,
  section,
  subSection,
  tableRows,
  versionHeadings,
} from "./markdown.mjs";
import {
  effortSection,
  loadModels,
  modelsSection,
  overrideSheetBlock,
  setupModelsSection,
  sheetRoles,
} from "./models.mjs";
import { agentSkills, COMMANDS_DOC, pluginAgents, publicSkills, slashCommands, validatePluginLayout } from "./plugin-layout.mjs";
import { isMain, PLUGIN, repoRelative, SKILLS } from "./plugin.mjs";
import {
  autoRoutingRuntimesSentence,
  declaredUnknowns,
  envOptOutPhrase,
  envOptOutSheetOnlyClause,
  hookRoutingSentence,
  localCopySentence,
  OBLIGED,
  PLATFORM_ADAPTATION_OPEN,
  platformAdaptation,
  registryFaults,
  RUNTIMES,
  sessionHookRuntimesSentence,
} from "./runtimes.mjs";
import { markdownFiles, pathIsInside, validateProsePaths, validateSkillsTree } from "./validate-skills.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

const VERSIONED_MANIFESTS = [
  ".claude-plugin/marketplace.json",
  `${PLUGIN}/.claude-plugin/plugin.json`,
  "installer/package.json",
  ...RUNTIMES.filter((runtime) => runtime.manifest).map((runtime) => runtime.manifest),
];

export const PORTABLE_ASSETS = [
  {
    source: "plugins/pstack/agents/comment-sicko.md",
    target: "poteto-mode/references/agents/comment-sicko.md",
  },
  { source: "LICENSE", target: "poteto-mode/references/licenses/LICENSE" },
  {
    source: "LICENSE-cursor-team-kit",
    target: "poteto-mode/references/licenses/LICENSE-cursor-team-kit",
  },
  { source: "LICENSE-thermos", target: "poteto-mode/references/licenses/LICENSE-thermos" },
  { source: "NOTICE-skills.md", target: "poteto-mode/references/licenses/NOTICE.md" },
  {
    source: "plugins/pstack/skills/reflect/scripts/script-lib.mjs",
    target: "poteto-mode/scripts/shared/script-lib.mjs",
  },
];

// The generator removes every entry of these directories that no planned path
// runs through, so no hand-written file may live in one. Harness-specific owned
// directories are declared on their adapters under tools/harnesses/.
export const OWNED_DIRS = [
  `${SKILLS}/poteto-mode/references/agents`,
  `${SKILLS}/poteto-mode/references/licenses`,
  `${SKILLS}/poteto-mode/scripts/shared`,
  ...RUNTIMES.flatMap((runtime) => runtime.ownedDirs ?? []),
];

// Replace the manifest's single "version" value, preserving all formatting.
// Exactly one "version" field per manifest is a precondition: a second one
// (say, from a future nested object) would make the blind replace ambiguous,
// so fail loudly and force this function to grow a targeted path instead.
export function stampVersion(text, version, file) {
  const fields = text.match(/"version"\s*:\s*"[^"]*"/g) ?? [];
  if (fields.length !== 1) {
    throw new Error(`${file}: expected exactly 1 "version" field, found ${fields.length}`);
  }
  return text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
}

// Plugin auto-update installs by version number (CONTRIBUTING, Releasing), so
// a CHANGES entry whose VERSION bump was forgotten ships nothing.
export function assertChangesHeading(changelog, version) {
  const lines = proseLines(changelog);
  const current = lines.find((line) => line.startsWith(`## ${version} `));
  if (!current) throw new Error(`CHANGES.md has no "## ${version} - <title>" heading`);
  const newest = versionHeadings(changelog)[0];
  if (newest !== current) throw new Error(`CHANGES.md's newest release heading is "${newest}", but VERSION is ${version}`);
  const headings = lines.filter((line) => /^## \d+\.\d+\.\d+/.test(line));
  const malformed = headings.filter((line) => !/^## \d+\.\d+\.\d+ - \S/.test(line));
  if (malformed.length) {
    throw new Error(`CHANGES.md release headings read "## <version> - <title>":\n${malformed.join("\n")}`);
  }
  const versions = headings.map((line) => line.split(" ")[1]);
  const repeated = headings.filter((_, i) => versions.indexOf(versions[i]) !== versions.lastIndexOf(versions[i]));
  if (repeated.length) throw new Error(`CHANGES.md heads two entries with one version:\n${repeated.join("\n")}`);
}

function lineRegion(file, name, prefix, ...replacements) {
  return {
    file,
    name,
    locate(lines) {
      const range = lineStartingWith(prefix)(lines);
      return range && replacements.every(([pattern]) => pattern.test(lines[range[0]])) ? range : null;
    },
    render(lines, [start]) {
      return [replacements.reduce((line, [pattern, replacement]) => line.replace(pattern, () => replacement), lines[start])];
    },
  };
}

function locateRuntimeOptions(lines) {
  const field = lines.indexOf("    id: runtime");
  if (field === -1) return null;
  const end = lines.findIndex((line, i) => i > field && /^  - |^\S/.test(line));
  const options = lines.findIndex((line, i) => i > field && (end === -1 || i < end) && /^      options:/.test(line));
  if (options === -1) return null;
  let afterOptions = options + 1;
  while (lines[afterOptions]?.startsWith("        - ")) afterOptions++;
  return [options, afterOptions];
}

function renderRuntimeOptions(lines, [start, end]) {
  const options = [...OBLIGED.map(({ name }) => name), "Another harness", "More than one, or not specific to a runtime"];
  const replacement = ["      options:", ...options.map((name) => `        - ${name}`)];
  const expected = Bun.YAML.parse(lines.join("\n"));
  const field = expected?.body?.find((entry) => entry.id === "runtime");
  if (field?.type !== "dropdown" || !Array.isArray(field.attributes?.options)) {
    throw new Error(".github/ISSUE_TEMPLATE/bug_report.yml: expected a runtime dropdown with options");
  }
  field.attributes.options = options;
  const updated = Bun.YAML.parse([...lines.slice(0, start), ...replacement, ...lines.slice(end)].join("\n"));
  if (!isDeepStrictEqual(updated, expected)) {
    throw new Error(".github/ISSUE_TEMPLATE/bug_report.yml: generated options must update only the runtime dropdown");
  }
  return replacement;
}

const blankPadded = (body) => ["", ...body.split("\n"), ""];

const SHEET_ROLES_OPEN = "  # Stamped from plugins/pstack/models.json; edit there and rerun tools/generate.mjs.";

// Every generator-owned region: the file it lives in (repo-relative), how to
// find it, and what it renders from the model policy. Adding a stamped region
// means adding a row here; the stray-slug scan exempts exactly these spans.
export function regions(models) {
  const skillFile = (skill) => `plugins/pstack/skills/${skill}/SKILL.md`;
  const rolesBySkill = new Map();
  for (const r of models.roles) {
    if (!rolesBySkill.has(r.skill)) rolesBySkill.set(r.skill, []);
    rolesBySkill.get(r.skill).push(r);
  }
  return [
    ...[...rolesBySkill].map(([skill, roles]) => ({
      file: skillFile(skill),
      name: "Models section",
      locate: section("Models"),
      appendHeading: "## Models",
      render: () => blankPadded(modelsSection(roles)),
    })),
    ...[...rolesBySkill].map(([skill]) => ({
      file: skillFile(skill),
      name: "Reasoning effort section",
      locate: section("Reasoning effort"),
      appendHeading: "## Reasoning effort",
      render: () => blankPadded(effortSection(models.efforts, models.defaultEffort)),
    })),
    {
      file: skillFile("setup-pstack"),
      name: "Models section",
      locate: section("Models"),
      render: () => blankPadded(setupModelsSection(models)),
    },
    {
      file: skillFile("setup-pstack"),
      name: "override sheet",
      locate: fenceUnder("Write the override sheet", "markdown"),
      render: () => [overrideSheetBlock(models)],
    },
    {
      file: skillFile("poteto-mode"),
      name: "Platform Adaptation sentence",
      locate: lineStartingWith(PLATFORM_ADAPTATION_OPEN),
      render: () => [platformAdaptation()],
    },
    ...RUNTIMES.map((runtime) => ({
      file: runtime.tools,
      name: "Model names section",
      locate: section("Model names"),
      render: () => blankPadded(runtime.modelNames(models)),
    })),
    ...RUNTIMES.filter((runtime) => runtime.stampWakeUp).map((runtime) => ({
      file: runtime.tools,
      name: "Wake-up verdicts subsection",
      locate: subSection("Wake-up verdicts"),
      render: () => blankPadded(renderWakeUpVerdicts(runtime)),
    })),
    {
      file: skillFile("setup-pstack").replace("SKILL.md", "scripts/sheet.awk"),
      name: "role list",
      locate: between(SHEET_ROLES_OPEN, "  return n"),
      render: () => sheetRoles(models),
    },
    ...RUNTIMES.flatMap((runtime) => runtime.extraRegions?.(models, { lineStartingWith, tableRows }) ?? []),
    lineRegion(
      skillFile("setup-pstack").replace("SKILL.md", "references/runtimes.md"),
      "session hook runtime list",
      "The role lines are the same everywhere.",
      [/The `session hook` line applies to .+? plugins and to the pstack Pi extension\./, sessionHookRuntimesSentence()],
    ),
    lineRegion(
      skillFile("setup-pstack"),
      "PSTACK_SESSION_HOOK scope",
      "On Claude Code, the plugin's `SessionStart` hook",
      [/On Claude Code, and on .+? when the runtime passes the variable to its hooks,/, envOptOutPhrase().replace(/^o/, "O") + ","],
    ),
    lineRegion(
      skillFile("setup-pstack"),
      "PSTACK_SESSION_HOOK confirm scope",
      "Tell the user where the override was written,",
      [/on Claude Code, or on .+? when the runtime passes the variable to its hooks,/, envOptOutPhrase("or") + ","],
      [/MiniMax Code passes its hooks a fixed set of variables, and the .+? plugins read only the sheet/, envOptOutSheetOnlyClause()],
    ),
    lineRegion(
      "README.md",
      "automatic routing summary",
      "pstack provides automatic routing on ",
      [/^pstack provides automatic routing on .+?\.(?=\s|$)/, autoRoutingRuntimesSentence()],
    ),
    lineRegion(
      "README.md",
      "local copy runtime list",
      "No clone is needed for ",
      [/^No clone is needed for .+?, which install from a local copy of the plugin\./, localCopySentence()],
    ),
    lineRegion(
      "docs/reference.md",
      "hook routing runtime list",
      "All runtimes share [one skills tree]",
      [/Claude Code, .+? use hooks for routing\./, hookRoutingSentence()],
    ),
    lineRegion(
      "docs/reference.md",
      "PSTACK_SESSION_HOOK scope",
      "To disable routing on runtimes that support the session hook setting,",
      [/on Claude Code, and on .+? when the runtime passes the variable to its hooks/, envOptOutPhrase()],
    ),
    {
      file: ".github/ISSUE_TEMPLATE/bug_report.yml",
      name: "runtime dropdown options",
      locate: locateRuntimeOptions,
      render: renderRuntimeOptions,
    },
  ];
}

const PREAMBLE_RUNTIMES = RUNTIMES.filter((runtime) => runtime.preamble);
const DRIVER_LINE = "Resolve the driver skill through [poteto-mode's Non-negotiables](../SKILL.md#non-negotiables).";
const DRIVER_PLAYBOOKS = ["autopilot-full", "multi-phase-plan", "refactoring", "shipping"];
const LEAD_LINES = [...PREAMBLE_RUNTIMES.map((runtime) => runtime.preamble), DRIVER_LINE];

// The skills with a row in a runtime mapping's Per-skill notes table, in row order.
export function noteSkills(runtime, markdown) {
  const lines = markdown.split("\n");
  const range = tableRows(runtime.notesHeader, "| ")(lines);
  if (!range) throw new Error(`${runtime.tools}: "${runtime.notesHeader}" table header not found`);
  return lines.slice(...range).map((row) => {
    const skill = row.match(/^\| `([a-z0-9-]+)` \|/)?.[1];
    if (!skill) throw new Error(`${runtime.tools}: Per-skill notes row does not start with a backticked skill: ${row}`);
    return skill;
  });
}

// The lines the generator owns under a file's first heading, in order, by
// repo-relative file: a runtime's preamble on each skill its Per-skill notes
// table has a row for, in RUNTIMES order, and the driver-skill line on the
// playbooks that drive an app. Every runtime's table must name real skills,
// whether or not it stamps a preamble.
export function loadLeadLines(root = repo) {
  const leads = new Map();
  for (const runtime of RUNTIMES) {
    for (const skill of noteSkills(runtime, readFileSync(join(root, runtime.tools), "utf8"))) {
      const file = `${SKILLS}/${skill}/SKILL.md`;
      if (!existsSync(join(root, file))) throw new Error(`${runtime.tools}: per-skill note for "${skill}", which has no SKILL.md`);
      if (runtime.preamble) leads.set(file, [...(leads.get(file) ?? []), runtime.preamble]);
    }
  }
  for (const playbook of DRIVER_PLAYBOOKS) leads.set(`${SKILLS}/poteto-mode/playbooks/${playbook}.md`, [DRIVER_LINE]);
  return leads;
}

// Put each lead line in its own paragraph under the first heading after the
// frontmatter, in order. Null when there is no heading.
export function stampLeadLine(text, lead) {
  const leads = [lead].flat();
  const lines = text.split("\n");
  const bodyStart = lines[0] === "---" ? lines.indexOf("---", 1) + 1 : 0;
  const heading = lines.findIndex((l, i) => i >= bodyStart && /^#{1,6} /.test(l));
  if (heading === -1) return null;
  const rest = [];
  // A removed lead takes the blank above it only when a blank or the end
  // follows, so the paragraphs on either side of it stay apart.
  lines.slice(heading + 1).forEach((line, i, below) => {
    if (!leads.includes(line)) rest.push(line);
    else if (rest.at(-1) === "" && !below[i + 1]) rest.pop();
  });
  if (rest[0]) rest.unshift("");
  return [...lines.slice(0, heading + 1), ...leads.flatMap((line) => ["", line]), ...rest].join("\n");
}

// Stamp every region the generator owns in `file` (repo-relative). A missing
// anchor throws: a stamped region is a structural contract with the file, not
// an optional nicety. With strict: false a missing anchor is left alone.
export function applyRegions(file, text, models, { strict = true } = {}) {
  const lines = text.split("\n");
  for (const region of regions(models).filter((r) => r.file === file)) {
    const range = region.locate(lines);
    if (!range) {
      if (strict) throw new Error(`${file}: no anchor for the ${region.name} to stamp`);
      continue;
    }
    lines.splice(range[0], range[1] - range[0], ...region.render(lines, range));
  }
  return lines.join("\n");
}

// Frontmatter keys only Cursor reads. The port drops each with any indented
// continuation lines and blank paragraphs.
const CURSOR_ONLY_KEYS = /^(?:mode|icon|color|reminder|is_background):/;

// The port's frontmatter for an upstream skill or plugin agent: `name` is the
// skill's directory or the agent's file name, which is how Claude Code
// registers it; Cursor-only keys go. Upstream ships
// disable-model-invocation: true on every skill; the port drops it on public
// skills and swaps it for user-invocable: false on principle leaves (CHANGES
// 0.9.8, 0.9.9).
function portFrontmatter(file, text) {
  const skill = file.match(/^plugins\/pstack\/skills\/([^/]+)\/SKILL\.md$/)?.[1];
  const name = skill ?? file.match(/^plugins\/pstack\/agents\/([^/]+)\.md$/)?.[1];
  if (!name) return text;
  const { body } = parseFrontmatter(text);
  const kept = [];
  let dropping = false;
  for (const line of text.slice(0, text.length - body.length).split("\n")) {
    dropping = CURSOR_ONLY_KEYS.test(line) || (dropping && /^(?:\s|$)/.test(line));
    if (!dropping) kept.push(line.startsWith("name:") ? `name: ${name}` : line);
  }
  const head = kept.join("\n");
  if (!skill) return head + body;
  const swap = skill.startsWith("principle-") ? "\nuser-invocable: false\n" : "\n";
  return head.replace("\ndisable-model-invocation: true\n", swap) + body;
}

// The port's derivation of an upstream file, as tools/sync.mjs applies it
// before comparing with the local copy: the port's frontmatter, then the
// generator's own stamps, its lead lines first. A Models section is appended as the last H2 when
// upstream has none, which is where every hand-added one already sits. A
// region whose anchor upstream lacks is left unstamped, so the file surfaces
// as forked or conflicted instead of aborting the sync.
export function deriveSkill(file, text, models, leads) {
  const front = portFrontmatter(file, text);
  const line = leads.get(file);
  const out = (line && stampLeadLine(front, line)) || front;
  const lines = out.split("\n");
  for (const region of regions(models).filter((r) => r.file === file && r.appendHeading)) {
    if (region.locate(lines)) continue;
    if (lines.at(-1) !== "") lines.push("");
    lines.push(region.appendHeading, "");
  }
  return applyRegions(file, lines.join("\n"), models, { strict: false });
}

// After stamping, skill prose outside the regions the generator owns may name
// no model: a full claude-* ID is rejected by the Agent tool, and a backticked
// family name hard-codes a default that belongs in models.json.
export function strayModelSlugs(file, text, models) {
  const families = models.available.join("|");
  // Version numbers may sit between claude- and the family (claude-3-opus,
  // claude-3.7-sonnet). An unlisted family is not guessed at: claude-mythos-1
  // has the shape of claude-wt-1.
  const SLUG_RE = new RegExp(`claude-(?:[0-9.]+-)*(?:${families})[0-9a-z.-]*|\`(?:${families})\``);
  const lines = text.split("\n");
  const owned = regions(models)
    .filter((r) => r.file === file)
    .map((r) => r.locate(lines))
    .filter(Boolean);
  const strays = [];
  lines.forEach((line, i) => {
    if (!SLUG_RE.test(line)) return;
    if (owned.some(([s, e]) => i >= s && i < e)) return;
    strays.push(`${file}:${i + 1}: ${line.trim()}`);
  });
  return strays;
}

const isRoutingCriteriaIntro = (line) => line.endsWith("when a task meets any of these:");

function routingCriteriaRange(lines, file) {
  const intro = lines.findIndex(isRoutingCriteriaIntro);
  const start = intro + 2;
  let end = start;
  while (lines[end]?.startsWith("- ")) end++;
  if (intro === -1 || lines[intro + 1] !== "" || end === start || lines[end] !== "" || !lines[end + 1]?.startsWith("It routes")) {
    throw new Error(`${file}: missing shared routing criteria block to stamp`);
  }
  return [start, end + 2];
}

// Every file the generator writes, as exact text by repo-relative path,
// computed from the sources under `root` without writing. Any other entry in
// an owned directory is an orphan. Throws when a source cannot be planned.
// Without `models`, plan loads the model policy from `root` itself.
export function plan(root, models) {
  const read = (rel) => readFileSync(join(root, rel), "utf8");
  const version = read("VERSION").trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`VERSION must be MAJOR.MINOR.PATCH, got "${version}"`);
  assertChangesHeading(read("CHANGES.md"), version);
  models ??= loadModels(root);

  // A stamp edits the text planned so far for its path, so producers on one
  // path compose. A put writes a whole file, so it throws rather than replace
  // different text another producer planned.
  const files = {};
  const current = (rel) => files[rel] ?? read(rel);
  const stamp = (rel, edit) => {
    files[rel] = edit(current(rel));
  };
  const put = (rel, text) => {
    if (Object.hasOwn(files, rel) && files[rel] !== text) throw new Error(`${rel} is planned twice with different text`);
    files[rel] = text;
  };
  for (const file of VERSIONED_MANIFESTS) stamp(file, (text) => stampVersion(text, version, file));
  for (const file of new Set(regions(models).map((r) => r.file))) stamp(file, (text) => applyRegions(file, text, models));
  for (const [file, line] of loadLeadLines(root)) {
    stamp(file, (text) => {
      const stamped = stampLeadLine(text, line);
      if (stamped === null) throw new Error(`${file}: no heading to stamp its lead line under`);
      return stamped;
    });
  }
  // Checked here so a table that disagrees with the public skills fails before anything is written.
  slashCommands(read(COMMANDS_DOC), publicSkills(join(root, SKILLS)));
  const skills = agentSkills(join(root, SKILLS));
  const agents = pluginAgents(join(root, PLUGIN));
  for (const runtime of RUNTIMES.filter((r) => r.stampManifest)) {
    stamp(runtime.manifest, (text) =>
      runtime.stampManifest(text, { skills: skills.map(({ name }) => name) }),
    );
  }
  for (const runtime of RUNTIMES.filter((r) => r.planFiles)) {
    runtime.planFiles({ root, skills, agents, put, stamp });
  }
  for (const dir of OWNED_DIRS) {
    const outer = OWNED_DIRS.find((other) => dir.startsWith(`${other}/`));
    if (outer) throw new Error(`generator-owned directory ${dir} is nested inside ${outer}`);
  }
  const realRoot = realpathSync(root);
  for (const { source, target } of PORTABLE_ASSETS) {
    const path = `${SKILLS}/${target}`;
    if (!OWNED_DIRS.includes(posix.dirname(path))) {
      throw new Error(`${path} is not directly inside a generator-owned directory (${OWNED_DIRS.join(", ")})`);
    }
    if (!pathIsInside(realRoot, realpathSync(join(root, source)))) {
      throw new Error(`${source} resolves outside the repository through a symlink`);
    }
    put(path, read(source));
  }
  put(`${PLUGIN}/LICENSE`, read("LICENSE"));
  // Stamp the shared routing criteria and routing paragraph from
  // session-start-context.md into every Build mandate copy so they never drift:
  // the ones the rows name, and any other file that opens the same way.
  const hookDir = `${PLUGIN}/hooks`;
  const baseMandate = `${hookDir}/session-start-context.md`;
  const baseLines = read(baseMandate).split("\n");
  const sharedCriteria = baseLines.slice(...routingCriteriaRange(baseLines, baseMandate));
  const mandateCopies = new Set(RUNTIMES.filter((runtime) => runtime.mandate).map((runtime) => `${PLUGIN}/${runtime.mandate}`));
  for (const entry of readdirSync(join(root, hookDir)).sort()) {
    const rel = `${hookDir}/${entry}`;
    if (rel === baseMandate || mandateCopies.has(rel) || !entry.endsWith(".md")) continue;
    if (read(rel).split("\n").some(isRoutingCriteriaIntro)) mandateCopies.add(rel);
  }
  for (const rel of mandateCopies) {
    stamp(rel, (text) => {
      const lines = text.split("\n");
      const [start, end] = routingCriteriaRange(lines, rel);
      lines.splice(start, end - start, ...sharedCriteria);
      return lines.join("\n");
    });
  }
  return { files, ownedDirs: OWNED_DIRS };
}

function lstatNoSymlinks(root, path) {
  let at = root;
  let st = null;
  for (const part of path.split("/")) {
    at = join(at, part);
    st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) return null;
    if (st.isSymbolicLink()) throw new Error(`${repoRelative(root, at)} is a symlink; the generator never writes through one`);
  }
  return st;
}

export function changes(root, intended) {
  const pending = [];
  for (const [path, text] of Object.entries(intended.files)) {
    const st = lstatNoSymlinks(root, path);
    if (st && !st.isFile()) throw new Error(`${path} is not a regular file; the generator never overwrites one`);
    if (!st || readFileSync(join(root, path), "utf8") !== text) pending.push({ kind: "write", path });
  }
  const planned = Object.keys(intended.files);
  for (const dir of intended.ownedDirs) {
    if (!lstatNoSymlinks(root, dir)) continue;
    for (const entry of readdirSync(join(root, dir)).sort()) {
      const path = `${dir}/${entry}`;
      if (!planned.some((p) => p === path || p.startsWith(`${path}/`))) pending.push({ kind: "remove", path });
    }
  }
  return pending;
}

export function apply(root, intended, { log = console.log } = {}) {
  const pending = changes(root, intended);
  for (const { kind, path } of pending) {
    const full = join(root, path);
    if (kind === "remove") {
      rmSync(full, { recursive: true, force: true });
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, intended.files[path]);
    }
    log(`${kind}: ${path}`);
  }
  return pending;
}

// Every cross-file contract the tree under `root` breaks, one message per
// failing check. The checks read the tree, not the plan, so on a stale tree
// they see the stale copies. Without `models`, the policy load is one of the checks.
export function problems(root, models) {
  const failures = [];
  const attempt = (check) => {
    try {
      return check();
    } catch (err) {
      failures.push(err.message);
    }
  };
  const pluginRoot = join(root, PLUGIN);
  const skillsDir = join(root, SKILLS);
  const read = (rel) => readFileSync(join(root, rel), "utf8");
  const pathExists = (rel) => existsSync(join(root, rel));
  const packages = RUNTIMES.filter((runtime) => runtime.manifest).map((runtime) =>
    attempt(() => {
      const text = read(runtime.manifest);
      let manifest;
      try {
        manifest = JSON.parse(text);
      } catch (err) {
        throw new Error(`${runtime.manifest}: ${err.message}`);
      }
      if (typeof manifest !== "object" || !manifest) throw new Error(`${runtime.manifest}: not a JSON object`);
      return { runtime, manifest, text };
    }),
  ).filter(Boolean);
  models ??= attempt(() => loadModels(root));
  const statOf = (rel) => {
    const full = join(pluginRoot, rel);
    if (!existsSync(full) || !pathIsInside(realpathSync(pluginRoot), realpathSync(full))) return null;
    return statSync(full);
  };
  if (models) {
    attempt(() => {
      const strays = markdownFiles(skillsDir).flatMap((full) =>
        strayModelSlugs(repoRelative(root, full), readFileSync(full, "utf8"), models),
      );
      if (strays.length) {
        throw new Error(
          `model names outside generator-owned regions (reference the role and its Models section instead):\n` +
            strays.join("\n"),
        );
      }
    });
  }
  attempt(() => {
    const leads = loadLeadLines(root);
    const strays = markdownFiles(skillsDir).flatMap((full) => {
      const file = repoRelative(root, full);
      return readFileSync(full, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          LEAD_LINES.includes(line) && !(leads.get(file) ?? []).includes(line) ? [`${file}:${i + 1}`] : [],
        );
    });
    if (strays.length) {
      throw new Error(
        "generator-owned lead lines outside their files (a runtime preamble needs a row in the Per-skill notes " +
          `table of ${PREAMBLE_RUNTIMES.map((r) => r.tools).join(" or ")}; the driver-skill line belongs to DRIVER_PLAYBOOKS):\n` +
          strays.join("\n"),
      );
    }
  });
  attempt(() => validateSkillsTree(skillsDir));
  attempt(() => validateProsePaths(skillsDir));
  // Windows stat modes cannot represent the POSIX execute bits; Unix checks
  // still verify them, and every host checks that the hook paths exist.
  const checkExecutable = process.platform !== "win32";
  const claude = attempt(() => JSON.parse(read(`${PLUGIN}/.claude-plugin/plugin.json`))) ?? {};
  for (const packaged of packages) attempt(() => packaged.runtime.validate({ ...packaged, claude, read, pathExists, statOf, checkExecutable, agentSkills: (dir) => agentSkills(join(root, dir)), readdir: (rel) => readdirSync(join(root, rel)) }));
  attempt(() => validatePluginLayout(pluginRoot, pluginAgents(pluginRoot, (message) => failures.push(message))));
  const hooksFiles = [{ runtime: CLAUDE_CODE }, ...packages]
    .filter(({ runtime }) => runtime.hookSchema === "claude")
    .flatMap(({ runtime, manifest }) => runtime.hookSources(manifest).map((file) => ({ file, root: runtime.pluginRootVar })));
  for (const { file, root } of hooksFiles) {
    attempt(() => validateHooks(readFileSync(join(pluginRoot, file), "utf8"), { statOf, file, root, checkExecutable }));
  }
  // Each runtime's stable id, install profile, Windows hook form, sheet readers, reflect folder, sessionHookOff, and wakeUp.
  attempt(() => {
    const faults = registryFaults();
    if (faults.length) throw new Error(`tools/runtimes.mjs:\n  ${faults.join("\n  ")}`);
  });
  for (const subject of OBLIGED) {
    attempt(() => {
      const faults = obligationFaults(subject, { read, exists: pathExists });
      if (faults.length) throw new Error(`tools/runtimes.mjs:\n  ${faults.join("\n  ")}`);
    });
  }
  return failures;
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--check")) throw new Error("usage: bun tools/generate.mjs [--check]");
  const check = args.includes("--check");
  const models = loadModels(repo);
  const intended = plan(repo, models);
  const failures = [];
  let pending;
  try {
    pending = check ? changes(repo, intended) : apply(repo, intended);
  } catch (err) {
    failures.push(err.message);
  }
  failures.push(...problems(repo, models));
  if (check && pending?.length) {
    failures.push(
      "generated output is stale; run bun tools/generate.mjs:\n" +
        pending.map(({ kind, path }) => `  ${kind}: ${path}`).join("\n"),
    );
  }
  if (pending?.length === 0) console.log(`ok: ${Object.keys(intended.files).length} generated files current`);
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  if (failures.length) process.exit(1);
  console.log("ok: skill links, prose paths, model slugs, runtime packaging, runtime obligations, plugin layout, agent frontmatter, and hooks pass their checks");
  // Facts a row declares unknown instead of guessing, listed so each stays in view until someone establishes it.
  for (const unknown of declaredUnknowns()) console.log(`unknown: ${unknown}`);
}

// Guarded so importing the generator's validation and rendering functions does
// not regenerate the repo as a side effect.
if (isMain(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  }
}
