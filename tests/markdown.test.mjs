// Unit tests for the Markdown readers: the locators that find a span of a file,
// and the frontmatter split.
import { describe, expect, test } from "bun:test";

import { fenceUnder, parseFrontmatter, section, tableRows } from "../tools/markdown.mjs";

const lines = (text) => text.split("\n");
const spanned = (locate, doc) => {
  const span = locate(doc);
  return span && doc.slice(...span);
};

describe("locators", () => {
  test("section spans from the heading to the next ## heading", () => {
    const doc = lines("# T\n\n## Models\n\nold\n\n## Next\nx");
    expect(spanned(section("Models"), doc)).toEqual(["", "old", ""]);
    expect(spanned(section("Next"), doc)).toEqual(["x"]);
    expect(spanned(section("Absent"), doc)).toBeNull();
  });

  test("fenceUnder spans the inside of the first matching fence after the titled step, whatever its number", () => {
    const doc = lines("### 5. Write the override sheet\n\ntext\n```markdown\na\nb\n```\nafter");
    const renumbered = lines("### 6. Write the override sheet\n```markdown\na\n```");
    const unclosed = lines("### 5. Write the override sheet\n```markdown\nunclosed");
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), doc)).toEqual(["a", "b"]);
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), renumbered)).toEqual(["a"]);
    expect(spanned(fenceUnder("Write the override sheet", "yaml"), doc)).toBeNull();
    expect(spanned(fenceUnder("Write", "markdown"), doc)).toBeNull();
    expect(spanned(fenceUnder("Absent", "markdown"), doc)).toBeNull();
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), unclosed)).toBeNull();
  });

  test("fenceUnder ignores headings and fences quoted inside examples", () => {
    const doc = ["~~~~", "### 2. Write the override sheet", "```markdown", "quoted", "```", "~~~~",
      "### 3. Write the override sheet", "````text", "### Later step", "````", "#### Template",
      "```markdown", "owned", "```"];
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), doc)).toEqual(["owned"]);
  });

  test("tableRows spans the consecutive rows with the prefix after the separator", () => {
    const doc = lines("| Subagent | Default model |\n| --- | --- |\n| Reviewer A | x |\n| Reviewer B | y |\n\ntext");
    expect(spanned(tableRows("| Subagent | Default model |", "| Reviewer "), doc)).toEqual([
      "| Reviewer A | x |",
      "| Reviewer B | y |",
    ]);
    expect(spanned(tableRows("| Other |", "|"), doc)).toBeNull();
  });
});

describe("parseFrontmatter", () => {
  test("splits the YAML block from the body", () => {
    expect(parseFrontmatter("---\nname: x\nflag: false \n---\n\nbody\n")).toEqual({
      data: { name: "x", flag: false },
      body: "\nbody\n",
    });
  });

  test("reads a CRLF block", () => {
    expect(parseFrontmatter("---\r\nname: x\r\n---\r\nbody\r\n")).toEqual({ data: { name: "x" }, body: "body\r\n" });
  });

  test("returns null data and the whole text when there is no block", () => {
    expect(parseFrontmatter("# title\n---\nname: x\n---\n")).toEqual({
      data: null,
      body: "# title\n---\nname: x\n---\n",
    });
  });
});
