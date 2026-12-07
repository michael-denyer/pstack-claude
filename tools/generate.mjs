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
import { basename, dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { Type } from "typebox";
import { Value } from "typebox/value";

import { harnessById } from "../installer/lib/harnesses.mjs";
import { code, codeList, isMain, PLUGIN, repoRelative, SKILLS } from "./plugin.mjs";
import {
  autoRoutingRuntimesSentence,
  declaredUnknowns,
  envOptOutPhrase,
  envOptOutSheetOnlyClause,
  envOptOutSheetSentence,
  OBLIGED,
  obligationFaults,
  PLATFORM_ADAPTATION_OPEN,
  platformAdaptation,
  registryFaults,
  renderWakeUpVerdicts,
  RUNTIMES,
  roleSkills,
  sessionHookRuntimesSentence,
} from "./runtimes.mjs";
import { markdownFiles, pathIsInside, validateProsePaths, validateSkillsTree, walk } from "./validate-skills.mjs";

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
];

const VIBE_EXT_DIR = `${PLUGIN}/${harnessById("vibe").layout.add.find((entry) => entry.to === "ai.mistral.vibe").from}`;

// The generator removes every entry of these directories that no planned path
// runs through, so no hand-written file may live in one.
export const OWNED_DIRS = [
  `${SKILLS}/poteto-mode/references/agents`,
  `${SKILLS}/poteto-mode/references/licenses`,
  `${VIBE_EXT_DIR}/agents`,
];

// Codex's per-skill metadata, planned for every principle leaf.
const CODEX_PRINCIPLE_POLICY = "policy:\n  allow_implicit_invocation: false\n";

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

