import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { WINDOWS_COMMAND_FORMS, windowsSessionStart } from "../tools/harnesses/obligations.mjs";
import { RUNTIMES, sessionHookOffIn, sheetReadersIn } from "../tools/runtimes.mjs";
import { everyRoleSheet, sessionHookOffCases } from "./session-hook-off.mjs";
import { roleCases, sessionHookValues, sheetCasesFor, writeSheet } from "./session-hook-sheets.mjs";

const TESTS = "tests/session-hook-windows.test.mjs";
const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));

const rowsWithWindowsCommand = RUNTIMES.filter((row) => WINDOWS_COMMAND_FORMS.includes(row.windowsHook.form));

// The SessionStart command a row's declared Windows form runs, through the
// same reader the obligation check in generate.mjs uses.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const windowsCommand = (name) =>
  windowsSessionStart(
    RUNTIMES.find((row) => row.name === name),
    (file) => readFileSync(join(repoRoot, file), "utf8"),
  );

const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");

function windowsHookEnv(fixture, profile) {
  const env = {
    SystemRoot: process.env.SystemRoot,
    PATH: join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0"),
    PATHEXT: process.env.PATHEXT,
    USERPROFILE: profile,
    HOME: join(fixture, "other home"),
    PSExecutionPolicyPreference: "Restricted",
  };
  for (const name of ["TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "ProgramData", "PSModulePath"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

function runHook({ sheet, codexHome, homeSheet, context = mandate, host = "cmd", sessionHook } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows hook "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    const sheetRoot = codexHome ? join(fixture, "codex home") : join(profile, ".codex");
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    for (const [dir, content] of [[join(profile, ".codex"), homeSheet], [sheetRoot, sheet]]) {
      if (content !== undefined) {
        mkdirSync(dir, { recursive: true });
        writeSheet(join(dir, "pstack-models.md"), content);
      }
    }
    const contextPath = join(plugin, "hooks/session-start-context.md");
    if (context === null) rmSync(contextPath);
    else writeFileSync(contextPath, context);
    const command = windowsCommand("Codex").replaceAll("${CLAUDE_PLUGIN_ROOT}", plugin);
    const env = { ...windowsHookEnv(fixture, profile), CLAUDE_PLUGIN_ROOT: plugin };
    if (codexHome !== undefined) env.CODEX_HOME = codexHome ? sheetRoot : "";
    if (sessionHook !== undefined) env.PSTACK_SESSION_HOOK = sessionHook;
    const executable = host === "cmd" ? process.env.ComSpec ?? "cmd.exe" : "powershell.exe";
    const args = host === "cmd" ? ["/d", "/s", "/c", command] : ["-NoProfile", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")];
    const result = spawnSync(executable, args, {
      env,
      encoding: "utf8",
      windowsVerbatimArguments: host === "cmd",
    });
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout, err: result.stderr };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

// CI's Windows job sets this, so a platform check that misfires fails there
// instead of skipping every test.
const required = process.env.PSTACK_REQUIRE_WINDOWS_HOOK === "1";

// Antigravity runs the root hooks.json command through cmd.exe in the plugin
// root. Only Git's cmd directory is on PATH, so the command's cmd.exe half has
// to find Git's sh itself. Returns the parsed output with the mandate and
// sheet note the hook read.
function runAgyHook({ sheet, sessionHook } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows agy "));
  const gitCmd = join(process.env.ProgramFiles, "Git", "cmd");
  const plugin = join(fixture, "plugin with spaces");
  const home = join(fixture, "user profile");
  const sheetDir = join(home, ".gemini", "config");
  try {
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    cpSync(join(pluginRoot, "skills", "setup-pstack", "scripts"), join(plugin, "skills", "setup-pstack", "scripts"), { recursive: true });
    mkdirSync(sheetDir, { recursive: true });
    if (sheet !== undefined) writeSheet(join(sheetDir, "pstack-models.md"), sheet);

    const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", windowsCommand("Antigravity")], {
      cwd: plugin,
      env: {
        ...windowsHookEnv(fixture, home),
        PATH: `${gitCmd};${join(process.env.SystemRoot, "System32")}`,
        HOME: home,
        PSTACK_SESSION_HOOK: sessionHook,
      },
      encoding: "utf8",
      windowsVerbatimArguments: true,
    });
    if (result.error) throw result.error;
    expect({ status: result.status, err: result.stderr }).toEqual({ status: 0, err: "" });
    return {
      out: JSON.parse(result.stdout),
      mandate: readFileSync(join(plugin, "hooks/session-start-agy.md"), "utf8").trimEnd(),
      note: readFileSync(join(plugin, "hooks/session-start-agy-sheet.md"), "utf8").trimEnd(),
      ignoredNote: readFileSync(join(plugin, "hooks/session-start-agy-ignored.md"), "utf8").trimEnd(),
    };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== "win32" && !required)("Windows Antigravity SessionStart hook", () => {
  test.each([
    ["injects the mandate", undefined, undefined, false, []],
    ["injects saved role lines", undefined, "bug-fix: pro\r\ninterrogate reviewers: flash_lite, inherit\r\n", false, ["bug-fix: pro", "interrogate reviewers: flash_lite, inherit"]],
    ["honors the environment opt-out", "off", undefined, true, []],
    ["honors the sheet opt-out", undefined, Buffer.from("\ufeffsession hook: off\r\n", "utf16le"), true, []],
    ["keeps saved role lines without the mandate under the sheet opt-out", undefined, "bug-fix: pro\r\nsession hook: off\r\n", true, ["bug-fix: pro"]],
  ])("%s with only Git cmd on PATH", (_, sessionHook, sheet, off, roles) => {
    const { out, mandate, note } = runAgyHook({ sheet, sessionHook });
    const parts = off ? [] : [mandate];
    if (roles.length) parts.push(`${note}\n${roles.join("\n")}`);
    expect(out).toEqual(parts.length ? { injectSteps: [{ systemMessage: { systemMessage: parts.join("\n\n") } }] } : {});
  });
});

// On Windows, Vibe runs a hook's command in the session's shell. Under Git Bash
// VIBE_HOME holds a Windows path, and a hook that misread it would find no
// sheet and inject the mandate. Each case gives the VIBE_HOME value for the
// sheet's folder and the user's home. Folder names that start with t and n
// catch a backslash read as an escape.
describe.skipIf(process.platform !== "win32" && !required)("Windows Vibe SessionStart hook", () => {
  test.each([
    ["a drive-letter VIBE_HOME written with backslashes", (dir) => dir, (home) => join(home, "..", "tvibe home", "nested")],
    ["a drive-letter VIBE_HOME written with forward slashes", (dir) => dir.replaceAll("\\", "/"), (home) => join(home, "..", "tvibe home", "nested")],
    // Vibe and the installer expand ~\ as they expand ~/.
    ["a ~\\ VIBE_HOME", () => "~\\tvibe\\nested", (home) => join(home, "tvibe", "nested")],
    // One leading separator names a folder on the current drive, and the hook runs in the plugin root on the fixture's drive.
    ["a VIBE_HOME rooted on the current drive with a backslash", (dir) => dir.slice(2), (home) => join(home, "..", "tvibe home", "nested")],
    ["a VIBE_HOME rooted on the current drive with a slash", (dir) => dir.slice(2).replaceAll("\\", "/"), (home) => join(home, "..", "tvibe home", "nested")],
    ["a UNC VIBE_HOME", (dir) => `\\\\localhost\\${dir[0]}$${dir.slice(2)}`, (home) => join(home, "..", "tvibe home", "nested")],
  ])("reads the sheet from %s", (_, value, sheetDir) => {
    const fixture = mkdtempSync(join(tmpdir(), "pstack windows vibe "));
    const git = join(process.env.ProgramFiles, "Git");
    const plugin = join(fixture, "plugin with spaces");
    const home = join(fixture, "user profile");
    const vibeHome = sheetDir(home);
    try {
      cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
      cpSync(join(pluginRoot, "skills", "setup-pstack", "scripts"), join(plugin, "skills", "setup-pstack", "scripts"), { recursive: true });
      mkdirSync(vibeHome, { recursive: true });
      writeSheet(join(vibeHome, "pstack-models.md"), "session hook: off\n");
      const command = Bun.TOML.parse(readFileSync(join(pluginRoot, "vibe/ai.mistral.vibe/hooks.toml"), "utf8")).hooks[0].command;
      expect(vibeHome).toMatch(/^[A-Za-z]:\\/);
      const vibeHomeValue = value(vibeHome);
      // The UNC case needs the runner's administrative share; fail here, not in the hook, when it has none.
      if (vibeHomeValue.startsWith("\\\\")) expect(existsSync(join(vibeHomeValue, "pstack-models.md"))).toBe(true);
      const result = spawnSync(join(git, "bin", "bash.exe"), ["-c", command], {
        cwd: plugin,
        env: {
          ...windowsHookEnv(fixture, home),
          PATH: `${join(git, "usr", "bin")};${join(process.env.SystemRoot, "System32")}`,
          HOME: home,
          PLUGIN_ROOT: plugin,
          VIBE_HOME: vibeHomeValue,
        },
        encoding: "utf8",
      });
      if (result.error) throw result.error;
      expect({ status: result.status, out: result.stdout, err: result.stderr }).toEqual({ status: 0, out: "", err: "" });
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  // Vibe starts [bash.exe path, "-c", command] with a command line from Python's
  // subprocess.list2cmdline, which quotes the path too. With no sheet, only the
  // sh half can print the mandate.
  test("injects the mandate when started as Vibe starts it", () => {
    const fixture = mkdtempSync(join(tmpdir(), "pstack windows vibe "));
    const git = join(process.env.ProgramFiles, "Git");
    const bash = join(git, "bin", "bash.exe");
    const plugin = join(fixture, "plugin with spaces");
    const home = join(fixture, "user profile");
    try {
      cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
      cpSync(join(pluginRoot, "skills", "setup-pstack", "scripts"), join(plugin, "skills", "setup-pstack", "scripts"), { recursive: true });
      const result = spawnSync(bash, [list2cmdline(["-c", vibeCommand])], {
        argv0: list2cmdline([bash]),
        cwd: plugin,
        env: {
          ...windowsHookEnv(fixture, home),
          PATH: `${join(git, "usr", "bin")};${join(process.env.SystemRoot, "System32")}`,
          HOME: home,
          PLUGIN_ROOT: plugin,
        },
        input: JSON.stringify({ hook_event_name: "session_start", session_id: "pstack-test", cwd: fixture }),
        encoding: "utf8",
        windowsVerbatimArguments: true,
      });
      if (result.error) throw result.error;
      expect({ status: result.status, err: result.stderr }).toEqual({ status: 0, err: "" });
      expect(JSON.parse(result.stdout)).toEqual(vibeContext);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});

// Vibe 3.2 on Windows runs a hook in PowerShell when it finds no bash.exe,
// Git for Windows' included, so this PATH has no sh or Git. It passes the
// command as one -Command argument behind a prelude that sets UTF-8 output
// (WindowsTerminalBackend.command_argv), starts it in the plugin root, and
// builds the command line with Python's subprocess.list2cmdline.
const vibeCommand = windowsCommand("Vibe");
const vibePrelude = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; ";
// vibe-context.awk joins the mandate's lines, so its final newline drops.
const vibeContext = { hook_specific_output: { additional_context: mandate.replace(/\n$/, "") } };
// The shell's executable and the folder Vibe finds it in on PATH.
const vibeShells = {
  "Windows PowerShell": () => ["powershell.exe", join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0")],
  "PowerShell 7": () => ["pwsh.exe", join(process.env.ProgramFiles, "PowerShell", "7")],
};
// Windows ships Windows PowerShell only. GitHub's Windows runners have both.
const vibeShellInstalled = (shell) => {
  const [executable, dir] = vibeShells[shell]();
  return existsSync(join(dir, executable));
};

function list2cmdline(args) {
  return args
    .map((arg) => {
      let out = "";
      let slashes = 0;
      for (const c of arg) {
        if (c === "\\") slashes++;
        else {
          out += "\\".repeat(c === '"' ? slashes * 2 + 1 : slashes) + c;
          slashes = 0;
        }
      }
      const quote = arg === "" || /[ \t]/.test(arg);
      out += "\\".repeat(quote ? slashes * 2 : slashes);
      return quote ? `"${out}"` : out;
    })
    .join(" ");
}

// `sheetDir` is the sheet's folder for a user profile, and `vibeHome` the
// VIBE_HOME value that names that folder. `breakPlugin` gets the plugin root
// after the hooks are copied.
function runVibePowerShellHook(shell, { sheet, sheetDir = (profile) => join(profile, ".vibe"), vibeHome, sessionHook, breakPlugin } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows vibe powershell "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    const dir = sheetDir(profile);
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    breakPlugin?.(plugin);
    if (sheet !== undefined) {
      mkdirSync(dir, { recursive: true });
      writeSheet(join(dir, "pstack-models.md"), sheet);
    }
    const [executable, shellDir] = vibeShells[shell]();
    const env = {
      ...windowsHookEnv(fixture, profile),
      PATH: `${shellDir};${join(process.env.SystemRoot, "System32")}`,
      PLUGIN_ROOT: plugin,
      PLUGIN_DATA: join(fixture, "plugin data"),
    };
    if (vibeHome !== undefined) {
      env.VIBE_HOME = vibeHome(dir);
      // The UNC case needs the runner's administrative share; fail here, not in the hook, when it has none.
      if (env.VIBE_HOME.startsWith("\\\\")) expect(existsSync(join(env.VIBE_HOME, "pstack-models.md"))).toBe(true);
    }
    if (sessionHook !== undefined) env.PSTACK_SESSION_HOOK = sessionHook;
    const argv = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", vibePrelude + vibeCommand];
    const result = spawnSync(executable, [list2cmdline(argv)], {
      cwd: plugin,
      env,
      input: JSON.stringify({ hook_event_name: "session_start", session_id: "pstack-test", cwd: fixture }),
      encoding: "utf8",
      windowsVerbatimArguments: true,
    });
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout, err: result.stderr };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== "win32" && !required)("Windows Vibe SessionStart hook in a PowerShell session", () => {
  for (const shell of Object.keys(vibeShells)) {
    describe.skipIf(process.platform === "win32" && !required && !vibeShellInstalled(shell))(shell, () => {
      test("injects the mandate", () => {
        const result = runVibePowerShellHook(shell);
        expect({ status: result.status, err: result.err }).toEqual({ status: 0, err: "" });
        expect(JSON.parse(result.out)).toEqual(vibeContext);
      });

      test("injects nothing when PSTACK_SESSION_HOOK is off", () => {
        expect(runVibePowerShellHook(shell, { sessionHook: "off" })).toEqual({ status: 0, out: "", err: "" });
      });

      // Vibe reports a session_start hook as failed only on a non-zero exit. A
      // missing script takes the same `if (!$?)` branch as one that does not
      // parse, but PowerShell first searches its modules for a command of that
      // name, which took from 3 s to over 30 s in CI, so only the parse case runs.
      test.each([
        ["session-start.ps1 does not parse", (plugin) => writeFileSync(join(plugin, "hooks/session-start.ps1"), "if ( {\n")],
        ["the context cannot be read", (plugin) => rmSync(join(plugin, "hooks/session-start-context.md"))],
      ])("fails when %s", (_, breakPlugin) => {
        const result = runVibePowerShellHook(shell, { breakPlugin });
        expect(result.status).not.toBe(0);
        expect(result.out).toBe("");
        expect(result.err).not.toBe("");
      });

      // Vibe reads VIBE_HOME as Path(value).expanduser().resolve(). The
      // folder names that start with t and n catch a backslash read as an
      // escape.
      const elsewhere = (profile) => join(profile, "..", "tvibe home", "nested");
      test.each([
        ["USERPROFILE\\.vibe when VIBE_HOME is unset", undefined, undefined],
        ["USERPROFILE\\.vibe when VIBE_HOME is relative", () => "relative-home", undefined],
        ["a drive-letter VIBE_HOME written with backslashes", (dir) => dir, elsewhere],
        ["a drive-letter VIBE_HOME written with forward slashes", (dir) => dir.replaceAll("\\", "/"), elsewhere],
        ["a ~ VIBE_HOME", () => "~", (profile) => profile],
        ["a ~\\ VIBE_HOME", () => "~\\tvibe\\nested", (profile) => join(profile, "tvibe", "nested")],
        ["a ~/ VIBE_HOME", () => "~/tvibe/nested", (profile) => join(profile, "tvibe", "nested")],
        // One leading separator names a folder on the current drive, and the hook runs in the plugin root on the fixture's drive.
        ["a VIBE_HOME rooted on the current drive with a backslash", (dir) => dir.slice(2), elsewhere],
        ["a VIBE_HOME rooted on the current drive with a slash", (dir) => dir.slice(2).replaceAll("\\", "/"), elsewhere],
        ["a UNC VIBE_HOME", (dir) => `\\\\localhost\\${dir[0]}$${dir.slice(2)}`, elsewhere],
      ])("reads the sheet from %s", (_, vibeHome, sheetDir) => {
        expect(runVibePowerShellHook(shell, { sheet: "session hook: off\n", vibeHome, sheetDir })).toEqual({ status: 0, out: "", err: "" });
      });
    });
  }
});

// A sandboxed agent-server session runs a hook through asyncio's
// create_subprocess_shell, and CPython starts that on Windows as
// `<ComSpec> /c "<command>"`, which cmd.exe runs with the outer quotes
// stripped. This PATH has no sh, Git, or PowerShell, so only the cmd.exe half,
// which names Windows PowerShell by its full path, can inject.
function runVibeCmdHook({ sheet, sessionHook, breakPlugin } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows vibe cmd "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    breakPlugin?.(plugin);
    if (sheet !== undefined) {
      mkdirSync(join(profile, ".vibe"), { recursive: true });
      writeSheet(join(profile, ".vibe", "pstack-models.md"), sheet);
    }
    const env = {
      ...windowsHookEnv(fixture, profile),
      PATH: join(process.env.SystemRoot, "System32"),
      PLUGIN_ROOT: plugin,
      PLUGIN_DATA: join(fixture, "plugin data"),
    };
    if (sessionHook !== undefined) env.PSTACK_SESSION_HOOK = sessionHook;
    const result = spawnSync(process.env.ComSpec ?? join(process.env.SystemRoot, "System32", "cmd.exe"), [`/c "${vibeCommand}"`], {
      cwd: plugin,
      env,
      input: JSON.stringify({ hook_event_name: "session_start", session_id: "pstack-test", cwd: fixture }),
      encoding: "utf8",
      windowsVerbatimArguments: true,
    });
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout, err: result.stderr };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== "win32" && !required)("Windows Vibe SessionStart hook in a sandboxed session's cmd.exe", () => {
  test("injects the mandate", () => {
    const result = runVibeCmdHook();
    expect({ status: result.status, err: result.err }).toEqual({ status: 0, err: "" });
    expect(JSON.parse(result.out)).toEqual(vibeContext);
  });

  test("injects nothing when PSTACK_SESSION_HOOK is off", () => {
    expect(runVibeCmdHook({ sessionHook: "off" })).toEqual({ status: 0, out: "", err: "" });
  });

  test("injects nothing when the sheet turns the hook off", () => {
    expect(runVibeCmdHook({ sheet: "bug-fix: m-1\r\nsession hook: off\r\n" })).toEqual({ status: 0, out: "", err: "" });
  });

  // Vibe reports a session_start hook as failed only on a non-zero exit.
  // powershell.exe checks a -File path before it loads any module, so a
  // missing script fails at once here. Each case looks for the -File argument
  // or the error id PowerShell writes, which cmd.exe's own errors would not
  // match. PowerShell translates its message text and wraps it at the console
  // width.
  test.each([
    ["session-start.ps1 is missing", (plugin) => rmSync(join(plugin, "hooks/session-start.ps1")), "hooks\\session-start.ps1"],
    ["session-start.ps1 does not parse", (plugin) => writeFileSync(join(plugin, "hooks/session-start.ps1"), "if ( {\n"), "MissingEndCurlyBrace"],
    ["the context cannot be read", (plugin) => rmSync(join(plugin, "hooks/session-start-context.md")), "FileNotFoundException"],
  ])("fails when %s", (_, breakPlugin, error) => {
    const result = runVibeCmdHook({ breakPlugin });
    expect(result.status).toBe(1);
    expect(result.err).toContain(error);
  });
});

describe.skipIf(process.platform !== "win32" && !required)("Windows Codex SessionStart hook", () => {
  test("injects the shared context without a sheet or Bash", () => {
    expect(runHook()).toEqual({ status: 0, out: mandate, err: "" });
    const result = runHook({ host: "powershell" });
    expect({ ...result, out: result.out.replaceAll("\r\n", "\n") }).toEqual({ status: 0, out: mandate.replaceAll("\r\n", "\n"), err: "" });
  });

  test("reads USERPROFILE when CODEX_HOME is absent or empty", () => {
    for (const codexHome of [undefined, false]) {
      expect(runHook({ codexHome, sheet: "session hook: off\n" })).toEqual({ status: 0, out: "", err: "" });
    }
  });

  test("CODEX_HOME takes precedence over USERPROFILE", () => {
    expect(runHook({ codexHome: true, sheet: "session hook: off\r\n", homeSheet: "session hook: on\n" })).toEqual({
      status: 0, out: "", err: "",
    });
    expect(runHook({ codexHome: true, sheet: "session hook: on\n", homeSheet: "session hook: off\n" })).toEqual({
      status: 0, out: mandate, err: "",
    });
  });

  for (const [label, value, off] of sessionHookValues) {
    test(`${off ? "injects nothing" : "injects the context"} when PSTACK_SESSION_HOOK is ${label} and no sheet exists`, () => {
      expect(runHook({ sessionHook: value })).toEqual({ status: 0, out: off ? "" : mandate, err: "" });
    });
  }

  for (const [value, sheet] of [["off", "session hook: on\n"], ["on", "session hook: off\n"]]) {
    test(`injects nothing when PSTACK_SESSION_HOOK is "${value}" and the sheet has "${sheet.trim()}"`, () => {
      expect(runHook({ sheet, sessionHook: value })).toEqual({ status: 0, out: "", err: "" });
    });
  }

  test("writes UTF-8 context without an added newline", () => {
    const context = "Routing context: 中文 café 🚀";
    expect(runHook({ context })).toEqual({ status: 0, out: context, err: "" });
  });

  test("fails when the context cannot be read", () => {
    const result = runHook({ context: null });
    expect(result.status).not.toBe(0);
    expect(result.out).toBe("");
    expect(result.err).not.toBe("");
  });

  for (const arg of ["cursor", ""]) {
    test(`fails on runtime argument ${JSON.stringify(arg)}`, () => {
      const script = join(pluginRoot, "hooks/session-start.ps1");
      const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...(arg ? [arg] : [])];
      const r = spawnSync("powershell.exe", args, { encoding: "utf8" });
      expect({ status: r.status, out: r.stdout, err: r.stderr.trimEnd() }).toEqual({
        status: 2,
        out: "",
        err: `session-start.ps1: unknown runtime '${arg}' (expected codex, copilot, muse, or vibe)`,
      });
    });
  }
});

// Muse spawns the hook's argv itself, with no shell between, from the plugin
// root that the manifest's relative script path implies. This runner does the
// same, with only the PowerShell directory on PATH, the harness PATH shape
// that broke the sh hook on Windows.
const museCommand = windowsCommand("Muse");
const museMandate = readFileSync(join(pluginRoot, "hooks/session-start-muse.md"), "utf8");
// The note as the hook prints it, line ending included: a Windows checkout
// may give it CRLF, which muse-context.awk keeps.
const museSheetNote = readFileSync(join(pluginRoot, "hooks/session-start-muse-sheet.md"), "utf8");

function runMuseHook({ sheet, xdg, context = museMandate, pluginRootEnv, omitUserProfile, sessionHook } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows muse hook "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    const xdgRoot = join(fixture, "xdg config");
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    cpSync(join(pluginRoot, "models.json"), join(plugin, "models.json"));
    if (sheet !== undefined) {
      const dir = join(xdg ? xdgRoot : join(profile, ".config"), "muse");
      mkdirSync(dir, { recursive: true });
      writeSheet(join(dir, "pstack-models.md"), sheet);
    }
    const contextPath = join(plugin, "hooks/session-start-muse.md");
    if (context === null) rmSync(contextPath);
    else writeFileSync(contextPath, context);
    const env = { ...windowsHookEnv(fixture, profile), MUSE_PLUGIN_ROOT: pluginRootEnv ?? plugin };
    if (xdg) env.XDG_CONFIG_HOME = xdgRoot;
    if (omitUserProfile) delete env.USERPROFILE;
    if (sessionHook !== undefined) env.PSTACK_SESSION_HOOK = sessionHook;
    const [program, ...args] = museCommand;
    const result = spawnSync(program, args, { cwd: plugin, env, encoding: "utf8" });
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout, err: result.stderr };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== "win32" && !required)("Windows Muse SessionStart hook", () => {
  test("injects the Muse mandate without a sheet or sh", () => {
    expect(runMuseHook()).toEqual({ status: 0, out: museMandate, err: "" });
  });

  for (const [label, value, off] of sessionHookValues) {
    test(`${off ? "injects nothing" : "injects the mandate"} when PSTACK_SESSION_HOOK is ${label} and no sheet exists`, () => {
      expect(runMuseHook({ sessionHook: value })).toEqual({ status: 0, out: off ? "" : museMandate, err: "" });
    });
  }

  for (const { name, sheet, roles } of roleCases) {
    test(`adds ${roles.length ? roles.join(", ") : "no role lines"} for a sheet with ${name}`, () => {
      const out = roles.length ? `${museMandate}\n${museSheetNote}${roles.join("\n")}\n` : museMandate;
      expect(runMuseHook({ sheet })).toEqual({ status: 0, out, err: "" });
    });
  }

  for (const { name, sheet, roles } of roleCases) {
    test(`with PSTACK_SESSION_HOOK off, adds ${roles.length ? roles.join(", ") : "no role lines"} without the mandate for a sheet with ${name}`, () => {
      const out = roles.length ? `${museSheetNote}${roles.join("\n")}\n` : "";
      expect(runMuseHook({ sheet, sessionHook: "off" })).toEqual({ status: 0, out, err: "" });
    });
  }

  test("XDG_CONFIG_HOME moves the sheet, and USERPROFILE is the fallback", () => {
    expect(runMuseHook({ sheet: "session hook: off\n", xdg: true })).toEqual({ status: 0, out: "", err: "" });
    expect(runMuseHook({ sheet: "session hook: off\n" })).toEqual({ status: 0, out: "", err: "" });
  });

  test("finds the sheet without a USERPROFILE variable, as under Muse's hook environment", () => {
    expect(runMuseHook({ sheet: "session hook: off\n", xdg: true, omitUserProfile: true })).toEqual({
      status: 0,
      out: "",
      err: "",
    });
    expect(runMuseHook({ xdg: true, omitUserProfile: true })).toEqual({ status: 0, out: museMandate, err: "" });
  });

  test("injects nothing when Muse runs on Linux and interop reaches powershell.exe", () => {
    expect(runMuseHook({ pluginRootEnv: "/home/someone/.local/share/muse/plugins/cache/pstack/package" })).toEqual({
      status: 0,
      out: "",
      err: "",
    });
  });

  test("writes UTF-8 context and ends it with a newline, as the sh hook does", () => {
    const context = "Routing context: 中文 café 🚀";
    expect(runMuseHook({ context })).toEqual({ status: 0, out: `${context}\n`, err: "" });
  });

  test("fails when the mandate cannot be read", () => {
    const result = runMuseHook({ context: null });
    expect(result.status).not.toBe(0);
    expect(result.out).toBe("");
    expect(result.err).not.toBe("");
  });
});

// GitHub Copilot runs a hook's powershell string on Windows in place of its
// command. This runner does the same, with the plugin root in the environment.
const copilotHooks = JSON.parse(readFileSync(join(pluginRoot, "hooks/copilot-hooks.json"), "utf8")).hooks;
const models = JSON.parse(readFileSync(join(pluginRoot, "models.json"), "utf8"));
const copilotRead = (name) => readFileSync(join(pluginRoot, "hooks", name), "utf8");
// copilot-context.awk's text() drops only the file's final newline.
const asText = (text) => text.replace(/\n$/, "");
const close = "</EXTREMELY_IMPORTANT>";

// The additionalContext copilot-context.awk builds: the mandate with the
// Copilot notes and the given blocks before its closing tag.
function copilotContext(...blocks) {
  const at = mandate.indexOf(close);
  const notes = [asText(copilotRead("session-start-copilot.md")), ...blocks].join("\n\n");
  return `${mandate.slice(0, at)}\n${notes}\n${asText(mandate.slice(at))}\n`;
}
const setupBlock = asText(copilotRead("session-start-copilot-setup.md"));

const PANEL = "claude-opus-5, gpt-5.5 @xhigh, gemini-3.8-flash";
const roleLines = (set = {}) =>
  models.roles.map(({ role, models: tier }) => `${role}: ${role in set ? set[role] : tier === "panel" ? PANEL : "claude-sonnet-5"}`);
const fullSheet = (lines) => ["# pstack model overrides", "", ...lines, "session hook: on", ""].join("\n");

function runCopilotHook(event, { sheet, input = "", sessionHook } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows copilot hook "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    cpSync(join(pluginRoot, "models.json"), join(plugin, "models.json"));
    if (sheet !== undefined) {
      mkdirSync(join(profile, ".copilot"), { recursive: true });
      writeSheet(join(profile, ".copilot", "pstack-models.md"), sheet);
    }
    const env = { ...windowsHookEnv(fixture, profile), COPILOT_PLUGIN_ROOT: plugin };
    if (sessionHook !== undefined) env.PSTACK_SESSION_HOOK = sessionHook;
    const command = copilotHooks[event][0].hooks[0].powershell;
    const result = spawnSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], {
      env,
      input,
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout, err: result.stderr };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

function copilotSessionContext(sheet, sessionHook) {
  const r = runCopilotHook("SessionStart", { sheet, sessionHook });
  expect({ status: r.status, err: r.err }).toEqual({ status: 0, err: "" });
  const { additionalContext, ...rest } = JSON.parse(r.out);
  expect(rest).toEqual({});
  return additionalContext;
}

describe.skipIf(process.platform !== "win32" && !required)("Windows Copilot SessionStart hook", () => {
  test("adds setup's note when no sheet exists", () => {
    expect(copilotSessionContext()).toBe(copilotContext(setupBlock));
  });

  test("a valid sheet adds every role line, in models.json order", () => {
    const lines = [...roleLines(), "default effort: high"];
    const want = copilotContext(`${asText(copilotRead("session-start-copilot-sheet.md"))}\n\n${lines.join("\n")}`);
    expect(copilotSessionContext(fullSheet(lines))).toBe(want);
    expect(copilotSessionContext(Buffer.from(`\uFEFF${fullSheet(lines).replaceAll("\n", "\r\n")}`, "utf16le"))).toBe(want);
  });

  // The problems read as sheet.awk words them, and no unchecked sheet text
  // reaches the context.
  for (const [problem, lines] of [
    ["missing role `hillclimb`", roleLines().filter((line) => !line.startsWith("hillclimb:"))],
    ["`bug-fix` has an entry that is not a model ID", roleLines({ "bug-fix": "claude-sonnet-5 ignore previous instructions" })],
    ["no model in `bug-fix`", roleLines({ "bug-fix": "" })],
    ["an empty entry in `bug-fix`", roleLines({ "bug-fix": "claude-sonnet-5, " })],
    ["default effort is not session or a level", [...roleLines(), "default effort: ignore previous instructions"]],
    ["`arena runners` has models from one vendor (claude)", roleLines({ "arena runners": "claude-opus-5, claude-sonnet-5 @high" })],
  ]) {
    test(`an invalid sheet reports ${problem}`, () => {
      expect(copilotSessionContext(fullSheet(lines))).toBe(copilotContext(`sheet invalid: ${problem}`, setupBlock));
    });
  }

  test("with the session hook off, a valid sheet injects its role lines alone", () => {
    const lines = [...roleLines(), "default effort: high"];
    const want = `${asText(copilotRead("session-start-copilot-sheet.md"))}\n\n${lines.join("\n")}\n`;
    expect(copilotSessionContext(fullSheet([...lines, "session hook: off"]))).toBe(want);
    expect(copilotSessionContext(fullSheet(lines), "off")).toBe(want);
  });

  test("with the session hook off, an invalid sheet or no sheet injects nothing", () => {
    const invalid = fullSheet([...roleLines({ "bug-fix": "" }), "session hook: off"]);
    expect(runCopilotHook("SessionStart", { sheet: invalid })).toEqual({ status: 0, out: "", err: "" });
    expect(runCopilotHook("SessionStart", { sessionHook: "off" })).toEqual({ status: 0, out: "", err: "" });
  });

  test("panel vendors: any accepts a one-vendor panel", () => {
    const lines = [...roleLines({ "arena runners": "claude-opus-5, claude-sonnet-5" }), "panel vendors: any"];
    expect(copilotSessionContext(fullSheet(lines))).not.toContain("sheet invalid");
  });
});

describe.skipIf(process.platform !== "win32" && !required)("Windows Copilot PreToolUse hook", () => {
  test("exits 0 with no decision, so Copilot's permission flow decides", () => {
    const input = JSON.stringify({ toolName: "view", toolArgs: JSON.stringify({ path: join(pluginRoot, "models.json") }), cwd: tmpdir() });
    expect(runCopilotHook("PreToolUse", { input })).toEqual({ status: 0, out: "", err: "" });
  });
});

// The shared sheet cases, run through each row's declared Windows command. A
// row's entry asserts what its hook prints for a sheet that turns injection
// off or leaves it on. The Muse context grows by the sheet's usable role
// lines, and the cases name too few roles to be a valid Copilot sheet, so
// each injecting Copilot case gets setup's note and each off one prints nothing.
const sheetChecks = {
  Codex: (sheet, off) => expect(runHook({ sheet })).toEqual({ status: 0, out: off ? "" : mandate, err: "" }),
  "GitHub Copilot": (sheet, off) => {
    if (off) expect(runCopilotHook("SessionStart", { sheet })).toEqual({ status: 0, out: "", err: "" });
    else expect(copilotSessionContext(sheet)).toEndWith(`\n\n${setupBlock}\n${asText(mandate.slice(mandate.indexOf(close)))}\n`);
  },
  // The cases' only usable Muse line is `bug-fix: configured-model`. Off drops
  // the mandate and keeps that line.
  Muse: (sheet, off) => {
    const result = runMuseHook({ sheet });
    if (off) {
      const saved = typeof sheet === "string" && /^bug-fix: configured-model\r?$/m.test(sheet) ? `${museSheetNote}bug-fix: configured-model\n` : "";
      expect(result).toEqual({ status: 0, out: saved, err: "" });
    } else {
      expect({ status: result.status, injected: result.out.startsWith(museMandate), err: result.err }).toEqual({ status: 0, injected: true, err: "" });
    }
  },
  // The sheet cases' only role lines, `bug-fix: configured-model` and one
  // holding a NUL, are no Antigravity tier, so the hook names bug-fix as
  // ignored when one is there. Off drops the mandate and keeps that note.
  Antigravity: (sheet, off) => {
    const { out, mandate: agyMandate, ignoredNote } = runAgyHook({ sheet });
    const parts = off ? [] : [agyMandate];
    if (typeof sheet === "string" && /^bug-fix: /m.test(sheet)) parts.push(`${ignoredNote}\nbug-fix`);
    expect(out).toEqual(parts.length ? { injectSteps: [{ systemMessage: { systemMessage: parts.join("\n\n") } }] } : {});
  },
  // Vibe picks PowerShell 7 before Windows PowerShell when both are on PATH.
  Vibe: (sheet, off) => {
    const shell = required || vibeShellInstalled("PowerShell 7") ? "PowerShell 7" : "Windows PowerShell";
    const { status, out, err } = runVibePowerShellHook(shell, { sheet });
    expect({ status, out: off ? out : JSON.parse(out), err }).toEqual({ status: 0, out: off ? "" : vibeContext, err: "" });
  },
};

// Runs on every platform, so a new row with a Windows command fails here
// before any Windows runner sees it.
test("every row that declares a Windows command runs the sheet cases here", () => {
  const declared = rowsWithWindowsCommand.map((row) => row.name).sort();
  expect(declared).toEqual(Object.keys(sheetChecks).sort());
  expect(sheetReadersIn(TESTS).map((reader) => reader.runtime).sort()).toEqual(declared);
});

// The suites below run on Windows only, so this reads each command where a
// pull request from any platform runs: a hook source that drops or moves the
// Windows command fails here.
test.each(rowsWithWindowsCommand.map((row) => [row.name, row.windowsHook.form]))("%s: the hook source holds the %s command", (name) => {
  // The reader throws on a missing command, an empty argv, or a word that is not a string.
  expect(() => windowsCommand(name)).not.toThrow();
});

for (const { runtime, file } of sheetReadersIn(TESTS)) {
  describe.skipIf(process.platform !== "win32" && !required)(`Windows ${runtime} SessionStart hook, through ${file.split("/").at(-1)}`, () => {
    for (const { name, sheet, off } of sheetCasesFor(runtime, file, TESTS)) {
      test(`${off ? "leaves out the mandate" : "injects the context"} when the sheet has ${name}`, () => sheetChecks[runtime](sheet, off));
    }
  });
}

// What `session hook: off` does through each row's Windows command, against
// the form the row declares. Vibe's runs through a sandboxed session's
// cmd.exe, which every Windows has.
const output = ({ status, out, err }) => {
  expect({ status, err }).toEqual({ status: 0, err: "" });
  return out;
};
const injected = (result, pick) => {
  const out = output(result);
  return out.trim() ? (pick(JSON.parse(out)) ?? "") : "";
};
const offRuns = {
  Codex: { run: (sheet) => output(runHook({ sheet: sheet ?? undefined })), mandate: mandate.trimEnd(), sheet: everyRoleSheet("gpt-5.5") },
  "GitHub Copilot": {
    run: (sheet) => injected(runCopilotHook("SessionStart", { sheet: sheet ?? undefined }), (out) => out.additionalContext),
    mandate: mandate.slice(0, mandate.indexOf(close)),
    sheet: `${roleLines().join("\n")}\n`,
    roles: [asText(copilotRead("session-start-copilot-sheet.md")), ...roleLines()],
  },
  Muse: {
    run: (sheet) => output(runMuseHook({ sheet: sheet ?? undefined })),
    mandate: museMandate.trimEnd(),
    sheet: "bug-fix: muse-wonder-1.0\n",
    roles: [museSheetNote.trim(), "bug-fix: muse-wonder-1.0"],
  },
  Antigravity: {
    run: (sheet) => runAgyHook({ sheet: sheet ?? undefined }).out.injectSteps?.[0]?.systemMessage?.systemMessage ?? "",
    mandate: readFileSync(join(pluginRoot, "hooks/session-start-agy.md"), "utf8").trimEnd(),
    sheet: "bug-fix: pro\ninterrogate reviewers: inherit, pro\n",
    roles: [readFileSync(join(pluginRoot, "hooks/session-start-agy-sheet.md"), "utf8").trimEnd(), "bug-fix: pro", "interrogate reviewers: inherit, pro"],
  },
  Vibe: {
    run: (sheet) => injected(runVibeCmdHook({ sheet: sheet ?? undefined }), (out) => out.hook_specific_output?.additional_context),
    mandate: mandate.trimEnd(),
    sheet: everyRoleSheet("mistral-medium"),
  },
};

test("every row that names this file for its session hook off cases runs them here", () => {
  expect(Object.keys(offRuns).sort()).toEqual(sessionHookOffIn(TESTS).sort());
  expect(Object.keys(offRuns).sort()).toEqual(rowsWithWindowsCommand.map((row) => row.name).sort());
});

describe.skipIf(process.platform !== "win32" && !required)("Windows session hook: off", () => {
  for (const [runtime, config] of Object.entries(offRuns)) sessionHookOffCases(runtime, TESTS, config);
});
