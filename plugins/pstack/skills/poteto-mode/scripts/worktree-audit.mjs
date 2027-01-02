#!/usr/bin/env node
// Read-only worktree prune audit. Classifies every git worktree by size, merge
// state, uncommitted work, edits that `git status` is told to overlook, ignored
// files outside build and cache directories,
// commits only its HEAD reflog reaches, remote/PR state, and the most recent chat that
// operated in it, then prints a table sorted by size with a suggested bucket.
// Never deletes anything; deletion stays a human-gated step in the playbook.
//
//   node worktree-audit.mjs [repo-path] [transcripts-path ...]
//
// Without a transcripts path it scans every runtime's transcripts directory
// that exists: Claude Code's projects under $CLAUDE_CONFIG_DIR, Codex's sessions
// and archived_sessions under $CODEX_HOME, and Pi's sessions and pstack subagent
// sessions under $PI_CODING_AGENT_DIR (defaults: ~/.claude, ~/.codex, ~/.pi/agent),
// plus Copilot, Antigravity's brain directories under ~/.gemini, and session
// metadata from the local OpenCode 2 service.
//
// Compressed rollouts use native Zstd when it reads complete streams. Other
// runtimes fall back to zstd on PATH. A decode failure makes the whole chat
// scan unknown, so no worktree can be declared safe from that scan.
//
// Every probe yields a Fact, { known: true, value } or { known: false }. A hold
// bucket needs only its own fact; `safe` needs every fact known.
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import process from "node:process";
import zlib from "node:zlib";

import { candidates, invokedDirectly, rethrowUnlessRemoved } from "./shared/script-lib.mjs";

const known = (value) => ({ known: true, value });
const UNKNOWN = Object.freeze({ known: false });
const probe = (read) => {
  try {
    return known(read());
  } catch {
    return UNKNOWN;
  }
};
const bind = (fact, next) => (fact.known ? next(fact.value) : UNKNOWN);

const DAY = 86400;
const RECENT_DAYS = 4;
const HEADER = ["SIZE", "AGE", "MERGED", "DIRTY", "REMOTE", "PR", "LAST_CHAT", "BUCKET", "LOCKED", "WORKTREE"];
// Merged and closed PRs drop out of gh's default open-only listing.
const GH_PR_LIST = ["pr", "list", "--author", "@me", "--state", "all", "--limit", "1000",
  "--json", "number,state,headRefName,headRefOid"];
// An ignored path under one of these names is a rebuildable build or cache
// artifact. Any other ignored path, such as `.env`, may exist nowhere else.
export const DISPOSABLE = new Set([
  ".build", ".cache", ".dart_tool", ".DS_Store", ".gradle", ".lake", ".lycheecache", ".mypy_cache", ".next", ".nuxt",
  ".parcel-cache", ".pytest_cache", ".ruff_cache", ".svelte-kit", ".tox", ".turbo", ".venv", "__pycache__", "build",
  "coverage", "DerivedData", "dist", "node_modules", "target", "venv",
]);

export function classify(facts) {
  const { locked, dirty, orphans, pr, recent, ancestry, head } = facts;
  if (locked.known && locked.value !== null) return "hold-locked";
  if (dirty.known && (dirty.value.wip > 0 || dirty.value.hidden > 0 || dirty.value.autostash > 0)) return "hold-wip";
  if (dirty.known && dirty.value.untracked > 0) return "hold-untracked";
  if (orphans.known && orphans.value > 0) return "hold-reflog";
  if (dirty.known && dirty.value.ignored > 0) return "hold-ignored";
  if (pr.known && pr.value?.state === "OPEN") return "hold-open-pr";
  if (recent.known && recent.value) return "verify-recent-chat";
  if (Object.values(facts).some((fact) => !fact.known)) return "review";
  if (ancestry.value) return "safe";
  if (pr.value?.state === "MERGED" && pr.value.headRefOid === head.value) return "safe";
  return "review";
}

// The default 1 MiB buffer fails a status that lists several thousand untracked files.
function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: Infinity })
    .replace(/\n+$/, "");
}