// Yield each prose line or fenced block with its source line offsets.
// A fence opens at three or more
// backticks or tildes indented at most three spaces, and closes at the next
// line that holds nothing but at least as many of the same character.
export function* markdownBlocks(lines) {
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    const line = lines[i];
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence) {
      yield { line, start };
      continue;
    }
    const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`);
    i++;
    while (i < lines.length && !closing.test(lines[i])) i++;
    yield { line, start, close: i };
  }
}

// The release entries' headings in a changelog, newest first, outside code
// blocks. An entry is a heading whose first word carries a version, at any
// level or decoration: "# 1.2.3", "## v1.2.3", "## [1.2.3]". A heading without
// one is not read as an entry, because "## Unreleased" over forgotten work has
// the shape of a preamble section such as "## About this file". The word is
// taken whole and searched from the start of each run of digits, so a long
// run of hashes or digits is read once.
export function versionHeadings(changelog) {
  const leadsWithVersion = (line) => /(?:^|\D)\d+\.\d+\.\d/.test(line.match(/^#+\s*(\S*)/)?.[1] ?? "");
  return proseLines(changelog).filter(leadsWithVersion);
}

// A Markdown file's lines outside fenced code blocks.
export const proseLines = (markdown) =>
  [...markdownBlocks(markdown.split("\n"))].filter((block) => block.close === undefined).map((block) => block.line);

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

// Split a Markdown file into its YAML frontmatter and the text after it.
// `data` is null when the file does not open with a frontmatter block.
export function parseFrontmatter(text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!block) return { data: null, body: text };
  return { data: Bun.YAML.parse(block[1]) ?? {}, body: text.slice(block[0].length) };
}

// Validate the shared subset of the Agent Skills contract before deriving any
// runtime-specific views. Runtime-only frontmatter keys may be ignored by other
// consumers, but every skill needs a portable name and description.
export function agentSkills(skillsDir) {
  const skills = [];
  for (const entry of readdirSync(skillsDir).sort()) {
    const path = join(skillsDir, entry, "SKILL.md");
    if (!statSync(join(skillsDir, entry)).isDirectory() || !existsSync(path)) continue;
    const front = parseFrontmatter(readFileSync(path, "utf8")).data ?? {};
    const name = front.name;
    if (name !== entry) throw new Error(`${path}: frontmatter name "${name}" != directory "${entry}"`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) {
      throw new Error(`${path}: frontmatter name "${name}" is not a portable Agent Skills name`);
    }
    const description = front.description;
    if (typeof description !== "string" || !description) {
      throw new Error(`${path}: skill has no description frontmatter`);
    }
    if (description.length > 1024) {
      throw new Error(`${path}: description exceeds the portable Agent Skills limit of 1024 characters`);
    }
    // CHANGES 0.9.8: on a skill the flag makes the Skill tool refuse the
    // invocation outright, which breaks the SessionStart mandate. Upstream
    // ships it on every skill; the sync derivation strips it.
    if (front["disable-model-invocation"] === true) {
      throw new Error(`${path}: disable-model-invocation: true breaks model-initiated entry (CHANGES 0.9.8)`);
    }
    const userInvocable = front["user-invocable"] !== false;
    // CHANGES 0.9.9: principle leaves are read by path from poteto-mode and
    // stay out of the slash menu.
    if (name.startsWith("principle-") && userInvocable) {
      throw new Error(`${path}: principle leaves carry user-invocable: false (CHANGES 0.9.9)`);
    }
    skills.push({ name, description, userInvocable });
  }
  return skills;
}

// Layout invariants that live outside any one skill.
export function validatePluginLayout(pluginRoot) {
  // CHANGES 0.9.13 (#22): Claude Code lists a plugin's commands and its
  // user-invocable skills in the slash menu, so a command trampoline beside a
  // same-named skill shows twice.
  if (existsSync(join(pluginRoot, "commands"))) {
    throw new Error(`${PLUGIN}/commands/ exists; remove it, since each skill already serves its own slash command and Claude Code would list a command beside it (CHANGES 0.9.13)`);
  }
  // #265: Codex reads a root plugin.json with an Agent Plugins $schema ahead
  // of .codex-plugin/plugin.json, and loads no plugin hooks in that format, so
  // the SessionStart hook never runs. Each runtime's manifest lives in its own
  // directory instead.
  if (existsSync(join(pluginRoot, "plugin.json"))) {
    throw new Error(`${PLUGIN}/plugin.json exists; Codex then skips the hooks .codex-plugin/plugin.json names (#265)`);
  }
  // An "agents" list replaces Claude Code's default agents/ directory, so it
  // would drop every agent it fails to name.
  const manifest = join(pluginRoot, ".claude-plugin/plugin.json");
  if (existsSync(manifest) && Object.hasOwn(JSON.parse(readFileSync(manifest, "utf8")), "agents")) {
    throw new Error(`${PLUGIN}/.claude-plugin/plugin.json has an "agents" list; Claude Code registers agents/ by default (#293)`);
  }
  // #58: a plugin's agents register under the plugin namespace, so a dispatch
  // of the bare name errors at runtime with "Agent type 'x' not found".
  const agents = pluginAgentPaths(pluginRoot).map((p) => basename(p, ".md"));
  const bareDispatches = [];
  for (const file of markdownFiles(join(pluginRoot, "skills"))) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      // The key is a whole word, but a letter that a backslash escapes does
      // not extend it: \b would reject the key after the n of a literal "\n".
      // The text before the key is consumed, not asserted, because a leading
      // lookbehind scanned a long line about nine times slower.
      for (const [, name] of line.matchAll(/(?:^|\W|\\[a-z])subagent_type[\s\\"'`*]*[:=][\s\\"'`*]*([a-z0-9-]+)(?![\w-]|\.\w)/g)) {
        if (agents.includes(name)) {
          bareDispatches.push(`${repoRelative(pluginRoot, file)}:${i + 1}: subagent_type: "${name}" (use "pstack:${name}")`);
        }
      }
    });
  }
  if (bareDispatches.length) {
    throw new Error(`plugin agents are dispatched by their namespaced name:\n${bareDispatches.join("\n")}`);
  }
  // tools/sync.mjs writes an unresolved three-way merge with git's markers and
  // still advances the pin, so this check is what keeps it out of a release.
  const markers = [];
  for (const file of walk(pluginRoot)) {
    if (!lstatSync(file).isFile()) continue;
    const raw = readFileSync(file);
    if (raw.includes(0)) continue;
    raw.toString("utf8").split("\n").forEach((line, i) => {
      if (/^(<{7}|\|{7}|={7}|>{7})( |$)/.test(line)) markers.push(`${repoRelative(pluginRoot, file)}:${i + 1}: ${line}`);
    });
  }
  if (markers.length) {
    throw new Error(`unresolved sync conflict markers; resolve each hunk by hand:\n${markers.join("\n")}`);
  }
}

// A public skill is any Agent Skill not marked user-invocable: false (the
// principle-* leaves). Each has a row in the reference slash-command table.
export function publicSkills(skillsDir) {
  return agentSkills(skillsDir)
    .filter((skill) => skill.userInvocable)
    .map(({ name }) => name);
}

const COMMANDS_DOC = "docs/reference.md";
const COMMAND_TABLE_HEADER = "| command | use it when |";

