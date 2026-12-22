// The hosts an agent can run on, and everything that differs between them. A new
// host is an entry in HOSTS, plus its name in the record schema in agents.ts.
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import type { AgentChild, HostCheckout, HostPolicy } from "./agent-child.ts";
import type { AgentIdentity, HostName, RunningRecord } from "./agents.ts";
import { inspect, PiChild, processHeldByParent, terminalHeldByParent } from "./child.ts";
import { projectRoot, type Settings } from "./config.ts";
import { HcChild, hcPolicy } from "./hc-child.ts";
import { OrcaTerminal, opensTabs, orcaSession } from "./orca-child.ts";
import { RexTerminal, rexSession } from "./rex-child.ts";
import { TabChild, type TabTerminal } from "./tab-child.ts";
import { t3Brief, T3Child, t3Policy, t3Session } from "./t3-child.ts";

// One run of an agent, as the runner hands it to a host.
export interface HostLaunch {
  // The runner's own object: a host writes what it learns about the agent into it.
  identity: AgentIdentity;
  prompt: string;
  settings: Settings;
  // Pi's arguments: `base` loads pstack, `flags` make the child this agent.
  base: string[];
  flags: string[];
  env: Record<string, string | undefined>;
  projectTrusted: boolean;
  transcript: () => string | undefined;
  onActivity: () => void;
  onCheckout: (checkout: HostCheckout) => void;
  // Saves the handle a restored session finds the run by.
  track: (handle: Pick<RunningRecord, "pid" | "pidStart"> | Pick<RunningRecord, "t3TaskId">) => void;
}

interface Launched {
  child: AgentChild;
  t3RequestId?: string;
}

export interface AgentHost {
  name: HostName;
  // Whether a new agent can start on it from this Pi session.
  available(cwd: string, settings: Settings): boolean | Promise<boolean>;
  // Set on a host that makes a worktree agent's checkout itself: what becomes of
  // that checkout, for the agent's report.
  ownCheckout?: { removal: string };
  // Its prompt reaches pi's editor, which can drop an empty one, and the run would then never end.
  typesPrompt: boolean;
  // Undefined when this Pi session is outside the host and an RPC child can run
  // the agent instead. Throws when only the host can run it.
  launch(run: HostLaunch): Launched | undefined;
  policy: HostPolicy;
}

// An interactive pi asks whether to trust the project before it reports any status; the parent already decided.
const interactiveArgs = ({ base, flags, projectTrusted }: HostLaunch): string[] => [...base, ...flags, projectTrusted ? "--approve" : "--no-approve"];

const terminalOptions = ({ identity, settings, env, transcript, track }: HostLaunch) => ({
  cwd: identity.cwd,
  env: { ...env, PI_CODING_AGENT_DIR: settings.agentDir },
  graceMs: settings.killGraceMs,
  transcript,
  onStart: (pid: number) => track({ pid, pidStart: inspect(pid)?.start }),
});

const tabChild = (terminal: TabTerminal, run: HostLaunch) =>
  new TabChild(terminal, [run.settings.pi.command, ...interactiveArgs(run)], {
    ...terminalOptions(run),
    runId: randomUUID(),
    title: `${run.identity.description} (${run.identity.id})`,
    files: join(run.identity.sessionDir, run.identity.id),
  }, run.prompt);

const t3Host: AgentHost = {
  name: "t3",
  available: () => t3Session() !== undefined,
  ownCheckout: { removal: "T3 Code's cleanup settings decide when it is removed" },
  typesPrompt: false,
  launch({ identity, prompt, settings, onCheckout, track }) {
    const session = t3Session();
    if (!session) throw new Error(`Agent ${identity.id} runs in T3 Code; message it from a Pi session inside T3 Code.`);
    const threadId = identity.t3ThreadId;
    const t3RequestId = threadId ? undefined : randomUUID();
    const child = new T3Child(session, {
      title: identity.description,
      model: identity.model,
      thinking: identity.thinking,
      threadId,
      requestId: t3RequestId,
      onWorktree: identity.hostWorktree && onCheckout,
      graceMs: settings.killGraceMs,
      onStart: (task) => {
        identity.t3ThreadId = task.threadId;
        track({ t3TaskId: task.taskId });
      },
    }, threadId ? prompt : t3Brief(identity, prompt));
    return { child, t3RequestId };
  },
  policy: t3Policy,
};

