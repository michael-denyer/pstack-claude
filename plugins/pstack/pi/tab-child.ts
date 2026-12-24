import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Type } from "typebox";
import { Value } from "typebox/value";

import type { AgentChild, ChildExit, SteerOutcome } from "./agent-child.ts";
import { AGENTS_ENTRY, NOTICE_TYPE } from "./config.ts";
import { alive, signalGroup, terminateGroup } from "./process.ts";
import { entriesFrom, replyOf, sizeOf } from "./transcript.ts";

export const SETTLE_POLL_MS = 500;
export const TAB_RUN_FLAG = "pstack-tab-run";
export const TAB_SETTLED_ENTRY = "pstack-tab-settled";
const CLOSE_POLL_MS = 200;
const TERMINAL_VARS = new Set(["COLORTERM", "TERM", "TERM_PROGRAM", "PWD", "OLDPWD", "SHLVL", "_"]);
const READONLY_VARS = new Set(["BASHOPTS", "BASH_VERSINFO", "EUID", "PPID", "SHELLOPTS", "UID"]);
const E2BIG_STEER_ERROR = "the message is longer than one command-line argument can be; put it in a file and name the file";

const messageEntry = Type.Object({
  type: Type.Literal("message"),
  id: Type.Optional(Type.String()),
  message: Type.Object({ role: Type.String(), stopReason: Type.Optional(Type.String()) }),
});
const droppedEntry = Type.Object({ type: Type.Literal("context_edit"), targetId: Type.String(), replacement: Type.Null() });
const agentEntry = Type.Object({
  type: Type.Literal("custom"),
  customType: Type.Literal(AGENTS_ENTRY),
  data: Type.Object({ agent: Type.Object({ id: Type.String() }), status: Type.String() }),
});
const noticeEntry = Type.Object({
  type: Type.Literal("custom_message"),
  customType: Type.Literal(NOTICE_TYPE),
  details: Type.Object({ triggerTurn: Type.Boolean() }),
});
const settledEntry = Type.Object({
  type: Type.Literal("custom"),
  customType: Type.Literal(TAB_SETTLED_ENTRY),
  data: Type.Object({ runId: Type.String(), aborted: Type.Boolean() }),
});

const userMessage = (entry: unknown): boolean => Value.Check(messageEntry, entry) && entry.message.role === "user";

export function settledRun(entries: unknown[], steers: number, host = "Orca", runId?: string): Pick<ChildExit, "interruption"> | undefined {
  const last = entries.filter((entry) => Value.Check(messageEntry, entry) || (Value.Check(noticeEntry, entry) && entry.details.triggerTurn)).at(-1);
  // A final-looking reply can sit unchanged throughout agent_before_settle.
  // Only a settle after the latest turn can finish this launch.
  if (runId !== undefined) {
    const signal = entries.slice(entries.lastIndexOf(last) + 1).find((e) => Value.Check(settledEntry, e) && e.data.runId === runId);
    if (!Value.Check(settledEntry, signal)) return undefined;
    if (signal.data.aborted) return { interruption: `stopped in ${host}` };
  }
  if (!Value.Check(messageEntry, last) || last.message.role !== "assistant" || last.message.stopReason === "toolUse") return undefined;
  // Pi drops a failed reply it is about to retry with a context edit.
  if (entries.some((entry) => Value.Check(droppedEntry, entry) && entry.targetId === last.id)) return undefined;
  // Pi puts a steer still queued at an abort back in its editor, so it never arrives.
  if (last.message.stopReason === "aborted") return { interruption: `stopped in ${host}` };
  // Counted, not matched by text: a TUI may reshape pasted text.
  const users = entries.filter(userMessage).length;
  if (users < 1 + steers) return undefined;
  const agents = new Map(entries.filter((entry) => Value.Check(agentEntry, entry)).map(({ data }) => [data.agent.id, data.status]));
  return [...agents.values()].includes("running") ? undefined : { interruption: undefined };
}

function validateTabSteer(message: string, host: string): SteerOutcome | undefined {
  if (/^\s*[!/]/.test(message)) {
    return { kind: "refused", error: `the message starts with ! or /, which pi's editor in the ${host} tab would run as a shell or slash command; reword it` };
  }
  if (!message.trim()) return { kind: "refused", error: "the message is empty once pi's editor trims it, so pi would drop it" };
  return undefined;
}

