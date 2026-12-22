// Where the plugin lives in the repo, the Markdown code spans the generator
// and the runtime table render identifiers with, the check that a parsed value
// is an object, and the shared entry-point guard.

import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN = "plugins/pstack";
export const SKILLS = `${PLUGIN}/skills`;

// Git paths and registry keys always use a slash. Convert only native separators.
export const repoRelative = (root, file) => relative(root, file).split(sep).join("/");

export const code = (s) => `\`${s}\``;
export const codeList = (models) => models.map(code).join(", ");

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// node resolves a symlink in import.meta.url and leaves it in argv[1], so
// compare real paths.
export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}
