#!/usr/bin/env bun
// Changelog fragments. A pull request describes its change in
// changes/<slug>.md and leaves VERSION and CHANGES.md headings alone, so two
// open pull requests never claim the same version or edit the same lines. A
// release folds the fragments on its branch into one CHANGES.md entry.
//
//   bun tools/release.mjs fold --title <title> [<version>]
//     Write the fragments into a "## <version> - <title>" entry at the top of
//     CHANGES.md, set VERSION, delete the fragments, and run the generator.
//     <version> defaults to VERSION with its patch number raised by one.
//   bun tools/release.mjs check <base> [--no-release]
//     Fail when the working tree, compared with the commit <base>, edits
//     VERSION or adds a CHANGES.md release heading without being a fold,
//     or holds a fragment fold would refuse. --no-release fails any VERSION
//     change. CI runs it on every pull request and push to main, against HEAD^1, the
//     base the merge commit was made from, with --no-release for an author
//     who cannot push here. Locally, pass the merge base: a branch behind a
//     release compared with the new tip reads as lowering VERSION.
//
// A fragment is Markdown: the paragraphs the release entry carries for the
// change, what changed and why. Optional frontmatter credits an outside
// contributor and names the pull request when its squash commit does not:
//
//   ---
//   author: <GitHub handle, or a list of them>
//   pr: <pull request number>
//   ---
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { markdownBlocks, versionHeadings } from "./generate.mjs";
import { parseFrontmatter } from "./markdown.mjs";
import { isMain } from "./plugin.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FRAGMENTS = "changes";
const KEYS = new Set(["author", "pr"]);

// Parse one fragment, failing on anything fold could not place in CHANGES.md.
export function parseFragment(name, text) {
  if (!/^[a-z0-9][a-z0-9-]*\.md$/.test(name)) {
    throw new Error(`${FRAGMENTS}/${name}: name a fragment <slug>.md, in lowercase letters, digits, and hyphens`);
  }
  let parsed;
  try {
    parsed = parseFrontmatter(text);
  } catch (err) {
    throw new Error(`${FRAGMENTS}/${name}: frontmatter is not YAML: ${err.message}`);
  }
  const data = parsed.data ?? {};
  const unknown = Object.keys(data).filter((key) => !KEYS.has(key));
  if (unknown.length) throw new Error(`${FRAGMENTS}/${name}: unknown frontmatter ${unknown.join(", ")}; a fragment takes author and pr`);
  // An empty `author:` is YAML null, which would otherwise credit "@null".
  const authors = (data.author === undefined ? [] : [data.author].flat()).map((author) => (author === null ? "" : String(author).replace(/^@/, "")));
  const bad = authors.filter((author) => !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(author));
  if (bad.length) throw new Error(`${FRAGMENTS}/${name}: author ${bad.map((author) => author || "(empty)").join(", ")} is not a GitHub handle`);
  if (data.pr !== undefined && !(Number.isInteger(data.pr) && data.pr > 0)) {
    throw new Error(`${FRAGMENTS}/${name}: pr must be a pull request number, got ${JSON.stringify(data.pr)}`);
  }
  if (data.pr !== undefined && !authors.length) {
    throw new Error(`${FRAGMENTS}/${name}: pr names the pull request a credit links; with no author, write any link in the text`);
  }
  const body = parsed.body.replace(/\r\n/g, "\n").trim();
  if (!body) throw new Error(`${FRAGMENTS}/${name}: the fragment has no text`);
  // A heading would split the release entry, and a version heading would
  // start a release of its own. A "# comment" in a code block is not one.
  // A line of = or - under a paragraph line is a setext heading; under a list
  // item or a code block it is not.
  const blocks = [...markdownBlocks(body.split("\n"))];
  const paragraph = (block) => block !== undefined && block.close === undefined && block.line.trim() !== "" && !/^ {0,3}([-+*]|\d{1,9}[.)])(\s|$)/.test(block.line);
  const heading = (block, i) => block.close === undefined && (/^ {0,3}#{1,6}(\s|$)/.test(block.line) || (/^ {0,3}(=+|-+)\s*$/.test(block.line) && paragraph(blocks[i - 1])));
  if (blocks.some(heading)) {
    throw new Error(`${FRAGMENTS}/${name}: a fragment holds paragraphs, not headings; fold writes the release heading`);
  }
  // The fold appends a credit to the last line and older entries after the
  // fragment; both have to stay outside any code block.
  const after = "## 0.0.0 - the next entry";
  if (!versionHeadings(`${body}${authors.length ? " Thanks to @x." : ""}\n\n${after}`).includes(after)) {
    throw new Error(`${FRAGMENTS}/${name}: a code block is left open; close it, and end a credited fragment with a sentence, not a code block`);
  }
  // The credit on a reference definition's line would make it plain text.
  if (authors.length && /^ {0,3}\[[^\]]+\]:/.test(body.split("\n").at(-1))) {
    throw new Error(`${FRAGMENTS}/${name}: end a credited fragment with a sentence, not a link reference definition`);
  }
  return { name, body, authors, pr: data.pr };
}

