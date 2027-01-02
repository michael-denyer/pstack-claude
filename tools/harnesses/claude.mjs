import { SKILLS } from "../plugin.mjs";
import { OFF_CASES, READ_SHEET_SH, SESSION_START_PS1, SESSION_START_SH, WINDOWS_OFF_CASES } from "./shared.mjs";

// Claude Code is not a RUNTIMES row: the skills are written for it, so it has
// no mapping file, Model names section, or packaging validator. Its hooks file
// and sheet reader carry the same obligations, declared here.
export const CLAUDE_CODE = {
  id: "claude",
  install: "claude",
  name: "Claude Code",
  routing: "hook",
  envOptOut: "always",
  // On Windows, Claude Code runs a shell-form hook in Git Bash, or in
  // PowerShell when it finds no Git Bash (https://code.claude.com/docs/en/hooks,
  // "Exec form and shell form"). Git Bash runs the sh half, and PowerShell runs
  // session-start.ps1.
  windowsHook: { form: "powershell-sh-polyglot", file: "hooks/hooks.json" },
  hookSources: () => ["hooks/hooks.json"],
  hookSchema: "claude",
  sheetReaders: [
    { file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" },
    { file: SESSION_START_PS1, cases: "tests/session-hook-windows.test.mjs" },
  ],
  reflect: {
    folder: "`.claude/skills/<skill>/`",
    stated: "show its destination, `.claude/skills/<skill>/` or",
    doc: `${SKILLS}/reflect/SKILL.md`,
  },
  sessionHookOff: { form: "silent", cases: OFF_CASES, windowsCases: WINDOWS_OFF_CASES },
  wakeUp: [
    {
      when: "a session running `/loop` in dynamic mode",
      answer: "able",
      stated: "a real `/loop` in dynamic mode, which schedules its own wake-up",
      doc: `${SKILLS}/poteto-mode/playbooks/autopilot-full.md`,
    },
  ],
};
