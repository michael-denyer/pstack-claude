// The shared check that a runtime's mapping names every Claude-specific term
// the skills use. Every RUNTIMES row runs the same TERMS, so a new runtime
// fails here until its mapping has a row for each term or DECLARED says why
// it has none. The corpus leaves out every runtime's mapping file, since a
// mapping is not a skill and a term only another mapping uses needs no row.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { PLUGIN } from "../tools/plugin.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";
import { markdownFiles } from "../tools/validate-skills.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const skillsDir = join(repoRoot, PLUGIN, "skills");
const mappings = new Set(RUNTIMES.map((runtime) => join(repoRoot, runtime.tools)));
const skillText = markdownFiles(skillsDir)
  .filter((f) => !mappings.has(f))
  .map((f) => [relative(skillsDir, f), readFileSync(f, "utf8")]);

// Each term is the text a skill may contain, the other spellings a skill uses
// for the same thing (`also`), and the text a mapping's row for it carries
// (`row`). A term the skills stop using drops out of the check.
export const TERMS = [
  { term: "AskUserQuestion", row: "AskUserQuestion" },
  { term: "TodoWrite", row: "TodoWrite" },
  { term: "TaskCreate", row: "TaskCreate" },
  { term: "TaskUpdate", row: "TaskUpdate" },
  { term: "the `Skill` tool", row: "`Skill`" },
  { term: "the `Agent` tool", row: "`Agent`" },
  { term: "subagent_type", row: "subagent_type" },
  { term: "run_in_background", row: "run_in_background" },
  { term: "readonly", row: "readonly" },
  { term: "isolation", row: "isolation" },
  { term: "general-purpose", row: "general-purpose" },
  { term: "pstack:poteto-agent", row: "poteto-agent" },
  { term: "pstack:comment-sicko", row: "comment-sicko" },
  { term: "plugin-dev", row: "plugin-dev" },
  { term: "CLAUDE.md", row: "CLAUDE.md" },
  { term: ".claude/skills", row: ".claude/skills" },
  { term: "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects", also: ["claude-project-dir.mjs"], row: "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" },
  { term: "`loop`", also: ["/loop"], row: "`loop`" },
  { term: "~/.claude/orchestrate", row: "orchestrate/" },
  { term: "mcp__", row: "mcp__" },
];

const MCP_DESKTOP_ONLY = "the skills name one `mcp__` tool, `mcp__ccd_turn__update_plan`, and only for the Claude desktop app";
const noStore = (runtime) =>
  `autopilot-full keeps its program store under \`~/.claude/orchestrate/<slug>/\`, and nothing here says where ${runtime} keeps it`;
const noSkillsFolder = (mapping, runtime) => `${mapping} names no folder ${runtime} loads project skills from`;
const noPluginDev = (mapping, runtime) => `${mapping} does not say whether ${runtime} can load the Claude Code plugin \`plugin-dev:skill-development\``;

