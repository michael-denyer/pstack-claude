import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import { noticeOf, OUTPUT_CAP_BYTES, statusText, truncateUtf8 } from "./agent-text.ts";
import type { AgentParams } from "./agent-tools.ts";
import { type Activity, type AgentChild, type ChildExit, inspect } from "./child.ts";
import { type AgentHost, hostNamed, HOSTS, launchOn } from "./hosts.ts";
import { T3_ENV_REMOVED } from "./t3-child.ts";
import { loadAgentTypes } from "./agent-files.ts";
import { AGENTS_ENTRY, checkEffort, DEPTH_FLAG, GENERAL_PURPOSE, InvalidValueError, PSTACK_STATE_DIR, readSheet, resolveModel, type Settings } from "./config.ts";
import { ensureWorktree, planWorktree, settleWorktree, type Worktree, worktreeSchema } from "./worktree.ts";

const STATUS_KEY = "pstack-agents";
// Claude Code lets agents nest three layers below the main session and withholds
// the Agent tool at the third.
const MAX_SPAWN_DEPTH = 3;
// Names the session a child's permission asks go to. @gotgenes/pi-permission-system
// relays them there while that session has a UI; without it a child answers them itself.
const PARENT_SESSION_ENV = "PI_SUBAGENT_PARENT_SESSION";

const endedStatus = Type.Union([Type.Literal("completed"), Type.Literal("failed"), Type.Literal("stopped")]);
type EndedStatus = Static<typeof endedStatus>;
// Absent on a record an earlier version wrote; such an agent runs as an RPC child.
const hostSchema = Type.Union([Type.Literal("rpc"), Type.Literal("hc"), Type.Literal("t3"), Type.Literal("orca"), Type.Literal("rex")]);
export type HostName = Static<typeof hostSchema>;

// Fixed when the agent starts and reused by every launch of it, so a resume
// runs the same session, model, thinking, system prompt, and worktree.
const identitySchema = Type.Object({
  id: Type.String(),
  description: Type.String(),
  subagentType: Type.String(),
  model: Type.Optional(Type.String()),
  thinking: Type.Optional(Type.String()),
  readonly: Type.Optional(Type.Literal(true)),
  // Pi's own rule for a session id (assertValidSessionId): a resume passes it
  // to pi as an argument, so an empty or odd value must not load.
  sessionId: Type.String({ pattern: "^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$" }),
  sessionDir: Type.String(),
  systemPromptFile: Type.Optional(Type.String()),
  cwd: Type.String(),
  worktree: Type.Optional(worktreeSchema),
  host: Type.Optional(hostSchema),
  t3ThreadId: Type.Optional(Type.String()),
  // Set when the host makes the agent's checkout; empty until the host reports it.
  hostWorktree: Type.Optional(Type.Object({ id: Type.Optional(Type.String()), path: Type.Optional(Type.String()), branch: Type.Optional(Type.String()) })),
  startedAt: Type.String(),
});
const runningSchema = Type.Object({
  agent: identitySchema,
  status: Type.Literal("running"),
  pid: Type.Optional(Type.Number()),
  // When that pid started, as the system reports it. A pid can be reused; a
  // pid with its start time names one process. Absent when it could not be
  // read, and on a record an earlier version wrote.
  pidStart: Type.Optional(Type.String()),
  // The pi process that launched it. Only that process may reap it.
  parentPid: Type.Number(),
  parentStart: Type.Optional(Type.String()),
  host: Type.Optional(hostSchema),
  t3TaskId: Type.Optional(Type.String()),
  t3RequestId: Type.Optional(Type.String()),
});
const endedSchema = Type.Object({
  agent: identitySchema,
  status: endedStatus,
  pid: Type.Optional(Type.Number()),
  exitCode: Type.Union([Type.Number(), Type.Null()]),
  endedAt: Type.String(),
  finalText: Type.String(),
  outputFile: Type.Optional(Type.String()),
  worktreeKept: Type.Optional(Type.Boolean()),
});
// Persisted as a session entry, last write per agent id wins.
const recordSchema = Type.Union([runningSchema, endedSchema]);

