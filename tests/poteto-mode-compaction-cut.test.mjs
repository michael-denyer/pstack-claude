// After a compaction, Claude Code re-injects each skill the session invoked, keeping
// its first 5,000 tokens (https://code.claude.com/docs/en/skills#skill-content-lifecycle).
// The bundled code of Claude Code 2.1.325 and 2.1.334 estimates tokens as
// Math.round(length / 4) UTF-16 units, so a longer text keeps its first 19,900 units
// and gains a 100-unit truncation marker that starts with two newlines. Recorded
// re-injections of poteto-mode were cut at exactly 20,000 units through pstack 0.9.139
// and arrived whole from 0.9.142 on (#569).
//
// The re-injected text is "Base directory for this skill: <install dir>\n", the body
// after the frontmatter, then any arguments the skill was invoked with. That first line
// was 116 units on the install these numbers come from; the allowance covers an install
// directory of up to 268. Arguments come after the body, so a cut that lands in them leaves the body
// whole. The Playbooks index, Models and Reasoning effort sit at the end of the body.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const KEPT_WHEN_CUT = 5000 * 4 - 100;
const BASE_DIRECTORY_LINE_ALLOWANCE = 300;

test("poteto-mode's body ends before Claude Code's post-compaction skill cut", () => {
  const skill = fileURLToPath(new URL("../plugins/pstack/skills/poteto-mode/SKILL.md", import.meta.url));
  const text = readFileSync(skill, "utf8");
  const frontmatterEnd = text.indexOf("\n---\n", 4);
  expect(text.startsWith("---\n") && frontmatterEnd > 0).toBe(true);
  const body = text.slice(frontmatterEnd + "\n---\n".length);
  expect(BASE_DIRECTORY_LINE_ALLOWANCE + body.length).toBeLessThanOrEqual(KEPT_WHEN_CUT);
});
