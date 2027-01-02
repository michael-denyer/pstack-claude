#!/usr/bin/env bun
// Fail when a commit or a pull request description credits Claude or links one
// of its sessions. Both reach main: the description becomes the squash commit's
// message, and GitHub adds a Co-authored-by trailer for each commit author.
//
//   bun tools/attribution.mjs <range> [--body <file>]
//     Check the commits in <range>, such as origin/main..HEAD, and with --body
//     a file that holds the description.
//
// .claude/settings.json turns attribution off for a session that reads it. This
// catches the rest: a cloud session commits as Claude, and its GitHub proxy adds
// a footer to the description that the session never sent.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { isMain } from "./plugin.mjs";

const EMAIL = "noreply@anthropic.com";
// Anchored to the forms the tools write, so text about attribution passes.
// A session link fails anywhere.
const MARKS = [
  /^co-authored-by:.*<noreply@anthropic\.com>$/i,
  /^claude-session:/i,
  /^(?:🤖 ?)?_?generated (?:with|by) \[?claude code\]?(?:\([^)]*\))?_?$/iu,
  /https:\/\/claude\.ai\/code\/session_\w+/i,
];

const marked = (text) => text.split("\n").map((line) => line.trimEnd()).filter((line) => MARKS.some((mark) => mark.test(line)));

function commitsIn(range) {
  const log = execFileSync("git", ["log", "--format=%h%x00%an <%ae>%x00%cn <%ce>%x00%B%x01", range], { encoding: "utf8" });
  return log.split("\x01").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [sha, author, committer, message] = entry.split("\0");
    return { sha, subject: message.split("\n")[0], people: [author, committer], message };
  });
}

function main([range, flag, file, ...rest]) {
  if (!range || range.startsWith("-") || rest.length || (flag !== undefined && (flag !== "--body" || !file))) {
    throw new Error("usage: bun tools/attribution.mjs <range> [--body <file>]");
  }
  const commits = commitsIn(range);
  if (!commits.length) throw new Error(`${range} names no commits`);
  const faults = commits.flatMap(({ sha, subject, people, message }, i) => {
    const found = new Set([...people.filter((person) => person.endsWith(`<${EMAIL}>`)), ...marked(message)]);
    if (!found.size) return [];
    // git log lists the newest commit first, and --amend reaches only that one.
    const reach = i === 0 ? "" : `Run git rebase -i ${sha}^ and mark this commit edit. `;
    const fix = `  ${reach}Drop the line from the message and commit as yourself: git commit --amend --reset-author`;
    return [...[...found].map((text) => `commit ${sha} "${subject}": ${text}`), fix];
  });
  const body = file ? marked(readFileSync(file, "utf8")) : [];
  if (body.length) {
    faults.push(...body.map((text) => `pull request description: ${text}`), "  Delete the line from the description on GitHub.");
  }
  if (faults.length) throw new Error(`Claude attribution found:\n${faults.join("\n")}`);
  console.log(`ok: ${commits.length === 1 ? "1 commit carries" : `${commits.length} commits carry`} no Claude attribution`);
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  }
}
