// Runtime obligation validators, Windows hook command extraction, and wake-up
// verdict rendering shared across all harness adapters.
import { HARNESSES, harnessById } from "../../installer/lib/harnesses.mjs";
import { PLUGIN } from "../plugin.mjs";

const commandHooks = (text) =>
  Object.values(JSON.parse(text).hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks ?? [])
    .filter((hook) => hook.type === "command");

const onEveryCommand = (field) => (text) => {
  const hooks = commandHooks(text);
  if (!hooks.length) return ["has no command hook"];
  return hooks.filter((hook) => typeof hook[field] !== "string" || !hook[field].trim()).map((hook) => `has no ${field} for: ${hook.command}`);
};

const startsPowerShell = (hook) => Array.isArray(hook.command) && /^powershell(?:\.exe)?$/i.test(hook.command[0]);

const sessionStartHooks = (source) => (Array.isArray(source.hooks) ? source.hooks : []).filter((hook) => hook.type === "session_start");

// `set <name> "\" ; <PowerShell> ; exit $LASTEXITCODE # \"" ; <sh> # >NUL 2>NUL & <cmd.exe>`:
// the shape the hooks.toml comment explains. sh reads the PowerShell half inside
// double quotes, so the half holds no quote, backslash, backtick, `$(`, or `${`.
// cmd.exe reads the PowerShell half outside any quote, so it holds no `&`,
// `|`, `<`, `>`, `^`, or `%`. The sh half's quotes pair up, and outside them
// it holds none of those either.
const POWERSHELL_POLYGLOT = /^set \w+ "\\" ; (?:[^"\\`$&|<>^%]|\$(?![({]))+ ; exit \$LASTEXITCODE # \\"" ; (?:[^"#&|<>^%]|"[^"]*")+ # >NUL 2>NUL & \S/;

// `set <name> "\" ; <PowerShell> ; exit $LASTEXITCODE # \"" ; <sh>`: the same
// two halves for a runtime that runs a hook in Git Bash or, without it, in
// PowerShell, and never in cmd.exe, so the PowerShell half may hold cmd.exe's
// operators. sh still reads that half inside double quotes.
const POWERSHELL_SH_POLYGLOT = /^set \w+ "\\" ; (?:[^"\\`$]|\$(?![({]))+ ; exit \$LASTEXITCODE # \\"" ; (?:[^"#]|"[^"]*")+$/;

// Each form a row can declare in `windowsHook`. `lacks` names what a hook source
// needs to be of that form, and `command` reads the command a session starts
// with. A form with no `command` gives Windows no command of its own.
export const WINDOWS_HOOK_FORMS = {
  commandWindows: {
    lacks: onEveryCommand("commandWindows"),
    command: (source) => source.hooks?.SessionStart?.[0]?.hooks?.[0]?.commandWindows,
  },
  powershell: {
    lacks: onEveryCommand("powershell"),
    command: (source) => source.hooks?.SessionStart?.[0]?.hooks?.[0]?.powershell,
  },
  "powershell-argv": {
    lacks: (text) => {
      const hooks = JSON.parse(text).capabilities?.hooks ?? [];
      return hooks.some(startsPowerShell) ? [] : ["has no hook whose argv starts powershell.exe"];
    },
    command: (source) => source.capabilities?.hooks?.find(startsPowerShell)?.command,
  },
  polyglot: {
    lacks: (text) => {
      const commands = Object.values(JSON.parse(text)).flatMap((group) => Object.values(group).flat()).map((hook) => hook.command);
      if (!commands.length) return ["has no command hook"];
      return commands.filter((command) => !/ # 2>NUL \|\| \S/.test(command ?? "")).map((command) => `has no cmd.exe half after "# 2>NUL ||" in: ${command}`);
    },
    command: (source) => Object.values(source).find((group) => group?.SessionStart)?.SessionStart[0]?.command,
  },
  "powershell-polyglot": {
    lacks: (text) => {
      const commands = sessionStartHooks(Bun.TOML.parse(text)).map((hook) => hook.command);
      if (!commands.length) return ["has no session_start hook"];
      return commands
        .filter((command) => !POWERSHELL_POLYGLOT.test(command ?? ""))
        .map((command) => `has no PowerShell half free of sh expansions and cmd.exe operators that exits before the sh half, then a cmd.exe half after "# >NUL 2>NUL &", in: ${command}`);
    },
    command: (source) => sessionStartHooks(source)[0]?.command,
  },
  "powershell-sh-polyglot": {
    lacks: (text) => {
      const commands = (JSON.parse(text).hooks?.SessionStart ?? []).flatMap((group) => group.hooks ?? []).map((hook) => hook.command);
      if (!commands.length) return ["has no SessionStart hook"];
      return commands
        .filter((command) => !POWERSHELL_SH_POLYGLOT.test(command ?? ""))
        .map((command) => `has no PowerShell half free of sh expansions that exits before the sh half in: ${command}`);
    },
    command: (source) => source.hooks?.SessionStart?.[0]?.hooks?.[0]?.command,
  },
  module: { lacks: (_, { file }) => (/\.(?:[cm]?js|ts)$/.test(file) ? [] : ["is not a JavaScript or TypeScript module"]) },
  none: { lacks: () => [] },
  unknown: {
    lacks: (text) => (/commandWindows|powershell|2>NUL|\.ps1\b/i.test(text) ? ["carries a Windows form, so its Windows hook is no longer unknown"] : []),
  },
};

export const WINDOWS_COMMAND_FORMS = Object.keys(WINDOWS_HOOK_FORMS).filter((form) => WINDOWS_HOOK_FORMS[form].command);

const parseHookSource = (file, text) => (file.endsWith(".toml") ? Bun.TOML.parse(text) : JSON.parse(text));

export function windowsSessionStart(subject, read) {
  const { form, file } = subject.windowsHook;
  if (!WINDOWS_COMMAND_FORMS.includes(form)) throw new Error(`${subject.name} declares windowsHook form "${form}", which has no command to run`);
  const command = WINDOWS_HOOK_FORMS[form].command(parseHookSource(file, read(`${PLUGIN}/${file}`)));
  const words = [command].flat();
  if (!words.length || words.some((word) => typeof word !== "string" || !word.trim())) {
    throw new Error(`${PLUGIN}/${file} has no SessionStart command for the "${form}" form`);
  }
  return command;
}

const reason = (value) => typeof value === "string" && value.trim() !== "";

export const SESSION_HOOK_OFF_FORMS = {
  "keeps-roles": "drops only the mandate and keeps the sheet note and role lines",
  silent: "injects nothing",
  "drops-mandate": "drops the mandate and keeps the rest of what it injects",
  none: "has no hook to turn off",
};

export const WAKE_UP_ANSWERS = {
  able: /\bas able to wake itself\b|\breturns to the chat\b|\bschedules its own wake-up\b/,
  unable: /\bas unable\b/,
  unknown: /\bas unable\b/,
};

// Bounded wake-up capability verdict table rendered into mappings that opt in
// via `stampWakeUp: true`, keeping the structured per-client facts owned once
// in the harness adapter.
export function renderWakeUpVerdicts(runtime) {
  const verdict = (answer) => (answer === "able" ? "able (conditional)" : answer === "unknown" ? "unknown (treat as unable)" : "unable");
  const rows = runtime.wakeUp.map(
    (entry) => `| ${entry.when} | ${verdict(entry.answer)} | ${entry.condition} *(evidence: ${entry.evidence})* |`,
  );
  return [
    `Stamped from \`tools/harnesses/${runtime.id}.mjs\` (edit there, rerun \`tools/generate.mjs\`). Unknown or unverified client modes count as unable to wake themselves after the turn ends; run active-turn work only.`,
    "",
    "| Client / session | Wake-up verdict | Conditions and evidence |",
    "| --- | --- | --- |",
    ...rows,
  ].join("\n");
}

const WAKE_UP_ROW = /`\/?loop`|ScheduleWakeup/;

function hookSourcesOf(subject, read) {
  try {
    const manifest = subject.manifest === undefined ? undefined : JSON.parse(read(subject.manifest));
    return subject.hookSources(manifest).filter((file) => typeof file === "string").map((file) => file.replace(/^\.\//, ""));
  } catch {
    return undefined;
  }
}

export function obligationFaults(subject, { read, exists }) {
  const faults = [];
  const fail = (field, message) => faults.push(`${subject.name}: ${field} ${message}`);

  const validId = typeof subject.id === "string" && /^[a-z0-9-]+$/.test(subject.id);
  if (!validId) {
    fail("id", "must be a lowercase slug (letters, digits, hyphens)");
  }
  if (typeof subject.install !== "string" || !harnessById(subject.install)) {
    fail("install", `must name a profile id in installer/lib/harnesses.mjs (got "${subject.install}")`);
  }

  const hook = subject.windowsHook;
  if (!hook || !Object.hasOwn(WINDOWS_HOOK_FORMS, hook.form ?? "")) {
    fail("windowsHook", `must declare a form, one of ${Object.keys(WINDOWS_HOOK_FORMS).join(", ")}`);
  } else {
    if (["none", "unknown"].includes(hook.form) && !reason(hook.why)) fail("windowsHook", `form "${hook.form}" needs a why`);
    if (hook.form === "none") {
      if (hook.file !== undefined) fail("windowsHook", 'form "none" names no file, since there is no hook');
    } else if (typeof hook.file !== "string") {
      fail("windowsHook", `form "${hook.form}" needs the file that holds the hook`);
    } else {
      const file = `${PLUGIN}/${hook.file}`;
      if (!exists(file)) fail("windowsHook", `names ${file}, which does not exist`);
      else {
        const lacks = WINDOWS_HOOK_FORMS[hook.form].lacks(read(file), hook);
        for (const lack of lacks) fail("windowsHook", `declares "${hook.form}", but ${file} ${lack}`);
        if (!lacks.length && WINDOWS_COMMAND_FORMS.includes(hook.form)) {
          try {
            windowsSessionStart(subject, read);
          } catch (error) {
            fail("windowsHook", `declares "${hook.form}", but ${error.message}`);
          }
        }
      }
    }
    if (typeof subject.hookSources !== "function") {
      fail("hookSources", `must list the files ${subject.name} loads a hook from, or [] for none`);
    } else {
      const sources = hookSourcesOf(subject, read);
      if (sources && hook.form === "none" && sources.length) {
        fail("windowsHook", `declares "none", but ${subject.name} loads a hook from ${sources.join(", ")}`);
      } else if (sources && typeof hook.file === "string" && !sources.includes(hook.file)) {
        fail("windowsHook", `names ${hook.file}, not a hook source of ${subject.name} (${sources.join(", ") || "it loads none"})`);
      }
    }
  }

  const readers = subject.sheetReaders;
  if (Array.isArray(readers) ? !readers.length : !reason(readers?.none)) {
    fail("sheetReaders", "must list each file that reads pstack-models.md, or give { none: <why> }");
  } else if (Array.isArray(readers)) {
    for (const reader of readers) {
      const at = `reader ${reader.file}`;
      if (typeof reader.file !== "string" || !exists(reader.file)) {
        fail("sheetReaders", `${at} does not exist`);
        continue;
      }
      const text = read(reader.file);
      for (const helper of reader.through ?? []) {
        if (!exists(helper)) fail("sheetReaders", `${at} reads through ${helper}, which does not exist`);
        else if (!text.includes(helper.split("/").at(-1))) fail("sheetReaders", `${at} never names ${helper.split("/").at(-1)}`);
      }
      if ((reader.cases === undefined) === (reader.exempt === undefined)) {
        fail("sheetReaders", `${at} needs either cases, the test file that runs sheetCases against it, or an exempt reason`);
      }
      if (reader.exempt !== undefined && !reason(reader.exempt)) fail("sheetReaders", `${at} has an empty exempt reason`);
      for (const tests of [reader.cases, reader.windowsCases]) {
        if (tests !== undefined && !exists(tests)) fail("sheetReaders", `${at} names ${tests}, which does not exist`);
      }
    }
  }

  const reflect = subject.reflect;
  if (!reflect || (reflect.unknown === undefined) === (reflect.folder === undefined)) {
    fail("reflect", "must declare { folder, stated }, or { unknown: <why> }");
  } else if (reflect.unknown !== undefined) {
    if (!reason(reflect.unknown)) fail("reflect", "has an empty unknown reason");
  } else {
    const doc = reflect.doc ?? subject.tools;
    if (!reason(reflect.stated) || !reflect.stated.includes(reflect.folder)) fail("reflect", `stated must quote the words of ${doc} that name ${reflect.folder}`);
    else if (!exists(doc) || !read(doc).includes(reflect.stated)) fail("reflect", `${doc} does not say "${reflect.stated}"`);
    else if (reflect.doc === undefined && !read(doc).split("\n").some((line) => line.startsWith("| `reflect` |")))
      fail("reflect", `declares a folder, but ${doc} has no reflect row: declare { unknown: <why> } until it has one`);
  }

  const off = subject.sessionHookOff;
  if (!off || !Object.hasOwn(SESSION_HOOK_OFF_FORMS, off.form ?? "")) {
    fail("sessionHookOff", `must declare a form, one of ${Object.keys(SESSION_HOOK_OFF_FORMS).join(", ")}`);
  } else if (off.form === "none") {
    if (!reason(off.why)) fail("sessionHookOff", 'form "none" needs a why');
    if (off.cases !== undefined || off.windowsCases !== undefined) fail("sessionHookOff", 'form "none" names no cases, since there is no hook to run');
    if (hook && hook.form !== "none") fail("sessionHookOff", `declares "none", but windowsHook declares a "${hook.form}" hook`);
  } else {
    if (hook?.form === "none") fail("sessionHookOff", `declares "${off.form}", but windowsHook declares no hook`);
    if (!reason(off.cases)) fail("sessionHookOff", `form "${off.form}" needs cases, the test file whose sessionHookOffCases call proves it`);
    const windows = WINDOWS_COMMAND_FORMS.includes(hook?.form);
    if (windows && !reason(off.windowsCases)) fail("sessionHookOff", `needs windowsCases, since Windows runs its "${hook.form}" hook another way`);
    if (windows && reason(off.windowsCases) && off.windowsCases === off.cases) {
      fail("sessionHookOff", "names one file as both cases and windowsCases, so one set of cases stands for two commands");
    }
    if (!windows && Object.hasOwn(WINDOWS_HOOK_FORMS, hook?.form ?? "") && off.windowsCases !== undefined) {
      fail("sessionHookOff", `names windowsCases, but windowsHook "${hook.form}" gives Windows no command of its own`);
    }
    for (const tests of [off.cases, off.windowsCases]) {
      if (typeof tests === "string" && !exists(tests)) fail("sessionHookOff", `names ${tests}, which does not exist`);
    }
  }

  const wake = subject.wakeUp;
  const beforeWake = faults.length;
  if (!Array.isArray(wake) || !wake.length) {
    fail("wakeUp", `must list { when, answer, stated } for each kind of session, with answer one of ${Object.keys(WAKE_UP_ANSWERS).join(", ")}`);
  } else {
    for (const entry of wake) {
      if (entry === null || typeof entry !== "object") {
        fail("wakeUp", "has an entry that is not { when, answer, stated }");
        continue;
      }
      const at = `(${entry.when})`;
      if (!reason(entry.when)) fail("wakeUp", "has an entry with no when");
      if (!Object.hasOwn(WAKE_UP_ANSWERS, entry.answer ?? "")) {
        fail("wakeUp", `${at} answer must be one of ${Object.keys(WAKE_UP_ANSWERS).join(", ")}`);
        continue;
      }
      if (entry.answer === "unknown" ? !reason(entry.why) : entry.why !== undefined) fail("wakeUp", `${at} needs a why when, and only when, its answer is unknown`);
      if (subject.stampWakeUp && (!reason(entry.condition) || !reason(entry.evidence))) {
        fail("wakeUp", `${at} must declare condition and evidence when stampWakeUp is enabled`);
      }
      if (subject.tools !== undefined && entry.doc !== undefined) fail("wakeUp", `${at} names doc ${entry.doc}, but its answer belongs in ${subject.tools}`);
      if (subject.stampWakeUp) {
        if (entry.stated !== undefined) fail("wakeUp", `${at} must keep the verdict in the adapter and generated table`);
        continue;
      }
      const doc = subject.tools ?? entry.doc;
      const counted = entry.answer === "able" ? "able" : "unable";
      if (!reason(entry.stated) || !WAKE_UP_ANSWERS[entry.answer].test(entry.stated)) {
        fail("wakeUp", `${at} stated must quote the words of ${doc} that count the session as ${counted}`);
      } else if (typeof doc !== "string" || !exists(doc)) {
        fail("wakeUp", `${at} names ${doc}, which does not exist`);
      } else {
        const lines = read(doc).split("\n").filter((each) => each.includes(entry.stated));
        if (!lines.length) fail("wakeUp", `${at} ${doc} does not say "${entry.stated}"`);
        else if (!lines.some((each) => WAKE_UP_ROW.test(each))) fail("wakeUp", `${at} ${doc} says "${entry.stated}" outside a row that names \`loop\` or ScheduleWakeup`);
      }
    }
    if (subject.stampWakeUp && validId && faults.length === beforeWake) {
      if (!subject.tools || !exists(subject.tools) || !read(subject.tools).includes(`\n### Wake-up verdicts\n\n${renderWakeUpVerdicts(subject)}\n`)) {
        fail("wakeUp", `${subject.tools}: Wake-up verdicts are stale or missing`);
      }
    }
  }
  return faults;
}

export function registryFaults(subjects, profiles = HARNESSES) {
  const faults = [];
  const seen = new Set();
  const linked = new Set();
  for (const subject of subjects) {
    if (seen.has(subject.id)) faults.push(`duplicate runtime id "${subject.id}"`);
    seen.add(subject.id);
    if (typeof subject.install === "string") linked.add(subject.install);
  }
  for (const profile of profiles) {
    if (!linked.has(profile.id)) {
      faults.push(`installer profile "${profile.id}" is not linked by any runtime row in tools/runtimes.mjs`);
    }
  }
  return faults;
}