const runGh = (args, cwd) =>
  execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// `--porcelain -z` output: NUL-separated fields, one record per worktree, the
// primary worktree first.
export function parseWorktrees(output) {
  const worktrees = [];
  for (const field of output.split("\0")) {
    if (field.startsWith("worktree ")) worktrees.push({ path: field.slice("worktree ".length), prunable: false, locked: null });
    else if (field.startsWith("prunable")) worktrees.at(-1).prunable = true;
    else if (field.startsWith("locked")) worktrees.at(-1).locked = field.slice("locked ".length);
  }
  return worktrees;
}

export function defaultTranscriptRoots({
  claudeConfigDir = process.env.CLAUDE_CONFIG_DIR,
  codexHome = process.env.CODEX_HOME,
  piAgentDir = process.env.PI_CODING_AGENT_DIR,
  copilotHome = process.env.COPILOT_HOME,
  geminiDir,
  home = homedir(),
  stat = statSync,
  fallback = true,
} = {}) {
  const claude = join(claudeConfigDir || join(home, ".claude"), "projects");
  const codex = codexHome || join(home, ".codex");
  const piAgent = piAgentDir || join(home, ".pi", "agent");
  const copilot = join(copilotHome || join(home, ".copilot"), "session-state");
  const gemini = geminiDir || join(home, ".gemini");
  const found = [
    claude,
    join(codex, "sessions"),
    join(codex, "archived_sessions"),
    join(piAgent, "sessions"),
    join(piAgent, "pstack"),
    copilot,
    join(gemini, "antigravity", "brain"),
    join(gemini, "antigravity-cli", "brain"),
    join(gemini, "antigravity-ide", "brain"),
  ].filter((root) => {
    try {
      return stat(root, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      return !["ENOENT", "ENOTDIR"].includes(error.code);
    }
  });
  return found.length || !fallback ? found : [claude];
}

function runOpenCode(args, cwd) {
  return execFileSync("opencode", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
  });
}

const runOpenCodeApi = (path, cwd) => JSON.parse(runOpenCode(["api", "GET", path], cwd));

// The list includes children and archived sessions unless filtered out. Use
// the current Location, which changes on move, and never inspect message text.
function openCodeChats(repo, spellings, api) {
  const latest = new Map();
  const byDirectory = new Map([...spellings].flatMap(([path, forms]) =>
    forms.map((form) => [normalize(form), path])));
  let location;
  try {
    // `opencode api` starts the background service if it is stopped.
    if (api === runOpenCodeApi && !/^https?:\/\//.test(runOpenCode(["service", "status"], repo).trim())) {
      return { latest, complete: false };
    }
    location = api(`/api/location?${new URLSearchParams({ "location[directory]": repo })}`, repo);
  } catch (error) {
    if (error.code === "ENOENT" && api === runOpenCodeApi && !process.env.OPENCODE_SESSION_ID) return null;
    return { latest, complete: false };
  }
  const project = location?.project?.id;
  if (typeof project !== "string" || !project || typeof location.directory !== "string" ||
      normalize(location.directory) !== normalize(repo)) return { latest, complete: false };

  let complete = true;
  const seen = new Set();
  let query = new URLSearchParams({ project, limit: "100" });
  while (true) {
    const page = probe(() => api(`/api/session?${query}`, repo));
    if (!page.known || !Array.isArray(page.value?.data)) return { latest, complete: false };
    for (const session of page.value.data) {
      if (typeof session?.projectID === "string" && session.projectID !== project) continue;
      const directory = session?.location?.directory;
      const updated = session?.time?.updated;
      if (session?.projectID !== project || typeof directory !== "string" || !isAbsolute(directory) ||
          !Number.isFinite(updated) || updated <= 0 || updated > 8.64e15) {
        complete = false;
        continue;
      }
      // A session in a subdirectory holds every worktree it sits under, as a
      // transcript that mentions a path below a worktree does.
      for (let dir = resolve(directory); ; dir = dirname(dir)) {
        const path = byDirectory.get(dir);
        if (path) latest.set(path, Math.max(latest.get(path) ?? 0, updated / 1000));
        if (dirname(dir) === dir) break;
      }
    }
    const cursor = page.value.cursor?.next;
    if (cursor === null) return { latest, complete };
    if (typeof cursor !== "string" || !cursor || seen.has(cursor)) return { latest, complete: false };
    seen.add(cursor);
    query = new URLSearchParams({ cursor });
  }
}