// The reference table lists each public skill once, in editorial order.
// Returns [{ name }] in row order; throws when the row set and the
// public skills disagree, naming each side's leftovers.
export function slashCommands(markdown, skillNames) {
  const lines = markdown.split("\n");
  const range = tableRows(COMMAND_TABLE_HEADER, "|")(lines);
  if (!range) throw new Error(`${COMMANDS_DOC}: "${COMMAND_TABLE_HEADER}" table header not found`);
  const rows = lines.slice(range[0], range[1]).map((line, i) => {
    const m = line.match(/^\| `\/([^`]+)` \| .+ \|$/);
    if (!m) throw new Error(`${COMMANDS_DOC}: slash-command row ${i + 1} is not "| \`/name\` | text |": ${line}`);
    return { name: m[1] };
  });
  const rowNames = new Set(rows.map((r) => r.name));
  const skills = new Set(skillNames);
  const extraRows = [...rowNames].filter((n) => !skills.has(n));
  const missingRows = [...skills].filter((n) => !rowNames.has(n));
  if (extraRows.length || missingRows.length) {
    throw new Error(
      `${COMMANDS_DOC} slash-command table is out of sync with the public skills` +
        (extraRows.length ? `; row without a skill: ${extraRows.join(", ")}` : "") +
        (missingRows.length ? `; skill without a row: ${missingRows.join(", ")}` : ""),
    );
  }
  if (rows.length !== rowNames.size) throw new Error(`${COMMANDS_DOC} slash-command table repeats a command`);
  return rows;
}

// Locators find a generator-owned span of a file and return its [start, end)
// line range, or null when the anchor is absent. The same locator serves the
// stamp (splice the rendered lines in) and the stray-slug scan (skip the
// lines it owns), so the two can never disagree about where a region is.

// The body of a "## <title>" section: everything up to the next "## " heading or EOF.
export const section = (title) => (lines) => {
  const start = lines.indexOf(`## ${title}`);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  return [start + 1, end];
};

// The body of a "### <title>" subsection: everything up to the next "## " or "### " heading or EOF.
export const subSection = (title) => (lines) => {
  const start = lines.indexOf(`### ${title}`);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{2,3} /.test(lines[end])) end++;
  return [start + 1, end];
};

