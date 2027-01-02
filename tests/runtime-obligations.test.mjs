// Each row of tools/runtimes.mjs, and Claude Code beside them, declares how
// its session hook runs on Windows, which shipped files read the model sheet,
// where reflect copies a skill, what `session hook: off` does, and whether a
// session can wake itself after the turn ends.
// `bun tools/generate.mjs --check` runs obligationFaults over every row. These tests
// show the tree passes it, that it fails each way a row can leave a field out
// or declare what the tree does not carry, that every file reading the sheet
// is a declared reader whose test file runs the shared sheet cases, and that
// every file a row names for its session hook off cases runs them.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_CODE } from "../tools/harnesses/claude.mjs";
import { obligationFaults, SESSION_HOOK_OFF_FORMS, WAKE_UP_ANSWERS, WINDOWS_HOOK_FORMS } from "../tools/harnesses/obligations.mjs";
import { declaredUnknowns, OBLIGED, registryFaults, RUNTIMES, runtimeById } from "../tools/runtimes.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const PLUGIN = "plugins/pstack";
const SHEET = "pstack-models.md";

// The tree as obligationFaults reads it. `over` replaces a file's text, or
// removes the file when its value is null.
const tree = (over = {}) => ({
  read: (file) => (file in over ? over[file] : readFileSync(join(root, file), "utf8")),
  exists: (file) => (file in over ? over[file] !== null : existsSync(join(root, file))),
});
const row = (name) => OBLIGED.find((subject) => subject.name === name);
const faultsOf = (name, change = {}, over = {}) => obligationFaults({ ...row(name), ...change }, tree(over));
const edited = (file, edit) => ({ [file]: edit(readFileSync(join(root, file), "utf8")) });

describe("declared obligations", () => {
  test("Claude Code is declared beside the rows, and is not one of them", () => {
    expect(OBLIGED[0]).toBe(CLAUDE_CODE);
    expect(OBLIGED.slice(1)).toEqual(RUNTIMES);
    expect(RUNTIMES.map((runtime) => runtime.name)).not.toContain("Claude Code");
  });

  test.each(OBLIGED.map((subject) => [subject.name]))("%s declares all five, and the tree carries what it declares", (name) => {
    expect(faultsOf(name)).toEqual([]);
  });

  test.each(OBLIGED.flatMap((subject) => ["id", "install", "windowsHook", "sheetReaders", "reflect", "sessionHookOff", "wakeUp"].map((field) => [subject.name, field])))(
    "%s fails the check without %s",
    (name, field) => {
      const faults = faultsOf(name, { [field]: undefined });
      expect(faults).toHaveLength(1);
      expect(faults[0]).toStartWith(`${name}: ${field} must `);
    },
  );

  test("registry links every runtime id uniquely and covers every installer profile", () => {
    expect(registryFaults()).toEqual([]);
    for (const subject of OBLIGED) expect(runtimeById(subject.id)).toBe(subject);
    expect(registryFaults([OBLIGED[0], { ...OBLIGED[1], id: OBLIGED[0].id }], [])).toEqual([
      `duplicate runtime id "${OBLIGED[0].id}"`,
    ]);
    expect(registryFaults(OBLIGED, [{ id: "orphan" }])).toEqual([
      'installer profile "orphan" is not linked by any runtime row in tools/runtimes.mjs',
    ]);
    expect(faultsOf("Codex", { install: "missing-profile" })).toEqual([
      'Codex: install must name a profile id in installer/lib/harnesses.mjs (got "missing-profile")',
    ]);
  });

  // A fact nothing in this repository establishes is declared unknown, and
  // generate.mjs --check prints each one. Adding one is a decision: it lands
  // here by name.
  test("fails when a wakeUp entry is missing condition or evidence on a stampWakeUp runtime", () => {
    const codex = row("Codex");
    const stripped = codex.wakeUp.map((entry, i) => (i === 0 ? { when: entry.when, answer: entry.answer } : entry));
    expect(faultsOf("Codex", { wakeUp: stripped })).toEqual([
      `Codex: wakeUp (${codex.wakeUp[0].when}) must declare condition and evidence when stampWakeUp is enabled`,
    ]);
  });

  test("stamped wake-up verdicts must match the declared conditions", () => {
    const codex = row("Codex");
    const wakeUp = codex.wakeUp.map((entry, i) => i === 0 ? { ...entry, condition: "a changed condition" } : entry);
    expect(faultsOf("Codex", { wakeUp })).toEqual([
      expect.stringContaining("Wake-up verdicts are stale"),
    ]);
  });

  test("the unknowns are the ones listed here", () => {
    expect(declaredUnknowns().map((line) => line.split(": ").slice(0, 2).join(": "))).toEqual([
      "Muse: reflect",
      "Muse: wakeUp",
      "Antigravity: reflect",
      "Antigravity: wakeUp",
      "Kimi Code CLI: reflect",
      "Kimi Code CLI: wakeUp",
      "DeepSeek Harness: wakeUp",
      "OpenCode 2: wakeUp",
      "Vibe: reflect",
      "pigo: windowsHook",
      "pigo: reflect",
    ]);
    expect(declaredUnknowns().filter((line) => line.split(": ").slice(2).join(": ").trim() === "")).toEqual([]);
  });
});