// APFS inode numbers pass 2^53, where two of them read as one number.
const fileId = (path, stat) => {
  const { dev, ino } = stat(path, { bigint: true });
  return `${dev}:${ino}`;
};

// A link is known by the identity stat reports for what it lands on, and by
// the name realpathSync gives it when it gives one. The name alone misses
// links: node resolves `..` in a target before the links in it and keeps a
// firmlink route as written, and bun opens the target to name it, which macOS
// refuses for its autofs /home or can hang there. A dangling or looping link (ENOENT, ELOOP)
// spells nothing. When stat fails any other way the route is closed to this
// process and the link could land anywhere, so the error propagates and the
// caller leaves the worktree's chat fact unknown.
export function symlinkTargets(dir, stat = statSync) {
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isSymbolicLink()).flatMap((entry) => {
    const link = join(dir, entry.name);
    try {
      return [[link, { id: fileId(link, stat), name: process.platform === "darwin" && process.versions.bun ? undefined : probe(() => realpathSync(link)).value }]];
    } catch (error) {
      if (["ENOENT", "ELOOP"].includes(error.code)) return [];
      throw error;
    }
  });
}

// Git reports a worktree by its resolved path, while a session may name it
// through a symlink in an ancestor directory, as macOS spells /private/tmp/x
// as /tmp/x, or through several, as /tmp/link/x when /private/tmp/link points
// at /private/tmp/real. A worktree whose directory is gone keeps git's spelling.
export function pathSpellings(path, linksIn = symlinkTargets, stat = statSync) {
  let resolved;
  try {
    resolved = realpathSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return [path];
    throw error;
  }
  const ancestors = [];
  for (let dir = dirname(resolved); ; dir = dirname(dir)) {
    ancestors.unshift(dir);
    if (dir === dirname(dir)) break;
  }
  const onPath = [...ancestors, resolved];
  // A link lands on every directory that it names or that shares its identity:
  // a filesystem may report one identity for several, and a spare spelling
  // costs a hold where a missed one can cost the worktree.
  const links = ancestors.flatMap((dir) => linksIn(dir).flatMap(([link, { id, name }]) =>
    onPath.filter((target) => target === name || fileId(target, stat) === id).map((target) => [dir, link, target])));
  // Spell each directory from the root down, so a link's own directory is
  // already spelled when the link is applied. A link back up to an ancestor of
  // its directory is applied through that directory's resolved spelling only,
  // which keeps the set finite.
  const spelled = new Map();
  for (const dir of onPath) {
    const parent = dirname(dir);
    const forms = new Set(parent === dir ? [dir] : spelled.get(parent).map((form) => join(form, basename(dir))));
    for (const [home, link, target] of links) {
      if (target === dir) for (const form of spelled.get(home) ?? [home]) forms.add(join(form, basename(link)));
    }
    spelled.set(dir, [...forms]);
  }
  return [...new Set([path, ...spelled.get(resolved)])];
}

// A transcript names a worktree up to a boundary byte or the end of the JSON
// string, never a bare prefix, so `/x/candidate` does not inherit a chat that
// ran in `/x/candidate-long`. Only JSONL is scanned, so the path appears
// JSON-escaped and a `\` after it opens the escape of a quote, backslash, or
// control byte. `.` counts only before another boundary (a sentence-final
// path), because `/x/candidate.bak` is a plausible sibling. `*`, `$`, and `{`
// stay out: they extend a path by glob or expansion. `?` globs too, but it
// also ends a question or a URL's path, and a false match costs only a hold.
const BOUNDARY = new Set(Buffer.from("/\\\"' `:;),|&<>]}?!"));
const DOT = ".".charCodeAt(0);
const bounded = (text, at) => at === text.length || BOUNDARY.has(text[at]);
function mentions(text, needle) {
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    if (bounded(text, end) || (text[end] === DOT && bounded(text, end + 1))) return true;
  }
  return false;
}

