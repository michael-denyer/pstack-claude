import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const installerRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const entryExists = (path) => {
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

// Copy into a scratch directory beside the destination, then swap, so a rerun
// converges and a crash leaves the previous copy whole. The scratch directory
// holds the fresh and old copies one level down, so its own root carries no
// manifest: a harness that loads every directory in the destination's parent
// (Vibe does) never reads a leftover from an interrupted run as a second
// pstack. `exclude` names top-level entries only, so a nested
// directory of the same name is still copied. `add` copies entries from the
// source into the fresh copy after it, which is how a runtime whose manifest
// must sit at the plugin root gets one.
export function stagePlugin(source, dest, { exclude = [], add = [] } = {}) {
  const keep = withoutNodeModules(source);
  const filter = (src) => keep(src) && !exclude.includes(relative(source, src).split(sep)[0]);
  mkdirSync(dirname(dest), { recursive: true });
  const scratch = mkdtempSync(join(dirname(dest), ".pstack-stage-"));
  const fresh = join(scratch, "new");
  const old = join(scratch, "old");
  try {
    cpSync(source, fresh, { recursive: true, filter });
    for (const { from, to } of add) {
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
}
