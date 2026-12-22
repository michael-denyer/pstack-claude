// Readers for the Markdown files the tools take facts from.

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

// Split a Markdown file into its YAML frontmatter and the text after it.
// `data` is null when the file does not open with a frontmatter block.
export function parseFrontmatter(text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!block) return { data: null, body: text };
  return { data: Bun.YAML.parse(block[1]) ?? {}, body: text.slice(block[0].length) };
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
export const between = (open, close) => (lines) => {
  const start = lines.indexOf(open);
  if (start === -1) return null;
  const end = lines.indexOf(close, start + 1);
  return end === -1 ? null : [start + 1, end];
};

// The one line that starts with `prefix`.
export const lineStartingWith = (prefix) => (lines) => {
  const at = lines.findIndex((l) => l.startsWith(prefix));
  return at === -1 ? null : [at, at + 1];
};