export type AgentIdentity = Static<typeof identitySchema>;
export type RunningRecord = Static<typeof runningSchema>;
export type EndedRecord = Static<typeof endedSchema>;
export type AgentRecord = Static<typeof recordSchema>;

interface Run {
  child: AgentChild;
  background: boolean;
  // Set once the run is told to end: the exit code no longer decides the
  // status. teardown means the session is going away, so no notice follows.
  ending?: "stopped" | "teardown";
  done: Promise<EndedRecord>;
}

// A remote agent runs under the live pi process that restore left it to.
type LocalAgent = { kind: "local"; record: RunningRecord; run: Run };
// Unverified restores retry identity checks; interrupted ones await termination.
// A reap that finds the run gone leaves the record to the next look, which can
// persist it: by the time the reap ends, the session may have been replaced.
type AgentState = LocalAgent
  | { kind: "remote"; record: RunningRecord }
  | { kind: "unverified"; record: RunningRecord; gone?: boolean }
  | { kind: "interrupted"; record: RunningRecord }
  | { kind: "ended"; record: EndedRecord };

// How a run ended, from what its process left behind. A run that settled on a
// reply completed, whatever the exit code of the shutdown after it. Stderr
// diagnoses a failure; a stopped child's stderr is not its output (pi warns
// there on every first run of a --session-id).
function outcomeOf(exit: ChildExit, stopped: boolean): { status: EndedStatus; finalText: string } {
  if (stopped) return { status: "stopped", finalText: exit.finalText || "(stopped before it replied)" };
  if (exit.interruption) return { status: "stopped", finalText: [exit.finalText, exit.interruption].filter(Boolean).join("\n\n") };
  if (exit.settled && exit.finalText && !exit.errorMessage) return { status: "completed", finalText: exit.finalText };
  const diagnostics = exit.errorMessage || exit.stderr.trim();
  const finalText = exit.finalText && diagnostics ? `${exit.finalText}\n\n${diagnostics}` : exit.finalText || diagnostics || "(no output)";
  return { status: "failed", finalText };
}

// The text a record keeps: capped, with the full copy on disk when it was cut.
function saveOutput(identity: AgentIdentity, text: string): Pick<EndedRecord, "finalText" | "outputFile"> {
  const capped = truncateUtf8(text, OUTPUT_CAP_BYTES);
  if (capped === text) return { finalText: text };
  const outputFile = join(identity.sessionDir, `${identity.id}.${Date.now()}.out.md`);
  try {
    writeFileSync(outputFile, text);
    return { finalText: capped, outputFile };
  } catch (e) {
    return { finalText: `${capped}\n\n(full output not saved: ${(e as Error).message})` };
  }
}

// Pi names the file <timestamp>_<session id>.jsonl, reopens it on a resume,
// and writes it only once the first message is in.
export function sessionFile({ sessionDir, sessionId }: AgentIdentity): string | undefined {
  try {
    const name = readdirSync(sessionDir).find((n) => n.endsWith(`_${sessionId}.jsonl`));
    return name && join(sessionDir, name);
  } catch {
    return undefined;
  }
}

function settle(worktree: Worktree): { kept: boolean; note: string } {
  try {
    return { kept: settleWorktree(worktree), note: "" };
  } catch (e) {
    return { kept: true, note: `\n\n(worktree cleanup failed: ${(e as Error).message})` };
  }
}

