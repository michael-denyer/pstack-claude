// The skills and agents the plugin ships, read from the tree, and the layout
// rules that hold across them.

import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

import { parseFrontmatter, tableRows } from "./markdown.mjs";
import { PLUGIN, repoRelative } from "./plugin.mjs";
import { markdownFiles, walk } from "./validate-skills.mjs";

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

const INVISIBLE_UNICODE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad\u2028\u2029]/g;
const BINARY_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".wasm", ".zip", ".tar", ".gz", ".pdf"]);

// Exact legitimate invisible characters kept in upstream-synced files.
const ALLOWED_INVISIBLE_UNICODE = [
  // Emoji ZWJ sequence in Unicode label normalization test vector.
  { file: "skills/statechart/scripts/test/labels.ts", codepoint: 0x200d, context: '"👩‍💻",' },
];

function invisibleReason(cp) {
  if (cp === 0x00ad) return "soft hyphen";
  if (cp === 0x200b) return "zero-width space";
  if (cp === 0x200c) return "zero-width non-joiner";
  if (cp === 0x200d) return "zero-width joiner";
  if (cp === 0x200e || cp === 0x200f) return "directional mark";
  if (cp === 0x2028) return "line separator";
  if (cp === 0x2029) return "paragraph separator";
  if (cp >= 0x202a && cp <= 0x202e) return "bidi override/embedding";
  if (cp === 0x2060) return "word joiner";
  if (cp >= 0x2061 && cp <= 0x2064) return "invisible math operator";
  if (cp >= 0x2066 && cp <= 0x2069) return "bidi isolate";
  if (cp === 0xfeff) return "byte order mark / zero-width no-break space";
  return "invisible format character";
}

// Layout invariants that live outside any one skill.
export function validatePluginLayout(pluginRoot, agents) {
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
  const agentNames = agents.map(({ name }) => name);
  const bareDispatches = [];
  for (const file of markdownFiles(join(pluginRoot, "skills"))) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      // The key is a whole word, but a letter that a backslash escapes does
      // not extend it: \b would reject the key after the n of a literal "\n".
      // The text before the key is consumed, not asserted, because a leading
      // lookbehind scanned a long line about nine times slower.
      for (const [, name] of line.matchAll(/(?:^|\W|\\[a-z])subagent_type[\s\\"'`*]*[:=][\s\\"'`*]*([a-z0-9-]+)(?![\w-]|\.\w)/g)) {
        if (agentNames.includes(name)) {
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
  // The same pass rejects invisible, zero-width, and bidi Unicode characters
  // that can hide prompt instructions or Trojan-Source edits.
  const markers = [];
  const invisible = [];
  for (const file of walk(pluginRoot)) {
    if (!lstatSync(file).isFile()) continue;
    if (BINARY_EXTENSIONS.has(extname(file).toLowerCase())) continue;
    const raw = readFileSync(file);
    if (raw.includes(0)) continue;
    const rel = repoRelative(pluginRoot, file);
    raw.toString("utf8").split("\n").forEach((line, i) => {
      if (/^(<{7}|\|{7}|={7}|>{7})( |$)/.test(line)) markers.push(`${rel}:${i + 1}: ${line}`);
      for (const match of line.matchAll(INVISIBLE_UNICODE)) {
        const cp = match[0].codePointAt(0);
        const allowed = ALLOWED_INVISIBLE_UNICODE.some(
          (entry) => entry.file === rel && entry.codepoint === cp && line.trim() === entry.context,
        );
        if (allowed) continue;
        const hex = cp.toString(16).toUpperCase().padStart(4, "0");
        invisible.push(`${rel}:${i + 1}: U+${hex} (${invisibleReason(cp)})`);
      }
    });
  }
  if (markers.length) {
    throw new Error(`unresolved sync conflict markers; resolve each hunk by hand:\n${markers.join("\n")}`);
  }
  if (invisible.length) {
    throw new Error(`invisible or bidi Unicode characters found in plugin files:\n${invisible.join("\n")}`);
  }
}

// A public skill is any Agent Skill not marked user-invocable: false (the
// principle-* leaves). Each has a row in the reference slash-command table.
export function publicSkills(skillsDir) {
  return agentSkills(skillsDir)
    .filter((skill) => skill.userInvocable)
    .map(({ name }) => name);
}

export const COMMANDS_DOC = "docs/reference.md";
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

// Every agent the plugin ships, sorted by file name. Claude Code registers the
// agents/ directory by default, so plugin.json carries no "agents" list. Its
// loader tolerates frontmatter that strict YAML rejects, so an agent file can
// load locally and still be unreadable to another parser. Each agent returned
// has text fields and its file's name. `fail` gets one message naming every
// other file, and throws unless the caller wants the readable agents anyway.
export function pluginAgents(pluginRoot, fail = (message) => { throw new Error(message); }) {
  const dir = join(pluginRoot, "agents");
  if (!existsSync(dir)) return [];
  const agents = [];
  const failures = [];
  for (const entry of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    try {
      const { data, body } = parseFrontmatter(readFileSync(join(dir, entry), "utf8"));
      const { name, description: written } = data ?? {};
      // A folded or literal block ends in a newline.
      const description = typeof written === "string" ? written.trim() : "";
      if (!name || !description) throw new Error("frontmatter needs a name and a description");
      const file = basename(entry, ".md");
      if (name !== file) throw new Error(`frontmatter name "${name}" != file name "${file}"`);
      agents.push({ file: `${PLUGIN}/agents/${entry}`, name, description, instructions: body.trim() });
    } catch (err) {
      failures.push(`./agents/${entry}: ${err.message}`);
    }
  }
  if (failures.length) fail(`agent frontmatter is not readable YAML:\n${failures.join("\n")}`);
  return agents;
}
