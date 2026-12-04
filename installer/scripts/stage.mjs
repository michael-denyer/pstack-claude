// prepack: copy the plugin and its licenses into installer/ so the tarball
// carries them. Also runs from a checkout; the copies are gitignored.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { withoutNodeModules } from "../lib/bundle.mjs";

const installer = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(installer, "..");
const pluginSource = join(repo, "plugins", "pstack");

rmSync(join(installer, "plugin"), { recursive: true, force: true });
mkdirSync(join(installer, "plugin"), { recursive: true });
cpSync(pluginSource, join(installer, "plugin"), {
  recursive: true,
  filter: withoutNodeModules(pluginSource),
});
const besidePackage = [
  "LICENSE",
  "LICENSE-cursor-team-kit",
  "LICENSE-thermos",
  "NOTICE.md",
  "NOTICE-skills.md",
];
for (const name of besidePackage) {
  cpSync(join(repo, name), join(installer, name));
}

// The notices link repository files by relative path. Only the files above
// travel beside them, so a plain link to any other file points at this
// release's tag on GitHub instead. A target that starts with `.` or `<` is
// left as written, for the tarball link test to judge. Code spans are not
// links: they keep repository paths, including ones outside plugin/, and the
// first line of each staged notice says so.
const pkg = JSON.parse(readFileSync(join(installer, "package.json"), "utf8"));
const tagTree = `${pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "")}/blob/v${pkg.version}`;
const pathNote = `Backticked paths are repository paths at [this release](${tagTree.replace("/blob/", "/tree/")}). This package holds \`plugins/pstack/\` as \`plugin/\`.\n\n`;
for (const name of besidePackage.filter((n) => n.endsWith(".md"))) {
  const file = join(installer, name);
  const text = readFileSync(file, "utf8").replace(/\]\(([^)\s]+)\)/g, (link, target) =>
    /^([a-z][a-z0-9+.-]*:|[#/.<])/i.test(target) || besidePackage.includes(target.split("#")[0])
      ? link
      : `](${tagTree}/${target})`,
  );
  writeFileSync(file, pathNote + text);
}