function childArgs(identity: AgentIdentity, depth: number): string[] {
  const args = ["--session-id", identity.sessionId, "--session-dir", identity.sessionDir];
  if (identity.model) args.push("--model", identity.model);
  if (identity.thinking) args.push("--thinking", identity.thinking);
  if (identity.systemPromptFile) args.push("--append-system-prompt", identity.systemPromptFile);
  // @gotgenes/pi-permission-system 42.0.0 names a forwarded ask's agent from this tag in the child's
  // system prompt, and picks its per-agent permission policy by that name; without it the parent's
  // dialog says "unknown".
  args.push("--append-system-prompt", `<active_agent name="${identity.subagentType}" />`);
  args.push(`--${DEPTH_FLAG}`, String(depth + 1));
  const excluded = [...(identity.readonly ? ["edit", "write"] : []), ...(depth + 1 >= MAX_SPAWN_DEPTH ? ["agent"] : [])];
  if (excluded.length) args.push("--exclude-tools", excluded.join(","));
  return args;
}

// The host this run is on. Outside its own host an agent runs on rpc, so this can differ from record.agent.host.
const policyOf = (record: RunningRecord) => hostNamed(record.host).policy;

const now = () => new Date().toISOString();

// A value the call left out came from the agent file, which the caller never
// saw, so an error over the value names that file.
function fromAgentFile<T>(file: string | undefined, passed: string | undefined, resolve: () => T): T {
  try {
    return resolve();
  } catch (e) {
    if (passed !== undefined || file === undefined || !(e instanceof InvalidValueError)) throw e;
    throw new Error(`${file}: ${(e as Error).message}`);
  }
}

