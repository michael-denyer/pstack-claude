// One command to a terminal app's CLI. `name` is what its errors call the app.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

import { startError } from "./process.ts";

const execFileAsync = promisify(execFile);

// The command was still running at its time limit, so the app may have done what it asked, or may still do it.
export class NoAnswerError extends Error {}

export async function callCli(name: string, cli: string, args: string[], options: { cwd?: string; timeout: number }): Promise<string> {
  try {
    const { stdout } = await execFileAsync(cli, args, options);
    return stdout;
  } catch (e) {
    if ((e as { killed?: boolean }).killed) throw new NoAnswerError(`${name} ${args[0]} ${args[1]} did not answer within ${options.timeout / 1000} s`);
    throw startError(e, cli, options.cwd);
  }
}

export async function askCli<T extends TSchema>(schema: T, name: string, cli: string, args: string[], options: { cwd?: string; timeout: number }): Promise<Static<T>> {
  const stdout = await callCli(name, cli, args, options);
  let answer: unknown;
  try {
    answer = JSON.parse(stdout);
  } catch {}
  if (!Value.Check(schema, answer)) throw new Error(`${name} ${args[0]} ${args[1]} answered: ${stdout.trim().slice(0, 300)}`);
  return answer;
}