const insideHc = (): boolean => Boolean(process.env.HC_TERMINAL_ID);

const hcHost: AgentHost = {
  name: "hc",
  available: insideHc,
  typesPrompt: true,
  launch(run) {
    if (!insideHc()) return undefined;
    const { identity, settings, prompt } = run;
    const envFile = join(identity.sessionDir, `${identity.id}.env`);
    return { child: new HcChild(identity.id, settings.pi.command, interactiveArgs(run), { ...terminalOptions(run), envFile }, prompt) };
  },
  policy: hcPolicy,
};

const rexHost: AgentHost = {
  name: "rex",
  available: () => rexSession() !== undefined,
  typesPrompt: true,
  launch(run) {
    const session = rexSession();
    return session && { child: tabChild(new RexTerminal(session, run.settings.hostCallMs), run) };
  },
  policy: terminalHeldByParent,
};

const orcaHost: AgentHost = {
  name: "orca",
  available(cwd, settings) {
    const session = orcaSession(projectRoot(cwd));
    return session !== undefined && opensTabs(session, settings.hostCallMs);
  },
  // Not "orca worktree ...": on Linux a bare orca is the screen reader.
  ownCheckout: { removal: "Orca keeps it until you remove the workspace, e.g. with the Orca CLI's worktree rm" },
  typesPrompt: true,
  launch(run) {
    const { identity, settings, onCheckout } = run;
    const session = orcaSession(identity.worktree?.repo ?? projectRoot(identity.cwd));
    const workspace = identity.hostWorktree?.id;
    const needsWorkspace = identity.hostWorktree !== undefined && !workspace;
    if (!session) {
      // Its cwd is still the parent's checkout until Orca makes the workspace, so no other host may run it.
      if (needsWorkspace) throw new Error(`Agent ${identity.id} has no Orca workspace yet; message it from a Pi session inside Orca.`);
      return undefined;
    }
    const tabSession = workspace ? { ...session, worktree: { id: workspace } } : session;
    const create = needsWorkspace ? { name: `agent-${identity.id}`, timeoutMs: settings.hostCreateMs, onWorktree: onCheckout } : undefined;
    return { child: tabChild(new OrcaTerminal(tabSession, settings.hostCallMs, create), run) };
  },
  policy: terminalHeldByParent,
};

const rpcHost = {
  name: "rpc",
  available: () => true,
  typesPrompt: false,
  launch({ identity, prompt, settings, base, flags, env, onActivity }) {
    const args = [...base, "--mode", "rpc", ...flags];
    return { child: new PiChild(settings.pi.command, args, { cwd: identity.cwd, env, exitGraceMs: settings.exitGraceMs, onActivity }, prompt) };
  },
  policy: processHeldByParent,
} satisfies AgentHost;

// In order of precedence: a new agent starts on the first one its sheet names and its session is inside.
export const HOSTS: Readonly<Record<HostName, AgentHost>> = { t3: t3Host, hc: hcHost, rex: rexHost, orca: orcaHost, rpc: rpcHost };

// A record with no host is an RPC child's, or one an earlier version wrote, which only had those.
export const hostNamed = (name: HostName = "rpc"): AgentHost => HOSTS[name];

// Runs the agent on its host, or as an RPC child outside it, and says which one took the run.
export function launchOn(host: AgentHost, run: HostLaunch): Launched & { host: HostName } {
  const launched = host.launch(run);
  return launched ? { ...launched, host: host.name } : { ...rpcHost.launch(run), host: "rpc" };
}
