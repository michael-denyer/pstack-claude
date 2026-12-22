// What the plugin's own directories ship, read from the tree.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { parseFrontmatter } from "./markdown.mjs";
import { PLUGIN } from "./plugin.mjs";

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