export function nextVersion(current, requested) {
  const parse = (version) => {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`a version is MAJOR.MINOR.PATCH, got "${version}"`);
    return version.split(".").map(Number);
  };
  const now = parse(current);
  if (requested === undefined) return `${now[0]}.${now[1]}.${now[2] + 1}`;
  if (compareVersions(parse(requested), now) <= 0) throw new Error(`${requested} is not above VERSION ${current}`);
  return requested;
}

const compareVersions = (a, b) => a.map((part, i) => part - b[i]).find((d) => d !== 0) ?? 0;

// A line's ../ link targets outside inline code, made to resolve from the
// repository root.
const fromRoot = (line) =>
  line
    .replace(/^( {0,3}\[[^\]]+\]:[ \t]*)\.\.\//, "$1")
    .split(/(`+[^`]*`+)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\]\(\.\.\//g, "](")))
    .join("");

// The CHANGES.md text with a new release entry above the newest one. Each
// fragment is one or more paragraphs; a credited fragment ends with the credit
// line the changelog has always used.
export function foldChangelog(changelog, { version, title, fragments, repoUrl }) {
  if (!title?.trim()) throw new Error("a release needs a title");
  if (!fragments.length) throw new Error(`no fragments in ${FRAGMENTS}/ to fold`);
  const paragraphs = fragments.map(({ name, body: written, authors, pr }) => {
    // A fragment links from changes/, as the link check reads it there; the
    // entry links from the repository root. Code keeps a link as written.
    const lines = written.split("\n");
    for (const { start, close } of markdownBlocks(lines)) if (close === undefined) lines[start] = fromRoot(lines[start]);
    const body = lines.join("\n");
    if (!authors.length) return body;
    if (!pr) throw new Error(`${FRAGMENTS}/${name}: credits ${authors.join(", ")} but no pull request is known; set pr: in its frontmatter`);
    const names = new Intl.ListFormat("en", { type: "conjunction" }).format(authors.map((author) => `@${author}`));
    return `${body} Thanks to ${names} ([#${pr}](${repoUrl}/pull/${pr})).`;
  });
  const entry = `## ${version} - ${title.trim()}\n\n${paragraphs.join("\n\n")}\n\n`;
  const lines = changelog.split("\n");
  const newest = versionHeadings(changelog)[0];
  const at = newest === undefined ? -1 : lines.indexOf(newest);
  if (at === -1) return `${changelog.replace(/\n*$/, "\n\n")}${entry.replace(/\n+$/, "\n")}`;
  return [...lines.slice(0, at), ...entry.split("\n").slice(0, -1), ...lines.slice(at)].join("\n");
}

// What makes a pull request a release: it raises VERSION, adds exactly one
// release heading, for that version, and folds at least one fragment the base
// had while adding none of its own. A fragment that reached the base after the
// release branched, as when it merged while the release was open, stays for
// the next fold. Any other pull request leaves VERSION alone
// and adds no release heading. Retitling or rewording an old entry is not a
// new heading, because headings are compared by version.
// With releaseAllowed false, as CI runs it for an author who cannot push to
// the repository, any VERSION change fails.
export function checkPullRequest(base, head, { releaseAllowed = true } = {}) {
  const versionOf = (line) => line.match(/\d+\.\d+\.\d+/)?.[0];
  const known = new Set(versionHeadings(base.changelog).map(versionOf));
  const headings = versionHeadings(head.changelog);
  const added = headings.filter((line) => !known.has(versionOf(line)));
  const problems = [];
  if (head.version === base.version) {
    for (const line of added) {
      problems.push(`CHANGES.md gains the release heading "${line}" outside a release. Add ${FRAGMENTS}/<slug>.md instead; the release fold writes the heading.`);
    }
    return problems;
  }
  if (!releaseAllowed) {
    problems.push(
      `VERSION changes from ${base.version} to ${head.version}, and only a maintainer's release fold does that. ` +
        `Leave VERSION and the CHANGES.md headings alone and add ${FRAGMENTS}/<slug>.md.`,
    );
    return problems;
  }
  const why = [];
  let raised = false;
  try {
    raised = nextVersion(base.version, head.version) === head.version;
  } catch (err) {
    why.push(err.message);
  }
  if (raised && (added.length !== 1 || versionOf(added[0]) !== head.version || headings[0] !== added[0])) {
    why.push(`a release adds one heading, "## ${head.version} - <title>", at the top of CHANGES.md; this adds ${added.length ? added.map((line) => `"${line}"`).join(", ") : "none"}`);
  }
  const folded = base.fragments.filter((name) => !head.fragments.includes(name));
  if (!folded.length) why.push(`it folds none of the base's ${base.fragments.length} fragments`);
  const own = head.fragments.filter((name) => !base.fragments.includes(name));
  if (own.length) why.push(`it adds ${own.map((name) => `${FRAGMENTS}/${name}`).join(", ")}, which ${own.length === 1 ? "is" : "are"} not folded`);
  if (why.length) {
    problems.push(
      `VERSION changes from ${base.version} to ${head.version}, but this is not a release fold: ${why.join("; ")}. ` +
        `Leave VERSION and the CHANGES.md headings alone and add ${FRAGMENTS}/<slug>.md, or run bun tools/release.mjs fold.`,
    );
  }
  return problems;
}