// Git on Windows may spell a path with forward slashes while the session uses backslashes.
// Antigravity stores tool_calls[].args values as JSON-encoded strings inside JSON,
// double-escaping backslashes (`\` becomes `\\\\`).
function transcriptNeedles(spellings) {
  const forms = spellings.flatMap((spelling) => (/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(spelling)
    ? [spelling.replaceAll("\\", "/"), spelling.replaceAll("/", "\\")]
    : [spelling]));
  const encoded = new Set();
  for (const form of new Set(forms)) {
    const single = JSON.stringify(form).slice(1, -1);
    encoded.add(single);
    if (single.includes("\\")) encoded.add(JSON.stringify(single).slice(1, -1));
  }
  return [...encoded].map((form) => Buffer.from(form));
}

// Bun 1.4.4 returns the partial output of a truncated frame without an error,
// and nodejs/node#64592 reports the same for Node. The check also turns down a
// decoder that stops after the first frame. It runs once, not once per transcript.
function nativeZstdDecoder() {
  const decode = zlib.zstdDecompressSync;
  if (typeof decode !== "function") return undefined;
  // A complete Zstd frame containing "a", independent of compressor availability.
  const frame = Buffer.from("28b52ffd200109000061", "hex");
  const joined = Buffer.concat([frame, frame]);
  try {
    if (decode(joined).toString() !== "aa") return undefined;
  } catch {
    return undefined;
  }
  for (const partial of [frame.subarray(0, -1), joined.subarray(0, -1)]) {
    try {
      decode(partial);
      return undefined;
    } catch { /* A complete-stream decoder must reject an unfinished frame. */ }
  }
  return decode;
}

const decodeZstd = nativeZstdDecoder() ?? ((input) => execFileSync("zstd", ["-d", "-c"], {
  input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: Infinity, timeout: 30_000,
}));

function isAgyLogFile(file) {
  return basename(dirname(file)) === "logs" && basename(dirname(dirname(file))) === ".system_generated";
}

// `spellings` maps each worktree path to every spelling a session could use.
export function lastChats(roots, spellings) {
  const needles = [...spellings].map(([path, forms]) => [path, transcriptNeedles(forms)]);
  const latest = new Map();
  const isAgyCompact = (file) => basename(file) === "transcript.jsonl" && isAgyLogFile(file);
  // Read Antigravity's transcript_full.jsonl before its sibling transcript.jsonl
  // so the compact file can be skipped on the fast path once the full file is read.
  const entries = roots
    .flatMap((root) => candidates(root, Infinity, { includeCompressed: true }))
    .sort((a, b) => Number(isAgyCompact(a.path)) - Number(isAgyCompact(b.path)));
  const fullReadMtimes = new Map();
  for (const { path: file } of entries) {
    const name = basename(file);
    const dir = dirname(file);
    const agy = isAgyLogFile(file);
    // Antigravity truncates fields past ~2KB in transcript.jsonl; skip it only
    // when its sibling transcript_full.jsonl was actually read and is at least as new.
    if (agy && name === "transcript.jsonl" && fullReadMtimes.has(dir)) {
      let compactMtimeMs;
      try {
        compactMtimeMs = statSync(file).mtimeMs;
      } catch (error) {
        rethrowUnlessRemoved(error);
        continue;
      }
      if (fullReadMtimes.get(dir) >= compactMtimeMs) continue;
    }
    let text, mtimeMs;
    try {
      text = readFileSync(file);
      // A session can resume after enumeration. Its new content must use its
      // current timestamp, not the old one used to order the candidates.
      mtimeMs = statSync(file).mtimeMs;
    } catch (error) {
      rethrowUnlessRemoved(error);
      continue;
    }
    if (agy && name === "transcript_full.jsonl") fullReadMtimes.set(dir, mtimeMs);
    const mtime = Math.floor(mtimeMs / 1000);
    if (file.endsWith(".jsonl.zst")) {
      try {
        text = decodeZstd(text);
      } catch (error) {
        // A missing fallback executable is not a transcript removed during enumeration.
        const hint = error.code === "ENOENT" ? " Use a runtime with complete native Zstd support or install zstd." : "";
        throw new Error(`cannot decode ${file}: ${String(error.stderr ?? "").trim() || error.message}${hint}`);
      }
    }
    for (const [path, forms] of needles) {
      if (mtime > (latest.get(path) ?? 0) && forms.some((needle) => mentions(text, needle))) latest.set(path, mtime);
    }
  }
  return latest;
}

