// Runs the scan step of gitleaks.yml. gitleaks 8.30.1 reads only what git log shows it, and
// can report no leaks and exit 0 when git log fails. The step has to cover both itself.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = Bun.YAML.parse(readFileSync(new URL("../.github/workflows/gitleaks.yml", import.meta.url), "utf8"));
const step = workflow.jobs.gitleaks.steps.find(({ name }) => name === "Scan new commits");
const realGit = Bun.which("git");
const RENAME_WARNING = "warning: exhaustive rename detection was skipped due to too many files.\n";

let dir;
let repo;
let env;

const git = (...args) => execFileSync(realGit, args, { cwd: repo, env, encoding: "utf8", stdio: "pipe" }).trim();

function commit(path, text) {
  writeFileSync(join(repo, path), text);
  git("add", path);
  git("commit", "-m", path);
  return git("rev-parse", "HEAD");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pstack-secret-scan-"));
  repo = join(dir, "repo");
  mkdirSync(repo);
  mkdirSync(join(dir, "bin"));
  env = {
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    HOME: dir,
    LANG: "C.UTF-8", // as on GitHub's Ubuntu runners
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  // This gitleaks records its arguments, a .gitleaksignore that it would read, and what git log shows
  // it. It prints git's messages, and exits with $GITLEAKS_STATUS as if it had found a leak. For the
  // decoded copies it records its arguments, their names and their text, and exits with $DECODED_STATUS.
  writeFileSync(
    join(dir, "bin/gitleaks"),
    '#!/bin/bash\nif [ "$1" = dir ]; then\n  printf "%s\\n" "$@" > "$SCANNED.dir"\n  shopt -s nullglob dotglob\n  copies=("${!#}"/*.txt "${!#}"/*/*)\n  printf "%s\\n" "${copies[@]##*/}" > "$DECODED.names"\n  cat "${copies[@]}" /dev/null > "$DECODED"\n  exit "${DECODED_STATUS:-0}"\nfi\nprintf "%s\\n" "$@" > "$SCANNED"\n[ ! -e .gitleaksignore ] || echo .gitleaksignore >> "$SCANNED"\ngit log -p -U0 ${!#/--log-opts=/} > "$SHOWN"\nexit "${GITLEAKS_STATUS:-0}"\n',
    { mode: 0o755 },
  );
  git("init", "--initial-branch=main");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function scan(base, extra = {}) {
  const scanned = join(dir, "scanned");
  const shown = join(dir, "shown");
  const decoded = join(dir, "decoded.txt");
  // GitHub runs a step body as `bash -e <file>`.
  writeFileSync(join(dir, "step.sh"), step.run);
  const { status, stdout, stderr } = spawnSync("bash", ["-e", join(dir, "step.sh")], {
    cwd: repo,
    env: { ...env, BASE_SHA: base, RUNNER_TEMP: dir, SCANNED: scanned, SHOWN: shown, DECODED: decoded, ...extra },
    encoding: "utf8",
  });
  const argsIn = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
  const args = argsIn(scanned);
  const option = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
  // The runner reads stderr as a stream of its own, which it can handle before the step stops commands.
  expect(stderr).toBe("");
  return {
    passed: status === 0,
    args,
    config: option("config"),
    logOpts: option("log-opts"),
    shown: existsSync(shown) ? readFileSync(shown, "utf8") : null,
    decodedArgs: argsIn(`${scanned}.dir`),
    decoded: existsSync(decoded) ? readFileSync(decoded, "utf8") : null,
    decodedNames: argsIn(`${decoded}.names`),
    output: stdout,
    commands: commandsIn(stdout),
  };
}

// The commands the Actions runner would act on: `::name::` at the start of a line, or `##[name]` anywhere
// in one, except between `::stop-commands::<token>` and `::<token>::`.
function commandsIn(output) {
  const commands = [];
  let token = null;
  for (const line of output.split(/\r\n|\r|\n/)) {
    const [, name, data] = line.match(/^\s*::([^\s:]+).*?::(.*)/) ?? line.match(/##\[([^\s\]]+)[^\]]*\](.*)/) ?? [];
    if (!name) continue;
    if (token) {
      if (name === token) token = null;
    } else if (name === "stop-commands") token = data;
    else commands.push(name);
  }
  return commands;
}

// Puts a git on the path whose log prints `stderr` and exits with `status`.
function gitLogThat(stderr, status) {
  writeFileSync(
    join(dir, "bin/git"),
    '#!/bin/bash\n[ "$1" = log ] || exec "$REAL_GIT" "$@"\n[ -z "$LOG_STDERR" ] || printf "%s" "$LOG_STDERR" >&2\nexit "$LOG_STATUS"\n',
    { mode: 0o755 },
  );
  return { REAL_GIT: realGit, LOG_STDERR: stderr, LOG_STATUS: String(status) };
}

describe("the secret scan step", () => {
  test("scans the commits after the base", () => {
    const base = commit("a.txt", "one\n");
    commit("b.txt", "two\n");
    expect(scan(base)).toMatchObject({ passed: true, logOpts: `--text --no-renames --diff-merges=first-parent ${base}..HEAD`, commands: [] });
  });

  test("fails when gitleaks finds a leak", () => {
    const base = commit("a.txt", "one\n");
    commit("b.txt", "two\n");
    expect(scan(base, { GITLEAKS_STATUS: "1" })).toMatchObject({ passed: false, logOpts: expect.stringContaining(base) });
  });

  test("scans the full history when the base commit is absent", () => {
    commit("a.txt", "one\n");
    expect(scan("0".repeat(40))).toMatchObject({ passed: true, logOpts: "--text --no-renames --diff-merges=first-parent --full-history --all" });
  });

  test.each(["-diff", "binary"])("shows gitleaks a text file that .gitattributes marks %s", (attribute) => {
    const base = commit("a.txt", "one\n");
    commit(".gitattributes", `hidden.txt ${attribute}\n`);
    commit("hidden.txt", "content to scan\n");
    const run = scan(base);
    expect(run.passed).toBe(true);
    expect(run.shown).toContain("+content to scan");
  });

  test("shows gitleaks a file that holds a NUL byte", () => {
    const base = commit("a.txt", "one\n");
    commit("data.dat", "\0\ncontent to scan\n");
    expect(scan(base).shown).toContain("+content to scan");
  });

  // gitleaks skips some names, such as *.svg, so it may never have read the content under the old name.
  test("shows gitleaks the whole of a renamed file", () => {
    commit("image.svg", "content to scan\n");
    const base = commit("a.txt", "one\n");
    git("mv", "image.svg", "config.env");
    git("commit", "-m", "rename");
    expect(scan(base).shown).toContain("+content to scan");
  });

  test("fails when git log warns about a malformed .gitattributes line", () => {
    const base = commit("a.txt", "one\n");
    commit(".gitattributes", "* -\n");
    const run = scan(base);
    expect(run).toMatchObject({ passed: false, logOpts: null, commands: ["error"] });
    expect(run.output).toContain(".gitattributes:1");
    expect(run.output).toContain("::error::git log exited 0");
  });

  test("fails when git log fails without a message", () => {
    const base = commit("a.txt", "one\n");
    expect(scan(base, gitLogThat("", 128))).toMatchObject({ passed: false, logOpts: null, commands: ["error"] });
  });

  test("reports a git log that stops in the middle of a message", () => {
    const base = commit("a.txt", "one\n");
    expect(scan(base, gitLogThat("fatal: cut o", 128))).toMatchObject({ passed: false, commands: ["error"] });
  });

  test("passes on a warning that gitleaks tolerates", () => {
    const base = commit("a.txt", "one\n");
    const run = scan(base, gitLogThat(RENAME_WARNING, 0));
    expect(run.passed).toBe(true);
    expect(run.output).toContain(RENAME_WARNING);
  });

  test("fails on an unknown warning beside a tolerated one", () => {
    const base = commit("a.txt", "one\n");
    expect(scan(base, gitLogThat(`${RENAME_WARNING}error: something else\n`, 0))).toMatchObject({ passed: false, logOpts: null });
  });

  // gitleaks prints a message that it tolerates, so each of these reaches the log from the step and from gitleaks.
  test.each(["::add-mask::", "a ##[warning]", "a\r::warning::"])("keeps %j in git's messages from becoming a workflow command", (text) => {
    const base = commit("a.txt", "one\n");
    const run = scan(base, gitLogThat(text + RENAME_WARNING, 0));
    expect(run).toMatchObject({ passed: true, commands: [] });
    expect(run.output.split(text).length).toBeGreaterThan(2);
  });

  test("does not let a commit turn the scan off for itself", () => {
    const base = commit("a.txt", "one\n");
    commit(".gitleaks.toml", "[allowlist]\npaths = ['.*']\n");
    commit(".gitleaksignore", "a:b:c:1\n");
    const { passed, args, config, decodedArgs } = scan(base);
    expect(passed).toBe(true);
    expect(args).toContain("--ignore-gitleaks-allow");
    expect(args).not.toContain(".gitleaksignore");
    expect(decodedArgs).toEqual(expect.arrayContaining(["--ignore-gitleaks-allow", `--config=${config}`]));
    expect(Bun.TOML.parse(readFileSync(config, "utf8"))).toMatchObject({ extend: { useDefault: true } });
  });

  describe("with a file name that ends in a backslash", () => {
    const refused = { passed: false, logOpts: null, commands: ["error"] };
    const lines = "line\n".repeat(20);

    test("fails and names the file when it is added or edited", () => {
      const base = commit("a.txt", "one\n");
      const added = commit("##[warning]\\", lines);
      const run = scan(base);
      expect(run).toMatchObject(refused);
      expect(run.output).toContain("##[warning]\\\n");
      commit("##[warning]\\", `${lines}more\n`);
      expect(scan(added)).toMatchObject(refused);
    });

    test("fails when an ordinary file is renamed to it", () => {
      const base = commit("old.txt", lines);
      git("mv", "old.txt", "new\\");
      git("commit", "-m", "rename");
      expect(scan(base)).toMatchObject(refused);
    });

    test("passes when the file is deleted or renamed to an ordinary name", () => {
      const added = commit("old\\", lines);
      git("mv", "old\\", "new.txt");
      git("commit", "-m", "rename");
      expect(scan(added)).toMatchObject({ passed: true, commands: [] });
      const again = commit("old\\", lines);
      git("rm", "old\\");
      git("commit", "-m", "delete");
      expect(scan(again)).toMatchObject({ passed: true, commands: [] });
    });

    test("passes when the backslash is not at the end", () => {
      const base = commit("a.txt", "one\n");
      commit('mid\\dle "\\\n.txt', lines);
      expect(scan(base)).toMatchObject({ passed: true, commands: [] });
    });
  });

  // gitleaks 8.30.1 reports no leak for a key that it finds in the same text saved as UTF-8.
  describe("with a UTF-16 file", () => {
    const littleEndian = Buffer.from("\ufeffcontent\n", "utf16le");

    test.each([
      ["little-endian", littleEndian],
      ["big-endian", Buffer.from(littleEndian).swap16()],
    ])("fails and names the file when it is %s", (_, bytes) => {
      const base = commit("a.txt", "one\n");
      commit("first.txt", "two\n");
      commit("a name.txt", bytes);
      commit("last.txt", "three\n");
      const run = scan(base);
      expect(run).toMatchObject({ passed: false, logOpts: null, commands: ["error"] });
      expect(run.output).toContain("\na name.txt\n");
    });

    test("still fails when a later commit saves the file as UTF-8, and says which commit to change", () => {
      const base = commit("a.txt", "one\n");
      commit("b.txt", littleEndian);
      commit("b.txt", "content\n");
      const run = scan(base);
      expect(run).toMatchObject({ passed: false, logOpts: null, commands: ["error"] });
      expect(run.output).toContain("save it as UTF-8 in the commit that adds it");
    });

    test("passes when the file is deleted, or saved as UTF-8 with a byte order mark", () => {
      commit("a.txt", littleEndian);
      const base = commit("b.txt", littleEndian);
      git("rm", "a.txt");
      commit("b.txt", "\ufeffcontent\n");
      expect(scan(base)).toMatchObject({ passed: true, commands: [] });
    });
  });

  // gitleaks finds no key in this text either, and no mark tells the step to refuse the file.
  describe("with UTF-16 or UTF-32 text that has no byte order mark", () => {
    const text = "first\ncontent to scan\n";
    const utf16 = Buffer.from(text, "utf16le");
    const utf32 = Buffer.from(text.replace(/./gs, "$&\0\0\0"));

    test.each([
      ["UTF-16 little-endian", utf16],
      ["UTF-16 big-endian", Buffer.from(utf16).swap16()],
      ["UTF-32 little-endian", utf32],
      ["UTF-32 big-endian", Buffer.from(utf32).swap32()],
    ])("gives gitleaks a decoded copy of %s, and names the file", (_, bytes) => {
      const base = commit("a.txt", "one\n");
      commit("a name.txt", bytes);
      const run = scan(base);
      expect(run).toMatchObject({ passed: true, commands: [] });
      expect(run.decoded).toContain(`\n${text}`);
      expect(run.output).toMatch(/^decoded [0-9a-f]{40} a name\.txt$/m);
    });

    // Some rules apply only to a file with a certain name, but gitleaks dir skips names such as app.browser.config.
    test("gives gitleaks a copy under the name of each file and one under the SHA of its content", () => {
      const base = commit("a.txt", "one\n");
      mkdirSync(join(repo, "sub"));
      commit("sub/nuget.config", utf16);
      commit(".env", utf16);
      expect(scan(base).decodedNames).toEqual([`${git("rev-parse", "HEAD:.env")}.txt`, ".env", "nuget.config"]);
    });

    // A rule that needs a word boundary misses a key that runs into the text beside it. U+7841 holds the byte of an "A".
    describe.each([
      ["little-endian", (bytes) => bytes],
      ["big-endian", (bytes) => bytes.swap16()],
    ])("in UTF-16 %s", (_, order) => {
      test.each(["\u7841", "\0", "\0after\0"])("keeps the text apart from %j beside it", (neighbor) => {
        const base = commit("a.txt", "one\n");
        commit("b.dat", order(Buffer.from(`${neighbor}content to scan${neighbor}`, "utf16le")));
        expect(scan(base).decoded).toMatch(/(?<!\w)content to scan(?!\w)/);
      });
    });

    test("fails when gitleaks finds a leak in a decoded copy", () => {
      const base = commit("a.txt", "one\n");
      commit("b.txt", utf16);
      expect(scan(base, { DECODED_STATUS: "1" }).passed).toBe(false);
    });

    test("fails when a file cannot be decoded", () => {
      const base = commit("a.txt", "one\n");
      commit("b.txt", utf16);
      writeFileSync(join(dir, "bin/perl"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
      expect(scan(base)).toMatchObject({ passed: false, logOpts: null, commands: ["error"] });
    });

    test("does not copy a file without a NUL byte", () => {
      const base = commit("a.txt", "one\n");
      commit("b.txt", text);
      const run = scan(base);
      expect(run.decodedNames).toEqual([""]);
      expect(run.output).not.toContain("decoded");
    });
  });

  test("passes when a commit adds a submodule", () => {
    const base = commit("a.txt", "one\n");
    git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},module`);
    git("commit", "-m", "module");
    expect(scan(base)).toMatchObject({ passed: true, commands: [] });
  });

  test("turns commands on again only with a token that a commit cannot know", () => {
    const base = commit("a.txt", "one\n");
    const tokens = [scan(base), scan(base)].map(({ output }) => output.match(/^::stop-commands::([0-9a-f]{32})$/m)?.[1]);
    expect(tokens).not.toContain(undefined);
    expect(tokens[0]).not.toBe(tokens[1]);
  });
});