// For a send whose text may have reached the tab. A new run with the same message could do its work twice.
export function maybeTyped(terminal: TabTerminal, e: unknown): SteerOutcome {
  return { kind: "refused", error: `${terminal.errorText(e)}; the message may be in the agent's ${terminal.name} tab, so pstack does not send it again` };
}

interface LaunchFiles {
  env: string;
  prompt: string;
  script: string;
  err: string;
}

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function envScript(env: NodeJS.ProcessEnv, terminalPrefix: string): string {
  return Object.entries(env)
    .filter(([name, value]) => value !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !name.startsWith(terminalPrefix) && !TERMINAL_VARS.has(name) && !READONLY_VARS.has(name))
    .map(([name, value]) => `export ${name}=${shellQuote(value ?? "")}\n`)
    .join("");
}

function prepareLaunchFiles(base: string, env: Record<string, string | undefined>, stripPrefix: string, prompt: string): LaunchFiles {
  const files: LaunchFiles = { env: `${base}.env`, prompt: `${base}.prompt`, script: `${base}.sh`, err: `${base}.err` };
  writeFileSync(files.env, envScript({ ...process.env, ...env }, stripPrefix), { mode: 0o600 });
  // Pi reads an argument that starts with @ as a file, even after --, and one that starts with / as a command.
  writeFileSync(files.prompt, /^[@/]/.test(prompt) ? ` ${prompt}` : prompt, { mode: 0o600 });
  return files;
}

function writeLaunchScript(files: LaunchFiles, cwd: string, argv: string[], runId?: string): string {
  const { env, prompt, script, err } = files;
  if (runId !== undefined) argv = [...argv, `--${TAB_RUN_FLAG}`, runId];
  const launch = `. ${shellQuote(env)} && rm -- ${shellQuote(env)} && p=$(cat ${shellQuote(prompt)}; printf x) && p=\${p%x} && rm -- ${shellQuote(prompt)} && cd ${shellQuote(cwd)} && exec ${argv.map(shellQuote).join(" ")} -- "$p" 2>>${shellQuote(err)}\n`;
  writeFileSync(script, launch, { mode: 0o600 });
  return script;
}