// Per RUNTIMES row: `words` a mapping carries for a term in the runtime's own
// names, checked beside the term's row text, and `unmapped` terms its mapping
// has no row for, each with the reason. A row with no entry answers every term.
export const DECLARED = {
  Freehand: {
    unmapped: {
      "plugin-dev": noPluginDev("freehand-tools.md", "Freehand"),
      ".claude/skills": "freehand-tools.md gives Freehand's own project and user skill directories",
      "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects": "The reflect row exports the active Freehand session through the CLI",
      "~/.claude/orchestrate": noStore("Freehand"),
      mcp__: MCP_DESKTOP_ONLY,
    },
  },
  Codex: {
    words: { "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects": "`claude-project-dir.mjs`" },
    unmapped: { mcp__: MCP_DESKTOP_ONLY },
  },
  Pi: { unmapped: { "~/.claude/orchestrate": noStore("Pi"), mcp__: MCP_DESKTOP_ONLY } },
  "GitHub Copilot": {
    words: {
      "`loop`": "`/loop`",
      readonly: "`readonly: true`",
      "the `Agent` tool": "the `Agent`/`Task` tool",
      ".claude/skills": "`.claude/skills/`",
      "pstack:poteto-agent": "`pstack:poteto-agent`",
      "pstack:comment-sicko": "`pstack:comment-sicko`",
      "general-purpose": "`general-purpose`",
    },
  },
  Muse: {
    words: { "the `Agent` tool": "the `Agent`/`Task` tool", "pstack:poteto-agent": "`pstack:poteto-agent`" },
    unmapped: { "~/.claude/orchestrate": noStore("Muse"), mcp__: MCP_DESKTOP_ONLY },
  },
  "MiniMax Code": {
    words: { "`loop`": "`self_reminder`, set again after each check", "pstack:poteto-agent": "`pstack:poteto-agent`" },
    unmapped: { "~/.claude/orchestrate": noStore("MiniMax Code") },
  },
  Antigravity: {
    words: { "`loop`": "Use the `schedule` tool", "pstack:poteto-agent": "`pstack:poteto-agent`", ".claude/skills": "`.claude/skills/`" },
    unmapped: { "~/.claude/orchestrate": noStore("Antigravity") },
  },
  OMP: {
    words: {
      "the `Skill` tool": "the `Skill` tool",
      "pstack:poteto-agent": "`pstack:poteto-agent`",
      "pstack:comment-sicko": "`/references/agents/comment-sicko.md`",
      ".claude/skills": "`.claude/skills`",
    },
    unmapped: { "~/.claude/orchestrate": noStore("OMP"), mcp__: MCP_DESKTOP_ONLY },
  },
  "Kimi Code CLI": {
    words: { "`loop`": "`CronCreate`", "the `Skill` tool": "the `Skill` tool", "the `Agent` tool": "the `Agent`/`Task` tool" },
    unmapped: { "~/.claude/orchestrate": noStore("Kimi Code CLI"), mcp__: MCP_DESKTOP_ONLY },
  },
  "Grok Build": {
    words: { "pstack:poteto-agent": "`pstack:poteto-agent`" },
    unmapped: {
      "plugin-dev": noPluginDev("grok.md", "Grok Build"),
      "CLAUDE.md": "grok.md names no instruction file Grok Build reads in place of `CLAUDE.md`",
      ".claude/skills": noSkillsFolder("grok.md", "Grok Build"),
      "~/.claude/orchestrate": noStore("Grok Build"),
    },
  },
  "DeepSeek Harness": {
    words: {
      AskUserQuestion: "`ask_user_question`",
      TodoWrite: "`todo_write`",
      TaskCreate: "`todo_write`",
      TaskUpdate: "`todo_write`",
      "the `Skill` tool": "`skill`",
      "the `Agent` tool": "`subagent`",
    },
    unmapped: {
      "plugin-dev": noPluginDev("dsh-tools.md", "DeepSeek Harness"),
      "CLAUDE.md": "dsh-tools.md names no instruction file DeepSeek Harness reads in place of `CLAUDE.md`",
      ".claude/skills": noSkillsFolder("dsh-tools.md", "DeepSeek Harness"),
      "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects": "dsh-tools.md names no place DeepSeek Harness keeps session transcripts",
      "~/.claude/orchestrate": noStore("DeepSeek Harness"),
      mcp__: MCP_DESKTOP_ONLY,
    },
  },
  "OpenCode 2": { unmapped: { "~/.claude/orchestrate": noStore("OpenCode 2"), mcp__: MCP_DESKTOP_ONLY } },
  Vibe: {
    words: {
      AskUserQuestion: "`ask_user_question`",
      TodoWrite: "`todo`",
      TaskCreate: "`todo`",
      TaskUpdate: "`todo`",
      "the `Skill` tool": "`skill`",
      "the `Agent` tool": "`agents.spawn`",
    },
    unmapped: {
      "plugin-dev": noPluginDev("vibe-tools.md", "Vibe"),
      "CLAUDE.md":
        "vibe-tools.md names `${VIBE_HOME:-~/.vibe}/AGENTS.md` only as the place to reference the model sheet, and no project file " +
        "Vibe reads in place of `CLAUDE.md`",
      ".claude/skills": noSkillsFolder("vibe-tools.md", "Vibe"),
      "~/.claude/orchestrate": noStore("Vibe"),
      mcp__: MCP_DESKTOP_ONLY,
    },
  },
};

