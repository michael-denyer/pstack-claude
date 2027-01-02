// A raw invisible character reads as nothing in a diff, and a tool can write one
// by accident: an editor tool decodes the escape \ufeff into the character. A
// commit in #332 left one in a session-start.ps1 pattern, which then matched
// nothing, because Windows PowerShell 5.1 reads a script with no byte-order mark
// in the ANSI code page.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

// Control characters but tab, LF and CR, then no-break and zero-width spaces,
// line separators, the marks that reorder text, and tag characters.
const INVISIBLE = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\xa0\xad\u061c\u200b-\u200f\u2028-\u202f\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
// A zero-width joiner inside an emoji, as in the woman technologist, is part of it.
const EMOJI_JOINER = /(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})/gu;

function invisible(file, text) {
  return text.split("\n").flatMap((line, i) =>
    [...line.replace(EMOJI_JOINER, "").matchAll(INVISIBLE)].map(([char]) => {
      const hex = char.codePointAt(0).toString(16).padStart(4, "0");
      const escape = hex.length > 4 ? `{${hex}}` : hex;
      return `${file}:${i + 1} holds a raw U+${hex.toUpperCase()}; write an escape such as \\u${escape}`;
    }),
  );
}

test("no tracked text file holds a raw invisible character", () => {
  const files = execFileSync("git", ["-C", repoRoot, "ls-files", "-z", "--eol"], { encoding: "utf8" })
    .split("\0")
    .filter((entry) => entry && !entry.startsWith("i/-text"))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  expect(files.length).toBeGreaterThan(0);
  expect(files.flatMap((file) => invisible(file, readFileSync(join(repoRoot, file), "utf8")))).toEqual([]);
});

test.each([
  ["the session-start.ps1 pattern from #332", "$text -replace '^\ufeff', ''", ["f:1 holds a raw U+FEFF; write an escape such as \\ufeff"]],
  ["a mark that reorders the code after it", "ok\nif (admin\u202e) {", ["f:2 holds a raw U+202E; write an escape such as \\u202e"]],
  ["the same character as an escape", "/^\\ufeff/", []],
  ["an emoji joined from two", "\u{1f469}\u200d\u{1f4bb}", []],
  ["a joiner outside an emoji", "a\u200db", ["f:1 holds a raw U+200D; write an escape such as \\u200d"]],
])("%s", (_, text, found) => {
  expect(invisible("f", text)).toEqual(found);
});

test.each(["0085", "061c", "202f", "{e0041}"])("a raw character of escape %s is found", (escape) => {
  const hex = escape.replace(/[{}]/g, "");
  const text = `a${String.fromCodePoint(Number.parseInt(hex, 16))}b`;
  expect(invisible("f", text)).toEqual([`f:1 holds a raw U+${hex.toUpperCase()}; write an escape such as \\u${escape}`]);
});

test("an emoji joined after a skin tone passes", () => {
  expect(invisible("f", String.fromCodePoint(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb))).toEqual([]);
});