function removeLaunchFiles(files: LaunchFiles): void {
  for (const file of Object.values(files)) {
    try {
      unlinkSync(file);
    } catch {}
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export interface TabOptions {
  runId?: string;
  title: string;
  cwd: string;
  env: Record<string, string | undefined>;
  files: string;
  graceMs: number;
  transcript: () => string | undefined;
  onStart: (pid: number) => void;
}

// What a terminal app opens a run's tab from, and what it reports as it does.
export interface TabOpening {
  title: string;
  cwd: string;
  // Writes the script that starts pi in `cwd`, and returns its path.
  writeScript: (cwd: string) => string;
  isEnding: () => boolean;
  // Each is reported as soon as it is known, so a failure from then on still
  // closes the tab and a stop still reaches pi.
  onTab: (tab: string) => void;
  onPid: (pid: number) => void;
}

// A terminal app that runs an agent's interactive pi in a tab. TabChild keeps the
// run's state, and passes back the id the app gave the tab.
export interface TabTerminal {
  readonly name: string;
  // The app's own variables, which name the parent's tab, so the child must not get them.
  readonly envPrefix: string;
  open(opening: TabOpening): Promise<void>;
  send(tab: string, message: string): Promise<SteerOutcome>;
  screen(tab: string): Promise<string>;
  close(tab: string): Promise<unknown>;
  errorText(e: unknown): string;
}

export class TabChild implements AgentChild {
  readonly exited: Promise<ChildExit>;
  private readonly terminal: TabTerminal;
  private readonly opts: TabOptions;
  private readonly files: LaunchFiles;
  private begin!: () => void;
  private readonly begun = new Promise<void>((resolve) => {
    this.begin = resolve;
  });
  private tab?: string;
  private terminalPid?: number;
  private steers = 0;
  private sending: Promise<unknown> = Promise.resolve();
  private settled = false;
  private ending = false;

  constructor(terminal: TabTerminal, argv: string[], opts: TabOptions, prompt: string) {
    this.terminal = terminal;
    this.opts = opts;
    this.files = prepareLaunchFiles(opts.files, opts.env, terminal.envPrefix, prompt);
    this.exited = this.run(argv, sizeOf(opts.transcript()));
  }

  async steer(message: string): Promise<SteerOutcome> {
    const invalid = validateTabSteer(message, this.terminal.name);
    if (invalid) return invalid;
    if (this.settled || this.ending) return { kind: "missed" };
    // Counted before the send, so the run cannot settle while the message is on its way.
    this.steers++;
    // One at a time: each send runs the app's CLI, so two at once could land in
    // either order, and pi's editor joins two pastes made before an Enter.
    const sent = this.sending.then(() => this.send(message));
    this.sending = sent.catch(() => undefined);
    const outcome = await sent;
    if (outcome.kind !== "taken") this.steers--;
    return outcome;
  }

  end(graceMs: number): void {
    this.ending = true;
    this.stop(graceMs);
  }

  signal(signal: NodeJS.Signals): void {
    if (this.terminalPid !== undefined) signalGroup(this.terminalPid, signal);
    else removeLaunchFiles(this.files);
  }

  private async send(message: string): Promise<SteerOutcome> {
    // Pi keeps text typed into the tab before it has started in its editor, unsubmitted.
    const begun = await Promise.race([this.begun.then(() => true), this.exited.then(() => false)]);
    if (!begun || this.tab === undefined || this.settled || this.ending) return { kind: "missed" };
    try {
      const outcome = await this.terminal.send(this.tab, message);
      // A run being ended stops pi before it reads the message, whatever the app did with it.
      return this.ending ? { kind: "missed" } : outcome;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "E2BIG" ? { kind: "refused", error: E2BIG_STEER_ERROR } : { kind: "missed" };
    }
  }

  private async run(argv: string[], from: number): Promise<ChildExit> {
    const { terminal, opts, files } = this;
    const written = () => entriesFrom(opts.transcript(), from);
    try {
      await terminal.open({
        title: opts.title,
        cwd: opts.cwd,
        writeScript: (cwd) => writeLaunchScript(files, cwd, argv, opts.runId),
        isEnding: () => this.ending,
        onTab: (tab) => {
          this.tab = tab;
        },
        onPid: (pid) => {
          this.terminalPid = pid;
          opts.onStart(pid);
          if (this.ending) this.stop(opts.graceMs);
        },
      });
      let done: Pick<ChildExit, "interruption"> | undefined;
      // Pi writes a failed reply before the context edit that drops it for a retry.
      let seen = -1;
      while (!done && this.running()) {
        await sleep(SETTLE_POLL_MS);
        if (!this.running()) break;
        const entries = written();
        if (entries.some(userMessage)) this.begin();
        const ready = settledRun(entries, this.steers, terminal.name, opts.runId);
        done = ready && entries.length === seen ? ready : undefined;
        seen = ready ? entries.length : -1;
      }
      this.settled = done !== undefined;
      const entries = written();
      const stderr = done || this.ending ? "" : readText(files.err) || (await this.screen());
      await this.close();
      return { exitCode: null, settled: this.settled, ...replyOf(entries), interruption: done?.interruption, stderr };
    } catch (e) {
      await this.close();
      return { exitCode: null, settled: false, finalText: replyOf(written()).finalText, errorMessage: terminal.errorText(e), stderr: "" };
    } finally {
      removeLaunchFiles(files);
    }
  }

  private running(): boolean {
    return this.terminalPid !== undefined && alive(this.terminalPid);
  }

  private stop(graceMs: number): void {
    const pid = this.terminalPid;
    if (pid !== undefined) void terminateGroup(pid, () => alive(pid), graceMs, this.exited);
  }

  private async close(): Promise<void> {
    this.stop(this.opts.graceMs);
    while (this.running()) await sleep(CLOSE_POLL_MS);
    // An app may remove the tab itself once pi is gone, and then there is nothing to close.
    if (this.tab !== undefined) await this.terminal.close(this.tab).catch(() => undefined);
  }

  private async screen(): Promise<string> {
    return this.tab === undefined ? "" : this.terminal.screen(this.tab).catch(() => "");
  }
}