const fragmentNames = (root) =>
  existsSync(join(root, FRAGMENTS)) ? readdirSync(join(root, FRAGMENTS)).filter((name) => !name.startsWith(".")).sort() : [];

export function readFragments(root) {
  return fragmentNames(root).map((name) => parseFragment(name, readFileSync(join(root, FRAGMENTS, name), "utf8")));
}

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// The pull request whose squash commit added the fragment: GitHub ends its
// subject with "(#N)". The newest commit that added the path is the one.
function addedBy(root, name) {
  const [subject] = git(root, "log", "--diff-filter=A", "--format=%s", "--", `${FRAGMENTS}/${name}`).split("\n");
  return Number(subject?.match(/\(#(\d+)\)\s*$/)?.[1]) || undefined;
}

function repoUrl(root) {
  const { repository } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const url = typeof repository === "string" ? repository : repository?.url;
  if (!url) throw new Error("package.json names no repository to link pull requests to");
  return url.replace(/^git\+/, "").replace(/\.git$/, "");
}

export function fold(root, { title, version, generate = true }) {
  const current = readFileSync(join(root, "VERSION"), "utf8").trim();
  const next = nextVersion(current, version);
  const fragments = readFragments(root).map((fragment) => ({ ...fragment, pr: fragment.pr ?? (fragment.authors.length ? addedBy(root, fragment.name) : undefined) }));
  const changelog = foldChangelog(readFileSync(join(root, "CHANGES.md"), "utf8"), { version: next, title, fragments, repoUrl: repoUrl(root) });
  writeFileSync(join(root, "CHANGES.md"), changelog);
  writeFileSync(join(root, "VERSION"), `${next}\n`);
  for (const { name } of fragments) rmSync(join(root, FRAGMENTS, name));
  console.log(`${next}: folded ${fragments.map(({ name }) => `${FRAGMENTS}/${name}`).join(", ")}`);
  if (!generate) return next;
  const run = spawnSync(process.execPath, [join(root, "tools", "generate.mjs")], { cwd: root, stdio: "inherit" });
  if (run.status !== 0) throw new Error("bun tools/generate.mjs failed after the fold; fix what it names and run it again");
  return next;
}

export function check(root, base, options) {
  const show = (path) => git(root, "show", `${base}:${path}`);
  const listed = git(root, "ls-tree", "--name-only", `${base}`, `${FRAGMENTS}/`).split("\n").filter(Boolean);
  const names = fragmentNames(root);
  const problems = checkPullRequest(
    { version: show("VERSION").trim(), changelog: show("CHANGES.md"), fragments: listed.map((path) => path.slice(FRAGMENTS.length + 1)) },
    { version: readFileSync(join(root, "VERSION"), "utf8").trim(), changelog: readFileSync(join(root, "CHANGES.md"), "utf8"), fragments: names },
    options,
  );
  for (const name of names) {
    try {
      parseFragment(name, readFileSync(join(root, FRAGMENTS, name), "utf8"));
    } catch (err) {
      problems.push(err.message);
    }
  }
  return problems;
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command === "fold") {
    const at = rest.indexOf("--title");
    const title = at === -1 ? undefined : rest[at + 1];
    const positional = rest.filter((_, i) => at === -1 || (i !== at && i !== at + 1));
    if (!title || positional.length > 1) throw new Error("usage: bun tools/release.mjs fold --title <title> [<version>]");
    fold(repo, { title, version: positional[0] });
    return;
  }
  const refs = rest.filter((arg) => arg !== "--no-release");
  if (command === "check" && refs.length === 1 && !refs[0].startsWith("--")) {
    const problems = check(repo, refs[0], { releaseAllowed: !rest.includes("--no-release") });
    for (const problem of problems) console.error(`FAIL: ${problem}`);
    if (problems.length) process.exit(1);
    console.log(`ok: VERSION and the CHANGES.md release headings match ${refs[0]}, or change as a release fold`);
    return;
  }
  throw new Error("usage: bun tools/release.mjs fold --title <title> [<version>] | check <base> [--no-release]");
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  }
}