export class AgentRunner {
  private readonly agents = new Map<string, AgentState>();
  // Set once the session tears its agents down; a launch after that would
  // start a child nothing stops.
  private closed = false;
  // The footer of the top-level session only: a child's status would go to its
  // parent's stdout, which the reader ignores.
  private ui?: ExtensionContext["ui"];
  private ownSessionId?: string;
  private projectTrusted = false;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly settings: Settings,
  ) {}

  async start(params: AgentParams, ctx: ExtensionContext): Promise<RunningRecord> {
    const type = params.subagent_type || GENERAL_PURPOSE;
    const types = loadAgentTypes(this.settings);
    const def = types.get(type);
    if (!def) throw new Error(`Unknown subagent_type "${type}". Valid types: ${[...types.keys()].join(", ")}.`);
    const parentModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
    const sheet = readSheet(this.settings.agentDir, ctx.cwd);
    const model = fromAgentFile(def.file, params.model, () => resolveModel(params.model ?? def.model, this.settings, sheet, parentModel, ctx.modelRegistry));
    // Claude Code subagents without an effort run at their definition's effort, else the session's.
    const effort = params.effort ?? def.effort;
    const thinking = effort === undefined ? this.pi.getThinkingLevel() : fromAgentFile(def.file, params.effort, () => checkEffort(effort, this.settings));

    const id = `a${randomBytes(8).toString("hex")}`;
    const state = join(this.settings.agentDir, PSTACK_STATE_DIR, ctx.sessionManager.getSessionId());
    const sessionDir = join(state, "agents");
    mkdirSync(sessionDir, { recursive: true });
    const systemPromptFile = def.body ? join(state, "prompts", `${id}.md`) : undefined;
    let host: AgentHost = hostNamed("rpc");
    for (const candidate of HOSTS) {
      if (!sheet?.agentHosts.has(candidate.name)) continue;
      const available = candidate.available(ctx.cwd);
      // Awaited only when the host has to ask, so any other agent is registered before the next call of its batch runs.
      if (typeof available === "boolean" ? available : await available) {
        host = candidate;
        break;
      }
    }
    const isolated = params.isolation === "worktree";
    const hostIsolates = isolated && host.ownCheckout !== undefined;
    const worktree = isolated && !hostIsolates ? planWorktree(ctx.cwd, id) : undefined;
    const identity: AgentIdentity = {
      id,
      description: params.description,
      subagentType: type,
      model,
      thinking,
      readonly: params.readonly || undefined,
      sessionId: randomUUID(),
      sessionDir,
      systemPromptFile,
      cwd: worktree?.path ?? ctx.cwd,
      worktree,
      host: host.name,
      hostWorktree: hostIsolates ? {} : undefined,
      startedAt: now(),
    };
    this.attachSession(ctx);
    return this.launch(identity, params.prompt, params.run_in_background === true);
  }

  private launch(identity: AgentIdentity, prompt: string, background: boolean): RunningRecord {
    if (this.closed) throw new Error("This session is shutting down; no agent can start.");
    if (hostNamed(identity.host).typesPrompt && !prompt.trim()) throw new Error("The prompt is empty once trimmed, so the agent would have no task; send the task as text.");
    let created: Worktree | undefined;
    let spawned: ReturnType<AgentRunner["spawnChild"]>;
    try {
      this.ensureSystemPrompt(identity);
      if (identity.worktree && ensureWorktree(identity.worktree)) created = identity.worktree;
      spawned = this.spawnChild(identity, prompt);
    } catch (e) {
      const cleanup = created && settle(created);
      // A resume that cannot launch leaves the agent's record as its last run ended.
      if (!this.agents.has(identity.id)) {
        const failed: EndedRecord = { agent: identity, status: "failed", exitCode: null, endedAt: now(), worktreeKept: cleanup?.kept, finalText: (e as Error).message + (cleanup?.note ?? "") };
        this.agents.set(identity.id, { kind: "ended", record: failed });
        this.persist(failed);
      }
      throw e;
    }
    const { child, host, t3RequestId } = spawned;
    const pidStart = child.pid === undefined ? undefined : inspect(child.pid)?.start;
    // An RPC record leaves host unset, as earlier versions wrote it, so an older pstack can still restore it.
    const record: RunningRecord = { agent: identity, status: "running", pid: child.pid, pidStart, parentPid: process.pid, parentStart: inspect(process.pid)?.start, host: host === "rpc" ? undefined : host, t3RequestId };
    const run: Run = { child, background, done: child.exited.then((exit) => this.finish(identity, run, exit)) };
    this.agents.set(identity.id, { kind: "local", record, run });
    this.persist(record);
    this.showStatus();
    return record;
  }

  private spawnChild(identity: AgentIdentity, prompt: string): ReturnType<typeof launchOn> {
    const { pluginRoot, pi, depth } = this.settings;
    return launchOn(hostNamed(identity.host), {
      identity,
      prompt,
      settings: this.settings,
      base: [...pi.args, "--extension", join(pluginRoot, "pi", "index.ts"), "--skill", join(pluginRoot, "skills")],
      flags: childArgs(identity, depth),
      // T3 Code runs a task in its thread's folder, so an agent in a worktree must not hand its own agents to T3 Code.
      env: { [PARENT_SESSION_ENV]: this.ownSessionId, ...(identity.worktree && T3_ENV_REMOVED) },
      projectTrusted: this.projectTrusted,
      transcript: () => sessionFile(identity),
      onActivity: () => this.showStatus(),
      onCheckout: (checkout) => {
        identity.hostWorktree = { ...identity.hostWorktree, ...checkout };
        identity.cwd = checkout.path;
        this.track(identity.id, {});
      },
      track: (handle) => this.track(identity.id, handle),
    });
  }

  private track(id: string, handle: Pick<RunningRecord, "pid" | "pidStart"> | Pick<RunningRecord, "t3TaskId">): void {
    const state = this.agents.get(id);
    if (state?.kind !== "local") return;
    Object.assign(state.record, handle);
    this.persist(state.record);
  }

  // From session_start too: a reloaded session can resume an agent with
  // send_message before any agent call.
  attachSession(ctx: ExtensionContext): void {
    this.ownSessionId = ctx.sessionManager.getSessionId();
    this.projectTrusted = ctx.isProjectTrusted?.() ?? false;
    if (ctx.hasUI && this.settings.depth === 0) this.ui = ctx.ui;
  }

  private showStatus(): void {
    const running = this.locals().map(({ record, run }) => ({ id: record.agent.id, at: run.child.activity?.at ?? record.agent.startedAt, activity: run.child.activity }));
    this.ui?.setStatus(STATUS_KEY, statusText(running));
  }

  // A running agent's live activity, which only a local one has.
  activityOf(agent: AgentIdentity): Activity | undefined {
    const state = this.agents.get(agent.id);
    return state?.kind === "local" ? state.run.child.activity : undefined;
  }

  // Pi appends a path it cannot find as the prompt text itself.
  private ensureSystemPrompt(identity: AgentIdentity): void {
    const file = identity.systemPromptFile;
    if (!file || existsSync(file)) return;
    const body = loadAgentTypes(this.settings).get(identity.subagentType)?.body;
    if (!body) throw new Error(`Agent ${identity.id} has lost its system prompt file, and its type "${identity.subagentType}" no longer provides one.`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body, { mode: 0o600 });
  }

  private finish(identity: AgentIdentity, run: Run, exit: ChildExit): EndedRecord {
    const { status, finalText } = outcomeOf(exit, run.ending !== undefined);
    const worktree = identity.worktree && settle(identity.worktree);
    const record: EndedRecord = {
      agent: identity,
      status,
      pid: run.child.pid,
      exitCode: exit.exitCode,
      endedAt: now(),
      worktreeKept: worktree?.kept,
      ...saveOutput(identity, finalText + (worktree?.note ?? "")),
    };
    this.agents.set(identity.id, { kind: "ended", record });
    this.persist(record);
    this.showStatus();
    // The model that called stop_agent already has the result, so a stop's
    // notice joins the context without starting another turn.
    if (run.background && run.ending !== "teardown") {
      const triggerTurn = run.ending === undefined;
      this.pi.sendMessage(noticeOf(record, sessionFile(identity), triggerTurn), triggerTurn ? { triggerTurn, deliverAs: "steer" } : { triggerTurn });
    }
    return record;
  }

  // The end of the agent's run in flight, or its record when it has ended.
  async wait(id: string): Promise<EndedRecord> {
    const state = this.owned(id);
    return state.kind === "local" ? state.run.done : state.record;
  }

  private locals(): LocalAgent[] {
    return [...this.agents.values()].filter((state): state is LocalAgent => state.kind === "local");
  }

  get busy(): boolean {
    return this.locals().length > 0;
  }

  // Resolves once the first running agent exits, at once when none is running.
  async nextExit(): Promise<void> {
    const locals = this.locals();
    if (locals.length) await Promise.race(locals.map((state) => state.run.done));
  }

  private find(to: string): AgentState {
    const byId = this.agents.get(to);
    if (byId) return this.refreshRestored(byId);
    const states = [...this.agents.values()];
    const matches = states.filter((state) => state.record.agent.description === to);
    if (matches.length === 1) return this.refreshRestored(matches[0]);
    if (matches.length > 1) {
      throw new Error(`"${to}" matches several agents (${matches.map((state) => state.record.agent.id).join(", ")}); pass an agentId.`);
    }
    const known = states.map(({ record }) => `${record.agent.id} (${record.agent.description})`);
    throw new Error(`No agent "${to}". Known agents: ${known.join(", ") || "none"}.`);
  }

  // An agent this process can act on. One running under another pi process is
  // not: only that process holds its run and can message or stop it.
  private owned(to: string): Exclude<AgentState, { kind: "remote" | "unverified" | "interrupted" }> {
    const state = this.find(to);
    if (state.kind === "remote") {
      throw new Error(`Agent ${state.record.agent.id} is running under another pi process (pid ${state.record.parentPid}); only that process can message or stop it.`);
    }
    if (state.kind === "unverified" || state.kind === "interrupted") {
      throw new Error(`Agent ${state.record.agent.id}'s ${policyOf(state.record).notEnded(state.record)}; it cannot resume or be stopped here until its exit is confirmed.`);
    }
    return state;
  }

  // A running agent takes the message as a steer, after its current tool calls.
  // A finished one, or one that has settled and is exiting, resumes with it,
  // including one that settled just before the steer reached it.
  async send(to: string, message: string): Promise<{ record: AgentRecord; running: boolean }> {
    const { id } = this.owned(to).record.agent;
    // Another send may have launched a run while this one awaited, so the state
    // is read again after every wait and the launch follows the last read.
    for (let state = this.agents.get(id); state?.kind === "local"; state = this.agents.get(id)) {
      const { run } = state;
      const { response, taken } = await run.child.steer(message);
      if (taken) return { record: this.find(id).record, running: true };
      if (response && !response.success) throw new Error(`Agent ${id} did not take the message: ${response.error}`);
      await run.done;
      if (run.ending) throw new Error(`Agent ${id} was stopped before it read the message; it was not delivered.`);
    }
    return { record: this.launch(this.find(id).record.agent, message, true), running: false };
  }

  async stop(to: string, ending: NonNullable<Run["ending"]> = "stopped"): Promise<EndedRecord> {
    const state = this.owned(to);
    if (state.kind === "ended") return state.record;
    const { run } = state;
    if (run.ending !== "teardown") run.ending = ending;
    run.child.end(this.settings.killGraceMs);
    return run.done;
  }

  async stopAll(): Promise<void> {
    this.closed = true;
    await Promise.all(this.locals().map((state) => this.stop(state.record.agent.id, "teardown")));
    this.ui?.setStatus(STATUS_KEY, undefined);
  }

  // For an exit that cannot wait: SIGTERM lets each child pi stop its own agents.
  signalAll(): void {
    this.closed = true;
    for (const { run } of this.locals()) {
      run.ending = "teardown";
      run.child.signal("SIGTERM");
    }
  }

  list(): AgentRecord[] {
    return [...this.agents.values()].map((state) => this.refreshRestored(state).record);
  }

  private persist(record: AgentRecord): void {
    this.pi.appendEntry(AGENTS_ENTRY, record);
  }

  private refreshRestored(state: AgentState): AgentState {
    if (state.kind === "local" || state.kind === "ended") return state;
    const { record } = state;
    const fate = state.kind === "unverified" && state.gone ? "gone" : policyOf(record).fate(record);
    if (fate === "kept" && state.kind === "remote") return state;
    if (fate !== "gone") {
      if (state.kind === "interrupted") return state;
      const restored: AgentState = {
        kind: fate === "orphan" ? "interrupted" : "unverified",
        record,
      };
      this.agents.set(record.agent.id, restored);
      if (restored.kind === "interrupted") {
        void policyOf(record).reap(record, this.settings.killGraceMs).then((next) => {
          if (this.agents.get(record.agent.id) === restored) {
            this.agents.set(record.agent.id, { kind: "unverified", record, gone: next === "gone" });
          }
        });
      }
      return restored;
    }
    const stopped: EndedRecord = {
      agent: record.agent,
      status: "stopped",
      pid: record.pid,
      exitCode: null,
      endedAt: now(),
      finalText: "(interrupted: the session that started it ended)",
    };
    const ended: AgentState = { kind: "ended", record: stopped };
    this.agents.set(record.agent.id, ended);
    this.persist(stopped);
    return ended;
  }

  // A restored run stays unavailable until its host reports it gone. Only a run
  // its host identifies as the record's is stopped.
  restore(entries: readonly SessionEntry[]): void {
    for (const entry of entries) {
      if (entry.type !== "custom" || entry.customType !== AGENTS_ENTRY || !Value.Check(recordSchema, entry.data)) continue;
      const { id } = entry.data.agent;
      if (this.agents.get(id)?.kind === "local") continue;
      this.agents.set(id, entry.data.status === "running" ? { kind: "remote", record: entry.data } : { kind: "ended", record: entry.data });
    }
    for (const state of this.agents.values()) {
      if (state.kind === "remote") state.record = policyOf(state.record).identify?.(state.record) ?? state.record;
      this.refreshRestored(state);
    }
  }
}
