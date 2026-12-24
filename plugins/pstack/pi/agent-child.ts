// What the runner and every agent host agree on. Types only.
import type { RunningRecord } from "./agents.ts";

export interface ChildExit {
  exitCode: number | null;
  // Whether the run reached agent_settled, which is when its work was done.
  settled: boolean;
  finalText: string;
  // "" when the run ended cleanly.
  errorMessage: string;
  stderr: string;
  interruption?: string;
}

export interface HostCheckout {
  id?: string;
  path: string;
  branch?: string;
}

// What a running child is doing, last event wins. It lives only in this
// process's memory: nothing appends it to the session or sends it as a message,
// and the model sees it only in a list_agents result.
export interface Activity {
  // The tool call in flight, or the last one once it ended.
  tool?: { name: string; args: string; running: boolean };
  said?: string;
  // ISO time of the last activity event.
  at: string;
}

// What became of a message sent to a running agent:
// - taken: it is in the run, whose reply answers it;
// - missed: the run did not take it. Once this one has ended, the runner sends it to a new run, or
//   tells the sender that the agent may not have read it when the run was stopped;
// - refused: it must not be sent again as it is, for the reason in `error`, which pi may leave out.
//   A host that cannot tell whether the run has the message says so here.
export type SteerOutcome = { kind: "taken" } | { kind: "missed" } | { kind: "refused"; error?: string };

// One run of an agent, as its host hands it to the runner.
export interface AgentChild {
  // Set when the host starts the process itself. One a terminal starts is tracked later, by its record.
  readonly pid?: number;
  readonly activity?: Activity;
  readonly exited: Promise<ChildExit>;
  steer(message: string): Promise<SteerOutcome>;
  end(graceMs: number): void;
  signal(signal: NodeJS.Signals): void;
}

// What became of a restored running record's run, as its host reports it:
// - kept: another live pi holds it;
// - orphan: it is the record's run, and no live pi holds it;
// - unknown: something runs, and the host cannot tell whether it is the agent's;
// - gone: nothing of the run is left.
export type Fate = "kept" | "orphan" | "unknown" | "gone";

// How a restored session finds out what became of a run, and ends one nobody holds.
export interface HostPolicy {
  // Fills in what the record lacks, before the first look at it.
  identify?(record: RunningRecord): RunningRecord;
  fate(record: RunningRecord): Fate;
  reap(record: RunningRecord, killGraceMs: number): Promise<Fate>;
  notEnded(record: RunningRecord): string;
}