// The inside of the first ```<lang> fence after the `### N. <title>` step
// heading. The ordinal is not part of the anchor, so inserting a step above it
// does not move the region.
export const fenceUnder = (title, lang) => (lines) => {
  let inStep = false;
  for (const { line, start, close } of markdownBlocks(lines)) {
    if (close !== undefined) {
      if (inStep && line === "```" + lang) return close < lines.length ? [start + 1, close] : null;
    } else if (/^ {0,3}#{1,3}(?:\s|$)/.test(line)) {
      if (inStep) return null;
      inStep = line.replace(/^### \d+\. /, "### ") === "### " + title;
    }
  }
  return null;
};

// The rows under a markdown table header (header line, separator, then every
// consecutive line starting with rowPrefix).
export const tableRows = (header, rowPrefix) => (lines) => {
  const start = lines.indexOf(header);
  if (start === -1) return null;
  let end = start + 2;
  while (end < lines.length && lines[end].startsWith(rowPrefix)) end++;
  return [start + 2, end];
};

// The lines strictly between the line `open` and the next line `close`.
const between = (open, close) => (lines) => {
  const start = lines.indexOf(open);
  if (start === -1) return null;
  const end = lines.indexOf(close, start + 1);
  return end === -1 ? null : [start + 1, end];
};

// The one line that starts with `prefix`.
const lineStartingWith = (prefix) => (lines) => {
  const at = lines.findIndex((l) => l.startsWith(prefix));
  return at === -1 ? null : [at, at + 1];
};

const blankPadded = (body) => ["", ...body.split("\n"), ""];

const SHEET_ROLES_OPEN = "  # Stamped from plugins/pstack/models.json; edit there and rerun tools/generate.mjs.";
const ROLE_SKILLS_LINE = "Skills that dispatch on role models:";

// awk string literals: models.json role labels and effort levels hold no quote
// or backslash, which parseModels does not check, so check here.
function sheetRoles(models) {
  const quote = (s) => {
    if (/["\\]/.test(s)) throw new Error(`models.json: "${s}" cannot go in an awk string`);
    return `"${s}"`;
  };
  return [
    ...models.roles.map((r) => `  roles[++n] = ${quote(r.role)}`),
    ...models.roles.filter((r) => r.tier === "panel").map((r) => `  panel[${quote(r.role)}] = 1`),
    ...models.efforts.map((level) => `  SHEET_EFFORT[${quote(level)}] = 1`),
  ];
}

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
    {
      file: skillFile("setup-pstack").replace("SKILL.md", "copilot.md"),
      name: "roles by tier",
      locate: tableRows("| Tier | Roles |", "| "),
      render: () =>
        [
          ["Default", "default"],
          ["Strongest", "strongest"],
          ["Worker", "worker"],
          ["Panel", "panel"],
        ].map(([label, tier]) => `| ${label} | ${models.roles.filter((r) => r.tier === tier).map((r) => code(r.role)).join(", ")} |`),
    },
    {
      file: `${PLUGIN}/hooks/session-start-copilot.md`,
      name: "role-model skill list",
      locate: lineStartingWith(ROLE_SKILLS_LINE),
      render: () => [`${ROLE_SKILLS_LINE} ${roleSkills(models).map(code).join(", ")}.`],
    },
    {
      file: skillFile("setup-pstack").replace("SKILL.md", "references/runtimes.md"),
      name: "session hook runtime list",
      locate: lineStartingWith("The role lines are the same everywhere."),
      render: (lines, range) => [
        lines[range[0]].replace(/The `session hook` line applies to [^.]+?\./, sessionHookRuntimesSentence()),
      ],
    },
    {
      file: skillFile("setup-pstack"),
      name: "PSTACK_SESSION_HOOK scope",
      locate: lineStartingWith("On Claude Code, the plugin's `SessionStart` hook"),
      render: (lines, range) => [
        lines[range[0]].replace(
          /On Claude Code, and on [^,]+(?:, [^,]+)* when the runtime passes the variable to its hooks,/,
          `${envOptOutPhrase()[0].toUpperCase()}${envOptOutPhrase().slice(1)},`,
        ),
      ],
    },
    {
      file: skillFile("setup-pstack"),
      name: "PSTACK_SESSION_HOOK confirm scope",
      locate: lineStartingWith("Tell the user where the override was written,"),
      render: (lines, range) => [
        lines[range[0]]
          .replace(
            /on Claude Code, or on [^,]+(?:, [^,]+)* when the runtime passes the variable to its hooks,/,
            `${envOptOutPhrase("or")},`,
          )
          .replace(
            /MiniMax Code passes its hooks a fixed set of variables, and the [^.]+? plugins read only the sheet/,
            envOptOutSheetOnlyClause(),
          ),
      ],
    },
    {
      file: "README.md",
      name: "automatic routing summary",
      locate: lineStartingWith("pstack provides automatic routing on "),
      render: (lines, range) => [
        lines[range[0]].replace(/^pstack provides automatic routing on [^.]+?\./, autoRoutingRuntimesSentence()),
      ],
    },
    {
      file: ".github/ISSUE_TEMPLATE/bug_report.yml",
      name: "runtime dropdown options",
      locate: (lines) => {
        const idLine = lines.indexOf("    id: runtime");
        if (idLine === -1) return null;
        const opts = lines.indexOf("      options:", idLine);
        if (opts === -1) return null;
        let end = opts + 1;
        while (end < lines.length && lines[end].startsWith("        - ")) end++;
        return [opts + 1, end];
      },
      render: () => [
        ...OBLIGED.map((subject) => `        - ${subject.name}`),
        "        - Another harness",
        "        - More than one, or not specific to a runtime",
      ],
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

// A role's "models" names a tier (default, strongest, worker, panel) or lists slugs.
// A tier resolves to its models and stays on the role as `tier`, so moving a
// tier is one edit and the Codex mapping can follow the same keys.
export function resolveModels(models) {
  return {
    ...models,
    roles: models.roles.map((r) =>
      typeof r.models === "string" ? { ...r, tier: r.models, models: [models.tiers[r.models]].flat() } : r,
    ),
  };
}

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const TIERS = ["default", "strongest", "worker", "panel"];

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Check models.json's shape and resolve its tiers, throwing with the offending
// role, tier, or slug named. Parse fails naming the document or entry when the
// root or a roles entry is missing or not an object, so a typo cannot throw a
// bare TypeError mid-load.
// `skillExists(skill)` reports whether a role's skill directory carries a
// SKILL.md.
export function parseModels(raw, skillExists) {
  const fail = (message) => {
    throw new Error(`models.json: ${message}`);
  };
  const unique = (list, owner) => {
    const seen = new Set();
    for (const item of list) {
      if (seen.has(item)) fail(`${owner} lists "${item}" twice`);
      seen.add(item);
    }
  };
  // A typo that makes the document null or a non-object must name models.json,
  // not throw a bare TypeError when the first field is read.
  if (!isObject(raw)) fail("must be an object");
  for (const key of ["available", "efforts", "roles"]) if (!Array.isArray(raw[key])) fail(`"${key}" must be a list`);
  for (const key of ["tiers", ...RUNTIMES.filter((runtime) => runtime.key).map((runtime) => runtime.key)]) {
    if (!isObject(raw[key])) fail(`"${key}" must be an object`);
  }
  const available = new Set(raw.available);
  unique(raw.available, "available");
  for (const tier of TIERS) {
    if (!Object.hasOwn(raw.tiers, tier)) fail(`tiers has no "${tier}", which a stamped region renders from`);
  }
  const tierLists = new Map();
  for (const [tier, value] of Object.entries(raw.tiers)) {
    const slugs = [value].flat();
    unique(slugs, `tier "${tier}"`);
    for (const slug of slugs) {
      if (!available.has(slug)) fail(`tier "${tier}" names "${slug}", which is not in available`);
    }
    tierLists.set(slugs.join(), tier);
  }
  const labels = new Set();
  for (const [i, role] of raw.roles.entries()) {
    // A typo that makes a role entry null or a non-object must name the entry,
    // not throw a bare TypeError when the first field is read.
    if (!isObject(role)) fail(`roles[${i}] must be an object`);
    if (labels.has(role.role)) fail(`role "${role.role}" appears twice`);
    labels.add(role.role);
    if (!skillExists(role.skill)) fail(`role "${role.role}" names skill "${role.skill}", which has no SKILL.md`);
    if (typeof role.models === "string") {
      if (!Object.hasOwn(raw.tiers, role.models)) {
        fail(`role "${role.role}" names tier "${role.models}", which tiers does not define`);
      }
      continue;
    }
    if (!Array.isArray(role.models) || role.models.length === 0) {
      fail(`role "${role.role}" needs a tier name or a non-empty list of models`);
    }
    for (const slug of role.models) {
      if (!available.has(slug)) fail(`role "${role.role}" names "${slug}", which is not in available`);
    }
    const tier = tierLists.get(role.models.join());
    if (tier) fail(`role "${role.role}" lists tier "${tier}" literally; name the tier`);
  }
  unique(raw.efforts, "efforts");
  for (const level of raw.efforts) {
    if (!EFFORT_LEVELS.includes(level)) fail(`effort "${level}" is not one of ${EFFORT_LEVELS.join(", ")}`);
  }
  if (!raw.efforts.includes(raw.defaultEffort) && raw.defaultEffort !== "session") {
    fail(`defaultEffort "${raw.defaultEffort}" is not an effort level or "session"`);
  }
  for (const runtime of RUNTIMES) runtime.checkModels?.(raw[runtime.key], { raw, fail, unique, isObject });
  return resolveModels(raw);
}

export function loadModels(root = repo) {
  const skillsDir = join(root, SKILLS);
  return parseModels(JSON.parse(readFileSync(join(root, PLUGIN, "models.json"), "utf8")), (skill) =>
    existsSync(join(skillsDir, skill, "SKILL.md")),
  );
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

function modelsSection(roles) {
  const bullets = roles.map((r) => `- ${r.role}: ${codeList(r.models)}`).join("\n");
  return (
    "Role defaults, stamped from `plugins/pstack/models.json` (edit there, rerun `tools/generate.mjs`). " +
    "A matching role line in the `pstack-models.md` override sheet overrides each at runtime; `/setup-pstack` writes it and lists its path per runtime.\n\n" +
    bullets
  );
}

// An override value may name a reasoning effort after its slug. Every runtime
// takes the level as a field on the dispatch.
export function effortSection(levels, defaultEffort) {
  return (
    "A role value in the override sheet may name a reasoning effort after its model, as in `opus @xhigh`. " +
    "Levels on Claude Code: " + codeList(levels) + ". Which ones apply depends on the model. " +
    "A value without `@` takes the sheet's `default effort` line, a level or `session`, " +
    `and ${code(defaultEffort)} when the sheet has no such line. On Claude Code, \`session\` sets no effort. ` +
    "On other runtimes, follow the platform mapping for `session`. " +
    "Strip the suffix before reading the model: `inherit-parent` or `auto` still omits `model` " +
    "at every level, and a model name is passed as `model`. " +
    "Pass the level as the dispatch's effort field and keep the `subagent_type` you would otherwise use. " +
    "That is `effort` on the Claude Code `Agent` call and `reasoning_effort` on Codex's `spawn_agent`. " +
    "On Codex, pass `model` and `reasoning_effort` only as the platform mapping's schema check allows. " +
    "On Muse it is `effort` on a Workflow child; a `subagent_spawn` dispatch keeps the session's effort."
  );
}

// Every agent file the plugin ships. Claude Code registers the agents/
// directory by default, so plugin.json carries no "agents" list.
export function pluginAgentPaths(pluginRoot) {
  const dir = join(pluginRoot, "agents");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => `./agents/${f}`)
    : [];
}

// Claude Code's loader tolerates frontmatter that strict YAML rejects, so an
// agent file can load locally and still be unreadable to another parser.
function validateAgentFrontmatter(pluginRoot) {
  const failures = pluginAgentPaths(pluginRoot).flatMap((path) => {
    try {
      const { data } = parseFrontmatter(readFileSync(join(pluginRoot, path), "utf8"));
      if (!data?.name || !data?.description) return [`${path}: frontmatter needs a name and a description`];
      const file = basename(path, ".md");
      return data.name === file ? [] : [`${path}: frontmatter name "${data.name}" != file name "${file}"`];
    } catch (err) {
      return [`${path}: ${err.message}`];
    }
  });
  if (failures.length) throw new Error(`agent frontmatter is not readable YAML:\n${failures.join("\n")}`);
}

function setupModelsSection(models) {
  return (
    "Stamped from `plugins/pstack/models.json` (edit there, rerun `tools/generate.mjs`).\n\n" +
    `- Available Claude models: ${codeList(models.available)}\n` +
    `- Default panel: ${codeList(models.tiers.panel)}\n` +
    `- Reasoning effort levels: ${codeList(models.efforts)}\n` +
    `- Default reasoning effort: ${code(models.defaultEffort)}\n` +
    `- Single-role default: ${code(models.tiers.default)}`
  );
}

// The override sheet the setup skill writes for users. The preamble is fixed;
// the role rows come from models.json.
function overrideSheetBlock(models) {
  const rows = models.roles.map((r) => `${r.role}: ${r.models.join(", ")}`).join("\n");
  return (
    "# pstack model configuration\n\n" +
    "Per-role model overrides for pstack skills. Each pstack SKILL.md names its defaults in a Models section; " +
    "the values here override those defaults. Delete a line to fall back to the skill default. " +
    "A value of `inherit-parent` or `auto` runs that role on the parent session's model (the `Agent` call omits `model`); " +
    "an alias entry in a panel list still counts toward that panel's fan-out. " +
    "A model may carry a reasoning effort, as in `opus @xhigh` (levels: " + models.efforts.join(", ") + "); " +
    "the role's subagent then runs at that level, each entry of a panel list on its own. " +
    "`default effort` sets the level for a value without one; `session` uses the runtime's platform mapping to start from the parent session's effort. On Codex this requires active-turn metadata or an explicit effort choice. " +
    "`session hook: off` stops the supported runtime's pstack routing hook from injecting the poteto-mode mandate; " +
    "any other value, or no line, leaves it on. " +
    envOptOutSheetSentence() + "\n\n" +
    rows +
    `\n\ndefault effort: ${models.defaultEffort}\nsession hook: on`
  );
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

// The hook handler shapes Claude Code documents, one schema per `type`
// (https://code.claude.com/docs/en/hooks, "Hook handler fields"), plus Codex's
// commandWindows and Copilot's powershell on a command hook. A key no type
// lists is a fault, so a misspelt override cannot be dropped without notice.
const HOOK_FIELDS = {
  if: Type.Optional(Type.String()),
  timeout: Type.Optional(Type.Number()),
  statusMessage: Type.Optional(Type.String()),
  once: Type.Optional(Type.Boolean()),
};
const hookType = (type, fields) =>
  Type.Object({ type: Type.Literal(type), ...fields, ...HOOK_FIELDS }, { additionalProperties: false });
const HOOK_TYPES = {
  command: hookType("command", {
    command: Type.String(),
    commandWindows: Type.Optional(Type.String()),
    powershell: Type.Optional(Type.String()),
    args: Type.Optional(Type.Array(Type.String())),
    async: Type.Optional(Type.Boolean()),
    asyncRewake: Type.Optional(Type.Boolean()),
    shell: Type.Optional(Type.Union([Type.Literal("bash"), Type.Literal("powershell")])),
  }),
  http: hookType("http", {
    url: Type.String(),
    headers: Type.Optional(Type.Record(Type.String(), Type.String())),
    allowedEnvVars: Type.Optional(Type.Array(Type.String())),
  }),
  mcp_tool: hookType("mcp_tool", {
    server: Type.String(),
    tool: Type.String(),
    input: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  }),
  prompt: hookType("prompt", { prompt: Type.String(), model: Type.Optional(Type.String()) }),
  agent: hookType("agent", { prompt: Type.String(), model: Type.Optional(Type.String()) }),
};
const MATCHER_GROUP = Type.Object(
  { matcher: Type.Optional(Type.String()), hooks: Type.Array(Type.Object({ type: Type.String() })) },
  { additionalProperties: false },
);
const HOOKS_FILE = Type.Object({ hooks: Type.Record(Type.String(), Type.Array(MATCHER_GROUP)) });

// typebox reports an unknown key twice, as a false schema at the key and as
// additionalProperties on its object; the second names every such key.
function shapeFaults(schema, value, subject) {
  return [...Value.Errors(schema, value)]
    .filter((error) => error.keyword !== "boolean")
    .map((error) =>
      error.keyword === "additionalProperties"
        ? `unknown key ${error.params.additionalProperties.join(", ")}`
        : `${error.instancePath.slice(1).replaceAll("/", ".") || subject} ${error.message}`,
    );
}

// A hooks file must have the documented shape, every ${<root>}/<path> a
// command hook names must exist in the plugin, and one the command executes
// directly must be executable, or the SessionStart hook fails silently for
// every user.
// The root is the variable the runtime exports with the plugin's directory.
export function validateHooks(hooksJson, { statOf, file = "hooks/hooks.json", root = "CLAUDE_PLUGIN_ROOT", checkExecutable = true }) {
  const raw = JSON.parse(hooksJson);
  const faults = shapeFaults(HOOKS_FILE, raw, "file");
  if (faults.length) throw new Error(`${file}:\n  ${faults.join("\n  ")}`);
  for (const [event, groups] of Object.entries(raw.hooks)) {
    for (const hook of groups.flatMap((group) => group.hooks)) {
      const schema = Object.hasOwn(HOOK_TYPES, hook.type) ? HOOK_TYPES[hook.type] : undefined;
      if (!schema) {
        faults.push(`${event}: hook type "${hook.type}" is not one of ${Object.keys(HOOK_TYPES).join(", ")}`);
        continue;
      }
      const shape = shapeFaults(schema, hook, "hook");
      if (shape.length) {
        faults.push(...shape.map((fault) => `${event}: ${fault}`));
        continue;
      }
      if (hook.type !== "command") continue;
      // Copilot runs powershell on Windows in place of command, and PowerShell
      // reads the root from $env. `exit 0`, a PreToolUse hook that leaves each
      // call to Copilot, is the one override that names no plugin file.
      const commands = [
        [hook.command, `\\$\\{${root}\\}/`],
        [hook.commandWindows, `\\$\\{${root}\\}/`],
        [hook.powershell === "exit 0" ? undefined : hook.powershell, `\\$env:${root}/`],
      ];
      for (const [command, reference] of commands) {
        if (command === undefined) continue;
        const refs = [...command.matchAll(new RegExp(`${reference}([^"\\s]+)`, "g"))].map((m) => m[1]);
        if (!refs.length) {
          faults.push(`${event}: command does not reference \${${root}}: ${command}`);
          continue;
        }
        const executed = command.replace(/^"/, "").startsWith(`\${${root}}/`);
        refs.forEach((rel, i) => {
          const st = statOf(rel);
          if (!st) faults.push(`${event}: ${rel} does not exist in the plugin`);
          else if (checkExecutable && i === 0 && executed && !(st.mode & 0o111)) faults.push(`${event}: ${rel} is not executable`);
        });
      }
    }
  }
  if (faults.length) throw new Error(`${file}:\n  ${faults.join("\n  ")}`);
}

// Every file the generator writes, as exact text by repo-relative path,
// computed from the sources under `root` without writing. Any other entry in
// an owned directory is an orphan. Throws when a source cannot be planned.
// Without `models`, plan loads the model policy from `root` itself.
// The Claude agents, as Vibe's native plugin format needs them: the frontmatter
// name and description, and the body after the frontmatter as instructions.
export function claudeAgents(root) {
  const dir = `${PLUGIN}/agents`;
  return readdirSync(join(root, dir))
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => {
      const text = readFileSync(join(root, dir, file), "utf8");
      const front = text.match(/^---\n([\s\S]*?)\n---\n/);
      if (!front) throw new Error(`${dir}/${file}: no frontmatter`);
      const name = front[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
      const description = front[1].match(/^description:\s*(.+)$/m)?.[1]?.trim();
      if (!name || !description) throw new Error(`${dir}/${file}: frontmatter needs name and description`);
      return { file: `${dir}/${file}`, name, description, instructions: text.slice(front[0].length).trim() };
    });
}

// Vibe caps a subagent description at 300 characters. Cut at the last sentence
// that fits, and refuse a first sentence that does not, so a human shortens the
// source rather than the generator inventing a description.
export function vibeDescription(description, file) {
  if (description.length <= 300) return description;
  let out = "";
  for (const sentence of description.match(/[^.!?]+[.!?]+/g) ?? []) {
    if ((out + sentence).trim().length > 300) break;
    out += sentence;
  }
  out = out.trim();
  if (!out) throw new Error(`${file}: the first sentence exceeds Vibe's 300-character description limit`);
  return out;
}

// One Vibe subagent document. JSON string escaping is a subset of TOML's basic
// string escapes, so the instructions survive quotes, backslashes and newlines.
export function vibeAgentToml({ file, name, description, instructions }) {
  return [
    `# Generated from ${file} by tools/generate.mjs.`,
    "schema_version = 1",
    'agent_type = "subagent"',
    `description = ${JSON.stringify(vibeDescription(description, file))}`,
    `instructions = ${JSON.stringify(instructions)}`,
    "",
  ].join("\n");
}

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
  for (const runtime of RUNTIMES.filter((r) => r.stampManifest)) {
    stamp(runtime.manifest, (text) =>
      runtime.stampManifest(text, { skills: agentSkills(join(root, SKILLS)).map(({ name }) => name) }),
    );
  }
  // #543: Codex ignores user-invocable, so principle leaves reach its catalog
  // unless per-skill policy metadata opts them out of implicit invocation.
  for (const { name } of agentSkills(join(root, SKILLS)).filter(({ name }) => name.startsWith("principle-"))) {
    put(`${SKILLS}/${name}/agents/openai.yaml`, CODEX_PRINCIPLE_POLICY);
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
  // session-start-context.md into every Build mandate copy so they never drift.
  const baseMandatePath = `${PLUGIN}/hooks/session-start-context.md`;
  const baseLines = read(baseMandatePath).split("\n");
  const criteriaStart = baseLines.findIndex((line) => line.startsWith("- "));
  const criteriaEnd = baseLines.findIndex((line) => line.startsWith("It routes"));
  const sharedCriteria = baseLines.slice(criteriaStart, criteriaEnd + 1);
  for (const entry of readdirSync(join(root, PLUGIN, "hooks")).sort()) {
    if (!entry.endsWith(".md") || entry === "session-start-context.md") continue;
    const rel = `${PLUGIN}/hooks/${entry}`;
    if (!read(rel).includes("when a task meets any of these:")) continue;
    stamp(rel, (text) => {
      const lines = text.split("\n");
      const start = lines.findIndex((line) => line.startsWith("- "));
      const end = lines.findIndex((line) => line.startsWith("It routes"));
      if (start === -1 || end === -1 || end < start) {
        throw new Error(`${rel}: missing shared routing criteria block to stamp`);
      }
      lines.splice(start, end - start + 1, ...sharedCriteria);
      return lines.join("\n");
    });
  }
  for (const agent of claudeAgents(root)) {
    put(`${VIBE_EXT_DIR}/agents/${agent.name}.toml`, vibeAgentToml(agent));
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
  for (const packaged of packages) attempt(() => packaged.runtime.validate({ ...packaged, read, pathExists, statOf, checkExecutable, agentSkills: (dir) => agentSkills(join(root, dir)), readdir: (rel) => readdirSync(join(root, rel)) }));
  attempt(() => validatePluginLayout(pluginRoot));
  attempt(() => validateAgentFrontmatter(pluginRoot));
  const hooksFiles = [
    { file: "hooks/hooks.json" },
    ...packages.flatMap(({ runtime, manifest }) =>
      (runtime.hooks?.(manifest) ?? []).map((file) => ({ file, root: runtime.pluginRootVar })),
    ),
  ];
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
