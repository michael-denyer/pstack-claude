import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const installerRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export const entryExists = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

// The tarball carries installer/plugin; a repo checkout or the tag tarball
// carries plugins/pstack beside installer/.
export function bundledPluginSource() {
  for (const dir of [join(installerRoot, "plugin"), join(installerRoot, "..", "plugins", "pstack")]) {
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
  }
  throw new Error("bundled pstack plugin not found next to this installer");
}

export const stableDir = ({ home, env }) =>
  join(env.XDG_DATA_HOME || join(home, ".local", "share"), "open-pstack", "pstack");

// Filter for cpSync from `root`: judge the path below root, because root itself
// sits under node_modules when the installer runs from an npm install.
export const withoutNodeModules = (root) => (src) =>
  !relative(root, src).split(sep).includes("node_modules");

// A scratch directory is named .pstack-stage-<pid>-<destination name>-XXXXXX,
// so a later run can tell whose it is. 0.9.173 named it .pstack-stage-XXXXXX.
const SCRATCH_NAME = /^\.pstack-stage-(?:(\d+)-(.+)-)?[A-Za-z0-9]{6}$/;

const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

export const isCanonicalRelPath = (entry) =>
  typeof entry === "string" &&
  entry !== "" &&
  !entry.startsWith("/") &&
  !entry.endsWith("/") &&
  !entry.includes("\\") &&
  entry.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");

export function assertCanonicalExclude(exclude = []) {
  for (const entry of exclude) {
    if (!isCanonicalRelPath(entry)) {
      throw new Error(`exclude entry "${entry}" must be a canonical POSIX relative path`);
    }
  }
}

// Copy into a scratch directory beside the destination, then swap, so a rerun
// converges and a crash leaves the previous copy whole. The scratch directory
// holds the fresh and old copies one level down, so its own root carries no
// manifest: a harness that loads every directory in the destination's parent
// (Vibe does) never reads a leftover from an interrupted run as a second
// pstack. `exclude` names POSIX relative paths from the plugin root (either a
// top-level entry like "agents" or a nested path like "hooks/hooks.json"), so a
// deeper directory of the same name is still copied. `add` copies entries from
// the source into the fresh copy after it, which is how a runtime whose
// manifest must sit at the plugin root gets one. Returns the warnings from
// removing the scratch directories earlier runs left.
export function stagePlugin(source, dest, { exclude = [], add = [] } = {}) {
  assertCanonicalExclude(exclude);
  const keep = withoutNodeModules(source);
  const filter = (src) => {
    if (!keep(src)) return false;
    const rel = relative(source, src).split(sep).join("/");
    return rel === "" || !exclude.some((ex) => rel === ex || rel.startsWith(`${ex}/`));
  };
  mkdirSync(dirname(dest), { recursive: true });
  const scratch = mkdtempSync(join(dirname(dest), `.pstack-stage-${process.pid}-${basename(dest)}-`));
  const fresh = join(scratch, "new");
  const old = join(scratch, "old");
  try {
    cpSync(source, fresh, { recursive: true, filter });
    for (const { from, to } of add) {
      if (!isCanonicalRelPath(to)) {
        throw new Error(`add target "${to}" must be a canonical POSIX relative path`);
      }
      const excluded = exclude.find((ex) => to === ex || to.startsWith(`${ex}/`) || ex.startsWith(`${to}/`));
      if (excluded) {
        throw new Error(`add target "${to}" conflicts with excluded path "${excluded}"`);
      }
      const entry = join(source, from);
      mkdirSync(dirname(join(fresh, to)), { recursive: true });
      cpSync(entry, join(fresh, to), { recursive: true, filter: withoutNodeModules(entry) });
    }
    if (entryExists(dest)) renameSync(dest, old);
    renameSync(fresh, dest);
  } catch (error) {
    if (!entryExists(dest) && entryExists(old)) renameSync(old, dest);
    throw error;
  } finally {
    // When neither rename put a copy back at dest, the old copy is the only one left.
    if (entryExists(dest) || !entryExists(old)) rmSync(scratch, { recursive: true, force: true });
  }
  return removeEarlierScratch(dest);
}

// A killed run leaves its scratch directory beside dest, and a run whose
// renames both failed leaves one holding the old copy. Once dest holds a fresh
// copy, neither is needed. A directory whose run is still going stays, since
// that run is still copying into it, and so does one that belongs to another
// destination in the same folder. 0.9.173's names carry neither fact, so any
// run removes them. A directory that cannot be listed or removed gives a
// warning, not an error, so it never fails an install that worked.
function removeEarlierScratch(dest) {
  const parent = dirname(dest);
  let names;
  try {
    names = readdirSync(parent);
  } catch (error) {
    return [`could not list ${parent}: ${error.code ?? error.message}`];
  }
  const warnings = [];
  for (const name of names) {
    const match = SCRATCH_NAME.exec(name);
    if (!match) continue;
    const [, pid, owner] = match;
    if (pid && (owner !== basename(dest) || running(Number(pid)))) continue;
    const path = join(parent, name);
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (error) {
      warnings.push(`could not remove ${path}: ${error.code ?? error.message}`);
    }
  }
  return warnings;
}