// Each term a row declares unmapped, as "<runtime>: <term>: <why>".
export const declaredUnmapped = () =>
  RUNTIMES.flatMap((runtime) =>
    Object.entries(DECLARED[runtime.name]?.unmapped ?? {}).map(([term, why]) => `${runtime.name}: ${term}: ${why}`),
  );

// Listed so each stays in view until the mapping gains a row for it.
for (const line of declaredUnmapped()) console.log(`unmapped: ${line}`);

for (const runtime of RUNTIMES) {
  const mapping = readFileSync(join(repoRoot, runtime.tools), "utf8");
  const { words = {}, unmapped = {} } = DECLARED[runtime.name] ?? {};
  describe(`${runtime.mapping} coverage`, () => {
    for (const { term, also = [], row } of TERMS) {
      if (Object.hasOwn(unmapped, term)) {
        // A declaration stays honest: once the mapping has the row, it goes.
        test(`${term} is declared unmapped on ${runtime.name}, and ${runtime.mapping} has no row for it`, () => {
          expect(unmapped[term].trim()).not.toBe("");
          expect(mapping).not.toContain(row);
        });
        continue;
      }
      const users = skillText.filter(([, text]) => [term, ...also].some((spelling) => text.includes(spelling))).map(([rel]) => rel);
      test(`${term} (${users.length} files) has a ${runtime.name} mapping`, () => {
        if (!users.length) return;
        expect(mapping).toContain(row);
        if (Object.hasOwn(words, term)) expect(mapping).toContain(words[term]);
      });
    }
  });
}

describe("declared mapping coverage", () => {
  test("every declaration names a RUNTIMES row and terms in the list", () => {
    const terms = TERMS.map(({ term }) => term);
    expect(Object.keys(DECLARED).filter((name) => !RUNTIMES.some((runtime) => runtime.name === name))).toEqual([]);
    for (const [name, { words = {}, unmapped = {}, ...rest }] of Object.entries(DECLARED)) {
      expect({ name, fields: Object.keys(rest) }).toEqual({ name, fields: [] });
      expect({ name, strays: [...Object.keys(words), ...Object.keys(unmapped)].filter((term) => !terms.includes(term)) }).toEqual({ name, strays: [] });
      expect({ name, both: Object.keys(words).filter((term) => Object.hasOwn(unmapped, term)) }).toEqual({ name, both: [] });
    }
  });

  // Adding one is a decision: it lands here by name.
  test("the unmapped terms are the ones listed here", () => {
    const pairs = RUNTIMES.flatMap((runtime) => Object.keys(DECLARED[runtime.name]?.unmapped ?? {}).map((term) => `${runtime.name}: ${term}`));
    expect(pairs).toEqual([
      "Codex: mcp__",
      "Pi: ~/.claude/orchestrate",
      "Pi: mcp__",
      "Muse: ~/.claude/orchestrate",
      "Muse: mcp__",
      "MiniMax Code: ~/.claude/orchestrate",
      "Antigravity: ~/.claude/orchestrate",
      "OMP: ~/.claude/orchestrate",
      "OMP: mcp__",
      "Kimi Code CLI: ~/.claude/orchestrate",
      "Kimi Code CLI: mcp__",
      "Grok Build: plugin-dev",
      "Grok Build: CLAUDE.md",
      "Grok Build: .claude/skills",
      "Grok Build: ~/.claude/orchestrate",
      "DeepSeek Harness: plugin-dev",
      "DeepSeek Harness: CLAUDE.md",
      "DeepSeek Harness: .claude/skills",
      "DeepSeek Harness: ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects",
      "DeepSeek Harness: ~/.claude/orchestrate",
      "DeepSeek Harness: mcp__",
      "OpenCode 2: ~/.claude/orchestrate",
      "OpenCode 2: mcp__",
      "Vibe: plugin-dev",
      "Vibe: CLAUDE.md",
      "Vibe: .claude/skills",
      "Vibe: ~/.claude/orchestrate",
      "Vibe: mcp__",
      "Freehand: plugin-dev",
      "Freehand: .claude/skills",
      "Freehand: ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects",
      "Freehand: ~/.claude/orchestrate",
      "Freehand: mcp__",
    ]);
  });
});