describe("a declared Windows hook form the hook source lacks", () => {
  const codexHooks = `${PLUGIN}/hooks/codex-hooks.json`;
  const copilotHooks = `${PLUGIN}/hooks/copilot-hooks.json`;
  const museManifest = `${PLUGIN}/.muse-plugin/plugin.json`;
  const agyHooks = `${PLUGIN}/hooks.json`;
  const vibeHooks = `${PLUGIN}/vibe/ai.mistral.vibe/hooks.toml`;
  const claudeHooks = `${PLUGIN}/hooks/hooks.json`;
  const pigoHooks = `${PLUGIN}/hooks/pigo-hooks.json`;
  const withoutField = (field) => (text) => JSON.stringify(JSON.parse(text), (key, value) => (key === field ? undefined : value));

  test.each([
    ["Codex", "commandWindows", edited(codexHooks, withoutField("commandWindows")), /^Codex: windowsHook declares "commandWindows", but .*codex-hooks\.json has no commandWindows for: /],
    ["GitHub Copilot", "powershell", edited(copilotHooks, withoutField("powershell")), /^GitHub Copilot: windowsHook declares "powershell", but .*copilot-hooks\.json has no powershell for: /],
    [
      "Muse",
      "powershell-argv",
      edited(museManifest, (text) => {
        const manifest = JSON.parse(text);
        manifest.capabilities.hooks = manifest.capabilities.hooks.filter((hook) => !/^powershell/i.test(hook.command[0]));
        return JSON.stringify(manifest);
      }),
      /^Muse: windowsHook declares "powershell-argv", but .*plugin\.json has no hook whose argv starts powershell\.exe$/,
    ],
    [
      "Antigravity",
      "polyglot",
      edited(agyHooks, (text) => text.replace(/ # 2>NUL \|\| [^"]*/, "")),
      /^Antigravity: windowsHook declares "polyglot", but .*hooks\.json has no cmd\.exe half after "# 2>NUL \|\|" in: /,
    ],
    [
      "Vibe",
      "powershell-polyglot",
      edited(vibeHooks, (text) => text.replace(/^command = .*$/m, () => `command = 'sh "$PLUGIN_ROOT/hooks/session-start.sh" vibe'`)),
      /^Vibe: windowsHook declares "powershell-polyglot", but .*hooks\.toml has no PowerShell half free of sh expansions and cmd\.exe operators that exits before the sh half, then a cmd\.exe half after "# >NUL 2>NUL &", in: sh /,
    ],
    ...["Claude Code", "MiniMax Code"].map((name) => [
      name,
      "powershell-sh-polyglot",
      edited(claudeHooks, (text) => text.replace(/"command": "[^\n]*",/, () => '"command": "sh \\"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh\\" claude",')),
      new RegExp(`^${name}: windowsHook declares "powershell-sh-polyglot", but .*hooks/hooks\\.json has no PowerShell half free of sh expansions that exits before the sh half in: sh `),
    ]),
  ])("%s declares %s and fails when its hooks file drops it", (name, form, over, fault) => {
    expect(row(name).windowsHook.form).toBe(form);
    const faults = faultsOf(name, {}, over);
    expect(faults.length).toBeGreaterThan(0);
    for (const line of faults) expect(line).toMatch(fault);
  });

  // sh reads Vibe's PowerShell half inside double quotes, where it still
  // expands `$(`, backticks, and `${`.
  test.each(["$(whoami)", "`whoami`", "${HOME}"])("Vibe fails a PowerShell half holding %s", (text) => {
    const over = edited(vibeHooks, (source) => source.replace("session-start.ps1 vibe", () => `session-start.ps1 vibe ${text}`));
    expect(faultsOf("Vibe", {}, over)).toEqual([expect.stringMatching(/hooks\.toml has no PowerShell half .*that exits before the sh half, .* in: set pstack /)]);
  });

  // sh reads Claude Code's PowerShell half inside double quotes too.
  test.each(["$(whoami)", "`whoami`", "${HOME}"])("Claude Code fails a PowerShell half holding %s", (text) => {
    const over = edited(claudeHooks, (source) => source.replace("session-start.ps1 claude", () => `session-start.ps1 claude ${JSON.stringify(text).slice(1, -1)}`));
    expect(faultsOf("Claude Code", {}, over)).toEqual([expect.stringMatching(/hooks\.json has no PowerShell half .*that exits before the sh half in: set pstack /)]);
  });

  // cmd.exe reads Vibe's PowerShell half outside any quote, where it acts on
  // these characters before its own half runs.
  test.each(["&", "|", "<", ">", "^", "%"])("Vibe fails a PowerShell half holding %s", (text) => {
    const over = edited(vibeHooks, (source) => source.replace("session-start.ps1 vibe ;", () => `session-start.ps1 vibe ${text} ;`));
    expect(faultsOf("Vibe", {}, over)).toEqual([expect.stringMatching(/hooks\.toml has no PowerShell half .* in: set pstack /)]);
  });

  // The command before #648 had no cmd.exe half, and an unpaired quote in the
  // sh half would leave cmd.exe inside a string at the `&`.
  test.each([
    ["no cmd.exe half", (source) => source.replace(/ # >NUL 2>NUL & [^']*/, "")],
    ["an sh half with an unpaired quote", (source) => source.replace("vibe # >NUL", () => 'vibe" # >NUL')],
  ])("Vibe fails a command with %s", (_, edit) => {
    const over = edited(vibeHooks, edit);
    expect(over[vibeHooks]).not.toBe(readFileSync(join(root, vibeHooks), "utf8"));
    expect(faultsOf("Vibe", {}, over)).toEqual([expect.stringMatching(/hooks\.toml has no PowerShell half .* in: set pstack /)]);
  });

  // The form check passes an argv that starts powershell.exe; the command
  // reader the Windows hook tests share is what fails an empty word in it.
  test("fails a SessionStart command with an empty word, which the form check alone passes", () => {
    const over = edited(museManifest, (text) => {
      const manifest = JSON.parse(text);
      const hook = manifest.capabilities.hooks.find((each) => /^powershell/i.test(each.command[0]));
      hook.command = [hook.command[0], ""];
      return JSON.stringify(manifest);
    });
    expect(faultsOf("Muse", {}, over)).toEqual([`Muse: windowsHook declares "powershell-argv", but ${museManifest} has no SessionStart command for the "powershell-argv" form`]);
  });

  test("every form that reads a hooks file has a case above, or is covered below", () => {
    expect(Object.keys(WINDOWS_HOOK_FORMS).sort()).toEqual(["commandWindows", "module", "none", "polyglot", "powershell", "powershell-argv", "powershell-polyglot", "powershell-sh-polyglot", "unknown"]);
  });

  test.each([
    ["a form that is not one of the known forms", "Codex", { form: "bash" }, {}, /^Codex: windowsHook must declare a form, one of /],
    ["a form the row's hooks file was never given", "Vibe", { form: "commandWindows", file: "hooks/hooks.json" }, {}, /^Vibe: windowsHook declares "commandWindows", but .*hooks\.json has no commandWindows for: /],
    ["a hook source that does not exist", "Pi", { form: "module", file: "pi/gone.ts" }, {}, /^Pi: windowsHook names .*pi\/gone\.ts, which does not exist$/],
    ["a module form on a file that is not JavaScript or TypeScript", "Pi", { form: "module", file: "hooks/session-start.sh" }, {}, /is not a JavaScript or TypeScript module$/],
    ["a hooks file other than the one the row's manifest names", "Codex", { form: "unknown", file: "hooks/hooks.json", why: "x" }, {}, /^Codex: windowsHook names hooks\/hooks\.json, not a hook source of Codex \(hooks\/codex-hooks\.json\)$/],
    ["a module the runtime does not load", "Muse", { form: "module", file: "pi/index.ts" }, {}, /^Muse: windowsHook names pi\/index\.ts, not a hook source of Muse \(\.muse-plugin\/plugin\.json\)$/],
    ["a module another runtime loads", "OMP", { form: "module", file: "opencode/index.js" }, {}, /^OMP: windowsHook names opencode\/index\.js, not a hook source of OMP \(omp\/index\.mjs\)$/],
    ["no hook, where the manifest carries one", "Muse", { form: "none", why: "x" }, {}, /^Muse: windowsHook declares "none", but Muse loads a hook from \.muse-plugin\/plugin\.json$/],
    ["no hook, where the runtime loads a hooks file by its place", "Antigravity", { form: "none", why: "x" }, {}, /^Antigravity: windowsHook declares "none", but Antigravity loads a hook from hooks\.json$/],
    ["no hook, where Claude Code loads one", "Claude Code", { form: "none", why: "x" }, {}, /^Claude Code: windowsHook declares "none", but Claude Code loads a hook from hooks\/hooks\.json$/],
    ["no hook, without the reason", "Kimi Code CLI", { form: "none" }, {}, /^Kimi Code CLI: windowsHook form "none" needs a why$/],
    ["no hook, yet a hooks file", "Kimi Code CLI", { form: "none", why: "x", file: "hooks/hooks.json" }, {}, /form "none" names no file, since there is no hook$/],
    ["unknown, without the reason", "Vibe", { form: "unknown", file: "vibe/ai.mistral.vibe/hooks.toml" }, {}, /^Vibe: windowsHook form "unknown" needs a why$/],
    ["a form that needs a file, without one", "OMP", { form: "module" }, {}, /^OMP: windowsHook form "module" needs the file that holds the hook$/],
  ])("fails %s", (_, name, windowsHook, over, fault) => {
    const faults = faultsOf(name, { windowsHook }, over);
    expect(faults.filter((line) => fault.test(line))).toHaveLength(1);
  });

  // The hook source comes from the manifest where it names one, so a
  // declaration that still names the old file fails once the manifest moves.
  test("fails a module once the manifest loads another file", () => {
    const over = edited("package.json", (text) => {
      const manifest = JSON.parse(text);
      manifest.pi.extensions = ["./plugins/pstack/pi/other.ts"];
      return JSON.stringify(manifest);
    });
    expect(faultsOf("Pi", {}, over)).toEqual(["Pi: windowsHook names pi/index.ts, not a hook source of Pi (pi/other.ts)"]);
  });

  test("fails a row that names no hook source", () => {
    expect(faultsOf("OMP", { hookSources: undefined })).toEqual(["OMP: hookSources must list the files OMP loads a hook from, or [] for none"]);
  });

  // An unknown stays honest: once the hooks file gains a Windows form, the
  // row has to declare it.
  test("fails an unknown whose hooks file has since gained a Windows form", () => {
    const forms = [(text) => text.replace('"command":', '"commandWindows": "powershell -File x.ps1", "command":'), (text) => text.replace("session-start.sh'", "session-start.ps1'")];
    for (const form of forms) {
      const over = edited(pigoHooks, form);
      expect(over[pigoHooks]).not.toBe(readFileSync(join(root, pigoHooks), "utf8"));
      expect(faultsOf("pigo", {}, over)).toEqual([
        `pigo: windowsHook declares "unknown", but ${pigoHooks} carries a Windows form, so its Windows hook is no longer unknown`,
      ]);
    }
  });
});

describe("a declared sheet reader or reflect folder the tree does not carry", () => {
  const sh = `${PLUGIN}/hooks/session-start.sh`;
  const helper = `${PLUGIN}/skills/setup-pstack/scripts/read-sheet.sh`;
  const cases = "tests/session-hook.test.mjs";

  test.each([
    ["an empty reader list", [], /sheetReaders must list each file that reads pstack-models\.md, or give \{ none: <why> \}$/],
    ["no readers, without the reason", { none: " " }, /sheetReaders must list each file/],
    ["a reader file that does not exist", [{ file: `${PLUGIN}/hooks/gone.sh`, cases }], /sheetReaders reader .*gone\.sh does not exist$/],
    ["a reader with neither cases nor an exemption", [{ file: sh }], /needs either cases, the test file that runs sheetCases against it, or an exempt reason$/],
    ["a reader with both cases and an exemption", [{ file: sh, cases, exempt: "x" }], /needs either cases, the test file that runs sheetCases against it, or an exempt reason$/],
    ["an exemption with no reason", [{ file: sh, exempt: " " }], /has an empty exempt reason$/],
    ["a cases file that does not exist", [{ file: sh, cases: "tests/gone.test.mjs" }], /names tests\/gone\.test\.mjs, which does not exist$/],
    ["a helper the reader never names", [{ file: sh, through: [`${PLUGIN}/hooks/pre-tool-use.awk`], cases }], /never names pre-tool-use\.awk$/],
    ["a helper that does not exist", [{ file: sh, through: [`${PLUGIN}/hooks/gone.awk`], cases }], /reads through .*gone\.awk, which does not exist$/],
  ])("fails %s", (_, sheetReaders, fault) => {
    const faults = faultsOf("Codex", { sheetReaders });
    expect(faults.filter((line) => fault.test(line))).toHaveLength(1);
    expect(faults.every((line) => line.startsWith("Codex: sheetReaders "))).toBe(true);
  });

  test("the declared helper is one the reader names", () => {
    expect(readFileSync(join(root, sh), "utf8")).toContain("read-sheet.sh");
    expect(existsSync(join(root, helper))).toBe(true);
  });

  test.each([
    ["both a folder and an unknown", { folder: "`.agents/skills/`", stated: "x `.agents/skills/`", unknown: "x" }, /^Codex: reflect must declare \{ folder, stated \}, or \{ unknown: <why> \}$/],
    ["an unknown with no reason", { unknown: " " }, /^Codex: reflect has an empty unknown reason$/],
    ["a folder with no words from the mapping", { folder: "`.agents/skills/`" }, /^Codex: reflect stated must quote the words of .*codex-tools\.md that name `\.agents\/skills\/`$/],
    ["words that do not name the folder", { folder: "`.codex/skills/`", stated: "the repository's `.agents/skills/<skill>/` for a project copy" }, /^Codex: reflect stated must quote the words of /],
    ["words the mapping does not say", { folder: "`.codex/skills/`", stated: "Codex loads `.codex/skills/` in the repository" }, /^Codex: reflect .*codex-tools\.md does not say "Codex loads `\.codex\/skills\/` in the repository"$/],
  ])("fails %s", (_, reflect, fault) => {
    expect(faultsOf("Codex", { reflect })).toEqual([expect.stringMatching(fault)]);
  });

  // Kimi's mapping names folders for project skills and has no reflect row,
  // so nothing there has looked at reflect. Its words do not make a folder.
  test("fails a folder taken from a mapping file with no reflect row", () => {
    const { tools } = row("Kimi Code CLI");
    const reflect = { folder: "`.kimi-code/skills/`", stated: "Kimi loads project skills from `.kimi-code/skills/` and `.agents/skills/`" };
    expect(faultsOf("Kimi Code CLI", { reflect })).toEqual([
      `Kimi Code CLI: reflect declares a folder, but ${tools} has no reflect row: declare { unknown: <why> } until it has one`,
    ]);
  });

  test("fails a folder its mapping file stops stating", () => {
    const { tools, reflect } = row("Pi");
    const faults = faultsOf("Pi", {}, edited(tools, (text) => text.replaceAll(reflect.folder, "`.agents/skills/<skill>/`")));
    expect(faults).toEqual([`Pi: reflect ${tools} does not say "${reflect.stated}"`]);
  });
});

describe("a declared session hook off form the tree does not carry", () => {
  const cases = "tests/session-hook-off.test.mjs";
  const windowsCases = "tests/session-hook-windows.test.mjs";

  test("the forms are the ones listed here", () => {
    expect(Object.keys(SESSION_HOOK_OFF_FORMS)).toEqual(["keeps-roles", "silent", "drops-mandate", "none"]);
  });

  test.each([
    ["a form that is not one of the known forms", "OMP", { form: "quiet", cases }, /^OMP: sessionHookOff must declare a form, one of keeps-roles, silent, drops-mandate, none$/],
    ["no hook, without the reason", "Kimi Code CLI", { form: "none" }, /^Kimi Code CLI: sessionHookOff form "none" needs a why$/],
    ["no hook, yet cases", "Kimi Code CLI", { form: "none", why: "x", cases }, /^Kimi Code CLI: sessionHookOff form "none" names no cases, since there is no hook to run$/],
    ["no hook, where the runtime has one", "Codex", { form: "none", why: "x" }, /^Codex: sessionHookOff declares "none", but windowsHook declares a "commandWindows" hook$/],
    ["a hook, where the runtime has none", "Grok Build", { form: "silent", cases }, /^Grok Build: sessionHookOff declares "silent", but windowsHook declares no hook$/],
    ["a form without cases", "OMP", { form: "drops-mandate" }, /^OMP: sessionHookOff form "drops-mandate" needs cases, the test file whose sessionHookOffCases call proves it$/],
    ["a Windows command without Windows cases", "Vibe", { form: "silent", cases }, /^Vibe: sessionHookOff needs windowsCases, since Windows runs its "powershell-polyglot" hook another way$/],
    ["Windows cases where Windows runs no command of its own", "pigo", { form: "silent", cases, windowsCases }, /^pigo: sessionHookOff names windowsCases, but windowsHook "unknown" gives Windows no command of its own$/],
    ["a cases file that does not exist", "Pi", { form: "keeps-roles", cases: "tests/gone.test.mjs" }, /^Pi: sessionHookOff names tests\/gone\.test\.mjs, which does not exist$/],
    ["an empty cases path", "OMP", { form: "drops-mandate", cases: "" }, /^OMP: sessionHookOff form "drops-mandate" needs cases, the test file whose sessionHookOffCases call proves it$/],
    ["Windows cases set to null", "Vibe", { form: "silent", cases, windowsCases: null }, /^Vibe: sessionHookOff needs windowsCases, since Windows runs its "powershell-polyglot" hook another way$/],
    ["one file as both cases and Windows cases", "Codex", { form: "silent", cases, windowsCases: cases }, /^Codex: sessionHookOff names one file as both cases and windowsCases, so one set of cases stands for two commands$/],
  ])("fails %s", (_, name, sessionHookOff, fault) => {
    expect(faultsOf(name, { sessionHookOff })).toEqual([expect.stringMatching(fault)]);
  });

  test("no hook is declared where windowsHook declares none, and only there", () => {
    const none = (field) => OBLIGED.filter((subject) => subject[field].form === "none").map((subject) => subject.name);
    expect(none("sessionHookOff")).toEqual(["Kimi Code CLI", "Grok Build", "DeepSeek Harness", "Freehand"]);
    expect(none("sessionHookOff")).toEqual(none("windowsHook"));
  });

  // sessionHookOffCases throws for a runtime that does not name the file. This
  // is the other direction: each file a row names runs the cases for every row
  // that names it, which the file checks against sessionHookOffIn.
  const named = [...new Set(OBLIGED.flatMap(({ sessionHookOff: off }) => [off.cases, off.windowsCases].filter(Boolean)))];
  test.each(named)("%s runs the session hook off cases", (tests) => {
    const text = readFileSync(join(root, tests), "utf8");
    expect(text).toContain(`const TESTS = "${tests}";`);
    expect(text).toContain("sessionHookOffCases(runtime, TESTS, config)");
    expect(text).toContain("toEqual(sessionHookOffIn(TESTS).sort())");
  });
});

describe("a declared wake-up answer the mapping does not state", () => {
  const vibe = row("Vibe").tools;
  const said = "Count the session as unable to wake itself";

  test("the answers are the ones listed here", () => {
    expect(Object.keys(WAKE_UP_ANSWERS)).toEqual(["able", "unable", "unknown"]);
  });

  test.each([
    ["no entries", [], /^Vibe: wakeUp must list \{ when, answer, stated \} for each kind of session, with answer one of able, unable, unknown$/],
    ["an answer that is not one of the known answers", [{ when: "any session", answer: "maybe", stated: said }], /^Vibe: wakeUp \(any session\) answer must be one of able, unable, unknown$/],
    ["an entry with no when", [{ answer: "unable", stated: said }], /^Vibe: wakeUp has an entry with no when$/],
    ["unknown, without the reason", [{ when: "any session", answer: "unknown", stated: said }], /^Vibe: wakeUp \(any session\) needs a why when, and only when, its answer is unknown$/],
    ["a reason on a known answer", [{ when: "any session", answer: "unable", why: "x", stated: said }], /^Vibe: wakeUp \(any session\) needs a why when, and only when, its answer is unknown$/],
    ["able, quoting words that count the session as unable", [{ when: "any session", answer: "able", stated: said }], /^Vibe: wakeUp \(any session\) stated must quote the words of .*vibe-tools\.md that count the session as able$/],
    ["unknown, quoting words that count the session as able", [{ when: "a local session", answer: "unknown", why: "x", stated: "count the session as able to wake itself" }], /^Vibe: wakeUp \(a local session\) stated must quote the words of .*vibe-tools\.md that count the session as unable$/],
    ["words the mapping does not say", [{ when: "any session", answer: "unable", stated: "count the session as unable to try" }], /^Vibe: wakeUp \(any session\) .*vibe-tools\.md does not say "count the session as unable to try"$/],
    ["an entry that is not an object", [null], /^Vibe: wakeUp has an entry that is not \{ when, answer, stated \}$/],
    [
      "a doc other than the row's own mapping",
      [{ when: "any session", answer: "unable", stated: said, doc: "plugins/pstack/skills/poteto-mode/references/codex-tools.md" }],
      /^Vibe: wakeUp \(any session\) names doc .*codex-tools\.md, but its answer belongs in .*vibe-tools\.md$/,
    ],
  ])("fails %s", (_, wakeUp, fault) => {
    expect(faultsOf("Vibe", { wakeUp })).toEqual([expect.stringMatching(fault)]);
  });

  test("fails words the mapping says outside its wake-up or loop row", () => {
    const stated = "count the session as unable to wake itself, said in passing";
    const over = edited(vibe, (text) => `${text}\nAgents ${stated}.\n`);
    expect(faultsOf("Vibe", { wakeUp: [{ when: "any session", answer: "unable", stated }] }, over)).toEqual([
      `Vibe: wakeUp (any session) ${vibe} says "${stated}" outside a row that names \`loop\` or ScheduleWakeup`,
    ]);
  });

  test("passes words the mapping also says before its loop row", () => {
    const over = edited(vibe, (text) => `Agents ${said}.\n${text}`);
    expect(faultsOf("Vibe", {}, over)).toEqual([]);
  });

  test("fails an answer its mapping stops stating", () => {
    const over = edited(vibe, (text) => text.replace(` ${said}.`, ""));
    expect(over[vibe]).not.toContain(said);
    expect(faultsOf("Vibe", {}, over)).toEqual([`Vibe: wakeUp (any session) ${vibe} does not say "${said}"`]);
  });

  test("fails DeepSeek Harness's wake-up rows without the scheduler wording", () => {
    const { tools, wakeUp } = row("DeepSeek Harness");
    const before =
      "| `ScheduleWakeup` / recurring `loop` | No one-to-one equivalent. Use `schedule_create` only for an explicit scheduling request, with its time-zone and recurrence fields. |";
    const over = edited(tools, (text) => text.replace(/^\| `ScheduleWakeup` \/ recurring `loop` \|.*$/m, () => before));
    expect(over[tools]).toContain(before);
    expect(faultsOf("DeepSeek Harness", {}, over)).toEqual(
      wakeUp.map(({ when, stated }) => `DeepSeek Harness: wakeUp (${when}) ${tools} does not say "${stated}"`),
    );
    expect(Object.values(WAKE_UP_ANSWERS).some((words) => words.test(before))).toBe(false);
  });
});

// Every shipped file that names the model sheet is a reader some row declares.
// Markdown is prose an agent reads, and a test file ships no behaviour. A
// reader that never spells the sheet's name (it takes the path from a declared
// reader, as pi/prompt.ts takes Pi's from pi/config.ts) is out of this scan's
// reach.
function shippedFilesNaming(needle, dir = PLUGIN) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : shippedFilesNaming(needle, path);
    if (!entry.isFile() || /\.md$|\.test\.[cm]?[jt]s$/.test(entry.name)) return [];
    return readFileSync(join(root, path)).includes(needle) ? [path] : [];
  });
}

describe("sheet reader enrolment", () => {
  const declared = OBLIGED.flatMap((subject) => (Array.isArray(subject.sheetReaders) ? subject.sheetReaders.map((reader) => ({ runtime: subject.name, ...reader })) : []));
  const declaredFiles = [...new Set(declared.map((reader) => reader.file))].sort();

  test("every shipped file that names pstack-models.md is a declared reader", () => {
    expect(shippedFilesNaming(SHEET).sort()).toEqual(declaredFiles);
  });

  test("a row with no reader says why, and names none", () => {
    const none = OBLIGED.filter((subject) => !Array.isArray(subject.sheetReaders));
    expect(none.map((subject) => subject.name)).toEqual(["Kimi Code CLI", "Grok Build", "DeepSeek Harness", "Freehand"]);
    expect(none.filter((subject) => !subject.sheetReaders.none.trim())).toEqual([]);
  });

  test("the exempt readers are the ones listed here, each with its reason", () => {
    const exempt = declared.filter((reader) => reader.exempt !== undefined);
    expect(exempt.map((reader) => `${reader.runtime}: ${reader.file}`)).toEqual([
      `GitHub Copilot: ${PLUGIN}/hooks/pre-tool-use.sh`,
      `GitHub Copilot: ${PLUGIN}/skills/setup-pstack/scripts/check-sheet.sh`,
    ]);
    // An exemption points at the test file that covers the reader another way.
    for (const reader of exempt) {
      const [covering] = reader.exempt.match(/tests\/[\w./-]+\.test\.mjs/) ?? [];
      expect({ reader: reader.file, covered: covering !== undefined && existsSync(join(root, covering)) }).toEqual({ reader: reader.file, covered: true });
    }
  });

  // sheetCasesFor throws for a pair no row declares. This is the other
  // direction: the test file a reader names asks for that reader's cases. A
  // file that takes its pairs from the rows (sheetReadersIn) asks for every
  // one of them. Any other file names the runtime and the reader in the call.
  const enrolled = declared.flatMap((reader) => [reader.cases, reader.windowsCases].filter(Boolean).map((tests) => [reader.runtime, reader.file, tests]));
  test.each(enrolled)("%s: %s runs the sheet cases in %s", (runtime, file, tests) => {
    const text = readFileSync(join(root, tests), "utf8");
    expect(text).toContain("sheetCasesFor(");
    if (/\bsheetReadersIn\(/.test(text)) return;
    expect(text).toContain(`sheetCasesFor("${runtime}", "${file}", "${tests}")`);
  });

  test("no test file runs the shared sheet cases outside sheetCasesFor", () => {
    const strays = readdirSync(join(root, "tests"), { recursive: true })
      .map((name) => `tests/${String(name).replaceAll("\\", "/")}`)
      .filter((file) => /\.test\.mjs$/.test(file) && file !== "tests/runtime-obligations.test.mjs")
      .filter((file) => /\bsheetCases\b/.test(readFileSync(join(root, file), "utf8")));
    expect(strays).toEqual([]);
  });
});
