import { existsSync } from "node:fs";

// How often terminateGroup checks whether the group's leader is gone.
const EXIT_POLL_MS = 50;

// Node's ENOTDIR names no path, and its ENOENT names the command even when the working directory is what is missing.
export function startError(e: unknown, command: string, cwd?: string): Error {
  const { code } = e as NodeJS.ErrnoException;
  const start = `cannot start ${command}${cwd === undefined ? "" : ` in ${cwd}`}`;
  if (code === "ENOTDIR") return new Error(`${start}: not a directory (ENOTDIR)`);
  if (code === "ENOENT" && cwd !== undefined && !existsSync(cwd)) return new Error(`${start}: no such directory (ENOENT)`);
  return e as Error;
}

// A process, or with a negative pid its whole group. EPERM means it exists
// under another user.
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {}
}

// SIGTERM to the group now, SIGKILL if `ours` still holds after the grace
// period. `ours` guards both signals, since a reused pid is not ours to signal.
// Resolves when the signal attempt ends, or earlier once the leader is gone,
// so no timer outlives it: a poll watches for that, and a caller whose `ours`
// fails once its run's `exited` settles passes it to end the wait at once. A
// restored orphan can retry if either identity check was unavailable during
// this attempt.
export function terminateGroup(pid: number, ours: () => boolean, graceMs: number, exited?: Promise<unknown>): Promise<void> {
  if (!ours()) return Promise.resolve();
  signalGroup(pid, "SIGTERM");
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      clearInterval(poll);
      resolve();
    };
    const timer = setTimeout(() => {
      if (ours()) signalGroup(pid, "SIGKILL");
      end();
    }, graceMs).unref();
    const poll = setInterval(() => !alive(pid) && end(), EXIT_POLL_MS).unref();
    const settled = () => !ours() && end();
    void exited?.then(settled, settled);
  });
}
