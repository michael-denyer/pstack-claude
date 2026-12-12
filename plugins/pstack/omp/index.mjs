import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { isSessionHookOff, readSheetText } from "../lib/model-sheet.mjs";
import { modelRefusal } from "./model-guard.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mandate = readFileSync(join(root, "hooks", "session-start-context.md"), "utf8");
const marker = "[pstack OMP instructions]";
const adapter = `${marker}
A pstack skill's URL is skill://pstack/<name> when OMP's skill list names pstack/<name>, and skill://<name> otherwise; read a file inside it as that URL followed by /<path>. Before following a pstack skill, read skill://poteto-mode/references/omp-tools.md, or skill://pstack/poteto-mode/references/omp-tools.md when the list names pstack/poteto-mode, for OMP tool and model mappings. Resolve every pstack:<name> skill in the following instructions by reading its URL. For example, read skill://poteto-mode for pstack:poteto-mode, or skill://pstack/poteto-mode when the list names pstack/poteto-mode. Do not read pstack skills by their absolute install path, which can sit in a folder the user restricted.`;

function instructions(routed) {
  return routed ? `${adapter}\n${mandate}` : adapter;
}

function routingOff() {
  return isSessionHookOff(readSheetText(join(homedir(), ".omp", "pstack-models.md")));
}

export default function pstack(omp) {
  omp.on("tool_call", (event) => {
    if (event.toolName !== "task") return undefined;
    const reason = modelRefusal(event.input, readSheetText(join(homedir(), ".omp", "pstack-models.md")));
    return reason ? { block: true, reason } : undefined;
  });
  omp.on("before_agent_start", (event, ctx) => {
    if (event.systemPrompt.some((section) => section.includes(marker))) return;
    return { systemPrompt: [...event.systemPrompt, instructions(ctx.agent.kind === "main" && !routingOff())] };
  });
}