// Take one advertisement for all rows, including deletions that a cached ref misses.
function advertisedBranches(repo) {
  const refs = git(repo, "ls-remote", "--symref", "origin", "HEAD", "refs/heads/*");
  const trunk = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(refs)?.[1] ?? "main";
  const tips = new Map();
  for (const match of refs.matchAll(/^([0-9a-f]+)\trefs\/heads\/(.+)$/gm)) tips.set(match[2], match[1]);
  return { trunk, tips };
}

function isAncestor(repo, head, trunk) {
  try {
    git(repo, "merge-base", "--is-ancestor", head, `refs/remotes/origin/${trunk}`);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

// `--ignored=matching` prints an ignored directory once, as `!! node_modules/`,
// and an ignored file inside a tracked directory by its own path.
function dirtyState(path) {
  const lines = git(path, "status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none")
    .split("\n").filter(Boolean);
  const untracked = lines.filter((line) => line.startsWith("??")).length;
  const ignoredLines = lines.filter((line) => line.startsWith("!!"));
  const keepIgnored = (name) => !name.split("/").some((part) => DISPOSABLE.has(part));
  let ignored = ignoredLines.filter((line) => keepIgnored(line.slice(3).replace(/^"|"$/g, ""))).length;
  // Superproject status omits ignored files in initialized submodules, even with --ignore-submodules=none.
  if (statSync(join(path, ".gitmodules"), { throwIfNoEntry: false })) {
    const nested = git(path, "submodule", "foreach", "--quiet", "--recursive",
      "git ls-files --others --ignored --exclude-standard --directory --no-empty-directory -z");
    ignored += nested.split("\0").filter((name) => name && keepIgnored(name)).length;
  }
  let hidden = hiddenEdits(path);
  let autostash = autostashes(path);
  if (statSync(join(path, ".gitmodules"), { throwIfNoEntry: false })) {
    const nested = git(path, "submodule", "foreach", "--quiet", "--recursive", "git rev-parse --show-toplevel");
    for (const submodule of nested.split("\n").filter(Boolean)) {
      hidden += hiddenEdits(submodule);
      autostash += autostashes(submodule);
    }
  }
  return { wip: lines.length - untracked - ignoredLines.length, untracked, ignored, hidden, autostash };
}

const gitInput = (cwd, input, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: Infinity });

// One `git ls-files -v -s -z` record: tag, mode, blob, stage, then the path.
const INDEX_ENTRY = /^(\S) (\d+) ([0-9a-f]+) \d\t([\s\S]+)$/;

// `git status` reports nothing for an index entry flagged skip-worktree or
// assume-unchanged, in a sparse checkout or out of one, and `git worktree
// remove` then deletes the tree without asking for --force. Counts the flagged
// entries whose file on disk differs from the index. A flagged entry with no
// file on disk, as outside a sparse checkout's cone, holds nothing. Reads only:
// the flags stay as the user set them.
function hiddenEdits(path) {
  const flagged = git(path, "ls-files", "-v", "-s", "-z").split("\0")
    .map((entry) => INDEX_ENTRY.exec(entry))
    // `S` is skip-worktree and a lowercase tag is assume-unchanged. A gitlink is the submodule's own tree.
    .filter((entry) => entry && (entry[1] === "S" || entry[1] !== entry[1].toUpperCase()) && entry[2] !== "160000")
    .map(([, , mode, sha, name]) => ({ mode, sha, name, stat: lstatSync(join(path, name), { throwIfNoEntry: false }) }))
    .filter((entry) => entry.stat);
  let hidden = 0;
  const files = [];
  for (const entry of flagged) {
    if (entry.mode === "120000") {
      // A checkout without symlink support holds the link's target as a file's text.
      const full = join(path, entry.name);
      const target = entry.stat.isSymbolicLink() ? readlinkSync(full) : entry.stat.isFile() ? readFileSync(full) : null;
      if (target === null || gitInput(path, target, "hash-object", "--stdin", "--no-filters").trim() !== entry.sha) hidden += 1;
    } else if (entry.stat.isFile()) files.push(entry);
    else hidden += 1;
  }
  if (files.length === 0) return hidden;
  // One path per line, so a name with a newline in it cannot be asked about.
  if (files.some((entry) => entry.name.includes("\n"))) throw new Error("a flagged path contains a newline");
  const hashes = gitInput(path, `${files.map((entry) => entry.name).join("\n")}\n`, "hash-object", "--stdin-paths").trim().split("\n");
  if (hashes.length !== files.length) throw new Error("git hash-object answered for a different number of paths");
  return hidden + files.filter((entry, index) => hashes[index] !== entry.sha).length;
}

// An interrupted `rebase --autostash` keeps the stashed edits as a commit named
// only by a file in this worktree's git directory, and an interrupted
// `merge --autostash` by the MERGE_AUTOSTASH ref, which the reftable backend
// keeps in its tables rather than as a file. Status is clean while they wait.
// Counts them.
function autostashes(path) {
  const stashes = ["rebase-merge/autostash", "rebase-apply/autostash"];
  const files = git(path, "rev-parse", ...stashes.flatMap((name) => ["--git-path", name])).split("\n").filter(Boolean)
    .filter((stash) => statSync(resolve(path, stash), { throwIfNoEntry: false })).length;
  try {
    git(path, "rev-parse", "--verify", "MERGE_AUTOSTASH");
    return files + 1;
  } catch (error) {
    // rev-parse --verify exits 128 for a name that resolves to nothing.
    if (error.status === 128) return files;
    throw error;
  }
}

// Counts commits that only this worktree's HEAD reflog reaches, which
// `git worktree remove` deletes. A commit a branch reflog also lists, such as
// a rebased branch's old tip, lives in the shared logs and survives removal.
function reflogOnly(path, branchLogged) {
  const visited = new Set(git(path, "rev-list", "--walk-reflogs", "HEAD").split("\n").filter(Boolean));
  const input = [...visited, ...[...branchLogged].map((sha) => `^${sha}`)].join("\n");
  // `--not` before `--stdin` leaves the stdin revisions unnegated.
  return Number(execFileSync("git", ["rev-list", "--count", "--not", "--branches", "--tags", "--remotes", "--stdin"], {
    cwd: path, encoding: "utf8", input: `${input}\n`, stdio: ["pipe", "pipe", "pipe"], maxBuffer: Infinity,
  }).trim());
}

function remoteState(path, branch, head, tips) {
  const sha = tips.get(branch);
  if (!sha) return "no-remote";
  if (sha === head) return "pushed";
  // Only download history when this checkout lacks the advertised commit. Leave local tracking refs alone.
  if (!probe(() => git(path, "cat-file", "-e", sha)).known) {
    git(path, "fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--refmap=", "origin", `refs/heads/${branch}`);
  }
  // `--left-right` prints the remote-only count, then the HEAD-only count.
  const [behind, ahead] = git(path, "rev-list", "--left-right", "--count", `${sha}...${head}`).split(/\s+/).map(Number);
  return [ahead > 0 && `ahead${ahead}`, behind > 0 && `behind${behind}`].filter(Boolean).join(",");
}

export function duSize(output) {
  return output.trim().split(/\s/)[0];
}

function size(path) {
  try {
    return duSize(execFileSync("du", ["-sh", path], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch {
    return "?";
  }
}

// Orders du's human-readable sizes the way `sort -h` does.
function sizeKey(label) {
  const match = /^(\d+(?:\.\d+)?)([KMGTPE]?)/.exec(label);
  if (!match) return 0;
  return Number(match[1]) * 1024 ** (match[2] ? "KMGTPE".indexOf(match[2]) + 1 : 0);
}

function dirtyLabel({ wip, untracked, ignored, hidden, autostash }, orphans) {
  return [
    wip > 0 && `wip:${wip}`,
    hidden > 0 && `hidden:${hidden}`,
    autostash > 0 && `autostash:${autostash}`,
    untracked > 0 && `untracked:${untracked}`,
    ignored > 0 && `ignored:${ignored}`,
    orphans.known && orphans.value > 0 && `reflog:${orphans.value}`,
  ].filter(Boolean).join(",") || "clean";
}

// `--porcelain -z` hands over the lock reason raw, newlines included.
function lockedLabel(locked) {
  if (locked === null) return "-";
  return locked.replace(/\s+/g, " ").trim() || "locked";
}

function auditWorktree({ path, locked }, { repo, trunk, fetched, advertised, prs, chats, openCodeIncomplete, branchLogs, now }) {
  const head = probe(() => git(path, "rev-parse", "HEAD"));
  const age = bind(head, () => probe(() => Math.trunc((now - Number(git(path, "log", "-1", "--format=%ct", "HEAD"))) / DAY)));
  const ancestry = bind(head, (sha) => probe(() => isAncestor(repo, sha, trunk)));
  const dirty = probe(() => dirtyState(path));
  const orphans = bind(head, () => bind(branchLogs, (logged) => probe(() => reflogOnly(path, logged))));
  const branch = probe(() => {
    const name = git(path, "rev-parse", "--abbrev-ref", "HEAD");
    return name === "HEAD" ? null : name;
  });
  const remote = bind(branch, (name) => {
    if (name === null) return known("detached");
    if (!head.known || !advertised.known) return UNKNOWN;
    return probe(() => remoteState(path, name, head.value, advertised.value.tips));
  });
  const pr = bind(prs, (list) => bind(branch, (name) => {
    const matching = list.filter((entry) => name !== null && entry.headRefName === name);
    // A branch can target several bases; a newer closed PR does not end an older open one.
    return known(matching.find((entry) => entry.state === "OPEN") ?? matching[0] ?? null);
  }));
  const { latest, complete } = chats.get(path);
  const recent = latest !== null && Math.trunc((now - latest) / DAY) <= RECENT_DAYS;
  const recentFact = recent || complete ? known(recent) : UNKNOWN;
  const bucket = classify({ trunk: fetched, head, age, ancestry, dirty, orphans, remote, pr, recent: recentFact, locked: known(locked) });
  return [
    size(path),
    age.known ? `${age.value}d` : "?",
    ancestry.known ? (ancestry.value ? "YES" : "no") : "?",
    dirty.known ? dirtyLabel(dirty.value, orphans) : "unknown",
    remote.known ? remote.value : "unknown",
    pr.known && pr.value ? `#${pr.value.number}/${pr.value.state}` : "-",
    latest !== null ? new Date(latest * 1000).toISOString().slice(0, 10) : openCodeIncomplete ? "?" : "-",
    bucket,
    lockedLabel(locked),
    path,
  ];
}

// Discovery failures keep the table printing, but leave their facts unknown so
// no row they touch can reach `safe`.
export function audit({
  repo,
  transcripts,
  opencodeApi = transcripts === undefined ? runOpenCodeApi : undefined,
  gh = runGh,
  warn = (line) => console.error(line),
  now = Math.floor(Date.now() / 1000),
}) {
  const discover = (read, message) => {
    try {
      return known(read());
    } catch (error) {
      warn(`warn: ${message}: ${String(error.stderr ?? "").trim() || error.message}`);
      return UNKNOWN;
    }
  };
  const advertised = probe(() => advertisedBranches(repo));
  const trunk = advertised.known ? advertised.value.trunk : "main";
  // An explicit refspec updates the ref even where a single-branch clone does not track it.
  const fetched = discover(
    () => git(repo, "fetch", "origin", `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`),
    `could not fetch origin/${trunk}; merged column may be stale`,
  );
  const prs = discover(() => {
    const list = JSON.parse(gh(GH_PR_LIST, repo));
    if (!Array.isArray(list)) throw new Error("gh returned JSON that is not an array");
    return list;
  }, "gh pr list failed; PR column will be empty");

  const [primary, ...worktrees] = parseWorktrees(git(repo, "worktree", "list", "--porcelain", "-z"));
  const live = worktrees.filter((worktree) => !worktree.prunable).map((worktree) => worktree.path);
  // Worktrees share ancestors, so each directory's links are read once.
  const links = new Map();
  const linksIn = (dir) => links.get(dir) ?? links.set(dir, symlinkTargets(dir)).get(dir);
  const spellings = new Map(live.map((path) => [
    path,
    discover(() => pathSpellings(path, linksIn), `could not resolve the spellings of ${path}; LAST_CHAT column will be empty`),
  ]));
  const knownSpellings = new Map([...spellings].filter(([, fact]) => fact.known).map(([path, fact]) => [path, fact.value]));
  const nativeChats = opencodeApi && live.length ? openCodeChats(primary.path, knownSpellings, opencodeApi) : null;
  const openCodeIncomplete = nativeChats?.complete === false;
  if (openCodeIncomplete) warn("warn: OpenCode session metadata unavailable or incomplete; LAST_CHAT may be incomplete");
  const roots = transcripts ?? defaultTranscriptRoots({ fallback: !nativeChats });
  const scanFailed = "transcript scan failed; LAST_CHAT column will be empty";
  const missing = discover(
    () => roots.filter((root) => !statSync(root, { throwIfNoEntry: false })?.isDirectory()),
    scanFailed,
  );
  // Every root must be readable: a chat the scan could not see might be recent.
  const found = bind(missing, (missingRoots) => {
    for (const root of missingRoots) warn(`warn: ${root} not found; LAST_CHAT column will be empty`);
    if (missingRoots.length) return UNKNOWN;
    return discover(() => lastChats(roots, knownSpellings), scanFailed);
  });
  const chats = new Map(live.map((path) => {
    const latest = Math.max(found.value?.get(path) ?? -Infinity, nativeChats?.latest.get(path) ?? -Infinity);
    return [path, {
      latest: latest === -Infinity ? null : latest,
      complete: spellings.get(path).known && found.known && !openCodeIncomplete,
    }];
  }));

  const branchLogs = discover(
    () => new Set(git(repo, "rev-list", "--walk-reflogs", "--branches").split("\n").filter(Boolean)),
    "could not read branch reflogs; no worktree can reach safe",
  );
  const context = { repo, trunk, fetched, advertised, prs, chats, openCodeIncomplete, branchLogs, now };
  const rows = worktrees.map((worktree) =>
    worktree.prunable
      ? ["-", "?", "-", "-", "-", "-", "-", "prunable", "-", worktree.path]
      : auditWorktree(worktree, context),
  );
  rows.sort((a, b) => sizeKey(b[0]) - sizeKey(a[0]) || (a.join("\t") < b.join("\t") ? 1 : -1));
  return [HEADER, ...rows].map((row) => `${row.join("\t")}\n`).join("");
}

function main(argv) {
  const [repoArg, ...transcriptsArgs] = argv;
  const repo = probe(() => git(repoArg || process.cwd(), "rev-parse", "--show-toplevel"));
  if (!repo.known) {
    console.error("not in a git repo; pass a repo path");
    return 1;
  }
  const transcripts = transcriptsArgs.length ? transcriptsArgs : undefined;
  process.stdout.write(audit({ repo: repo.value, transcripts }));
  return 0;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
