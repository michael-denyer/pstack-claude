// Registry of every runtime pstack ships to. Each harness lives in its own
// adapter module under tools/harnesses/<id>.mjs, owning its manifest,
// validator, model-names renderer, obligations, and generator hooks.
//
// `RUNTIMES` holds every non-Claude runtime in presentation order (which
// controls poteto-mode's Platform Adaptation sentence and bug-report options);
// `CLAUDE_CODE` sits beside them in `OBLIGED`.
import { SKILLS } from "./plugin.mjs";
import { harnessById } from "../installer/lib/harnesses.mjs";

import agy from "./harnesses/agy.mjs";
import { CLAUDE_CODE } from "./harnesses/claude.mjs";
import codex from "./harnesses/codex.mjs";
import copilot from "./harnesses/copilot.mjs";
import dsh from "./harnesses/dsh.mjs";
import freehand from "./harnesses/freehand.mjs";
import grok from "./harnesses/grok.mjs";
import kimi from "./harnesses/kimi.mjs";
import minimax from "./harnesses/minimax.mjs";
import muse from "./harnesses/muse.mjs";
import omp from "./harnesses/omp.mjs";
import opencode from "./harnesses/opencode.mjs";
import pi from "./harnesses/pi.mjs";
import pigo from "./harnesses/pigo.mjs";
import vibe from "./harnesses/vibe.mjs";
import { registryFaults as checkRegistry } from "./harnesses/obligations.mjs";

export const RUNTIMES = [codex, pi, copilot, muse, minimax, agy, omp, kimi, grok, dsh, opencode, vibe, freehand, pigo].map((runtime) => ({
  ...runtime,
  ...runtime.configureInstall?.(harnessById(runtime.install), runtime.install),
  tools: `${SKILLS}/poteto-mode/references/${runtime.mapping}`,
  notesHeader: `| Skill | On ${runtime.name} |`,
  preamble: runtime.preamble ?? (runtime.skillPreambles
    ? `On ${runtime.name}, read the [platform mapping](../poteto-mode/references/${runtime.mapping}), ` +
      "including its per-skill notes, before following this skill."
    : null),
}));

export const OBLIGED = [CLAUDE_CODE, ...RUNTIMES];

export const runtimeById = (id) => OBLIGED.find((subject) => subject.id === id);

export const registryFaults = (subjects = OBLIGED, profiles) => checkRegistry(subjects, profiles);

// poteto-mode's Platform Adaptation sentence points at each mapping in row
// order, so the order of RUNTIMES is the order a reader meets the runtimes.
export const PLATFORM_ADAPTATION_OPEN = "These skills use Claude Code tool names";

export function platformAdaptation() {
  const pointer = (runtime) => `On ${runtime.name}, ${runtime.readWith ?? "read"} [\`references/${runtime.mapping}\`](references/${runtime.mapping})`;
  const [first, ...rest] = RUNTIMES;
  return [
    `${PLATFORM_ADAPTATION_OPEN} (the \`Skill\` tool, the \`Agent\` tool, \`AskUserQuestion\`) and the Claude model names ` +
      "the `Agent` tool accepts, as each Models section lists them. On Claude Code they work as written.",
    `${pointer(first)} for the ${first.name} equivalent of a Claude tool, model, or skill named by these workflows.`,
    ...rest.map((runtime) => `${pointer(runtime)} instead.`),
    "Other runtimes can discover the same Agent Skills tree, but they must use their own tool, model, and " +
      "configuration equivalents. No one of these mappings is a cross-runtime map.",
  ].join(" ");
}

const englishList = (items, conj = "and") =>
  items.length <= 1 ? (items[0] ?? "") : items.length === 2 ? `${items[0]} ${conj} ${items[1]}` : `${items.slice(0, -1).join(", ")}, ${conj} ${items.at(-1)}`;

// Derived prose sentences stamped into README.md, docs/reference.md,
// setup-pstack, and the override sheet so adding a harness cannot leave a
// runtime list behind.
export function autoRoutingRuntimesSentence() {
  const names = OBLIGED.filter((r) => ["hook", "module", "prompt"].includes(r.routing)).map((r) => r.name);
  return `pstack provides automatic routing on ${englishList(names)}.`;
}

export function hookRoutingSentence() {
  const names = OBLIGED.filter((r) => r.routing === "hook").map((r) => r.name);
  return `${englishList(names)} use hooks for routing.`;
}

export function localCopySentence() {
  const names = RUNTIMES.filter((r) => r.install !== "skills" && harnessById(r.install).needsBundle).map((r) => r.name);
  return `No clone is needed for ${englishList([...names, "the shared skills directory"], "or")}, which install from a local copy of the plugin.`;
}

export function sessionHookRuntimesSentence() {
  const plugins = OBLIGED.filter((r) => r.sessionHookOff.form !== "none" && r.id !== "pi").map((r) => r.name);
  return `The \`session hook\` line applies to the ${englishList(plugins)} plugins and to the pstack Pi extension.`;
}

export function envOptOutPhrase(conj = "and") {
  const always = OBLIGED.filter((r) => r.envOptOut === "always").map((r) => r.name);
  const forwarded = OBLIGED.filter((r) => r.envOptOut === "if-forwarded").map((r) => r.name);
  return `on ${englishList(always, conj)}, ${conj} on ${englishList(forwarded, conj)} when the runtime passes the variable to its hooks`;
}

export function envOptOutSheetOnlyClause() {
  const blocked = OBLIGED.filter((r) => r.envOptOut === "blocked").map((r) => r.name);
  const sheetOnly = OBLIGED.filter((r) => r.envOptOut === "sheet-only").map((r) => r.name);
  return `${englishList(blocked)} passes its hooks a fixed set of variables, and the ${englishList(sheetOnly)} plugins read only the sheet`;
}

export function envOptOutSheetSentence() {
  return `Setting \`PSTACK_SESSION_HOOK=off\` in the environment also keeps the hook off ${envOptOutPhrase()}; ${envOptOutSheetOnlyClause()}.`;
}

// Each fact a row declares unknown instead of guessing, as "<runtime>: <field>: <why>",
// or "<runtime>: wakeUp: <when>: <why>" for a kind of session.
export const declaredUnknowns = () =>
  OBLIGED.flatMap((subject) => [
    ...(subject.windowsHook?.form === "unknown" ? [`${subject.name}: windowsHook: ${subject.windowsHook.why}`] : []),
    ...(subject.reflect?.unknown !== undefined ? [`${subject.name}: reflect: ${subject.reflect.unknown}`] : []),
    ...(subject.wakeUp ?? []).filter((entry) => entry.answer === "unknown").map((entry) => `${subject.name}: wakeUp: ${entry.when}: ${entry.why}`),
  ]);

// The runtimes that declare `tests` as a file proving what `session hook: off`
// does, as `cases` or, on Windows, as `windowsCases`.
export const sessionHookOffIn = (tests) =>
  OBLIGED.filter(({ sessionHookOff: off }) => off?.cases === tests || off?.windowsCases === tests).map((subject) => subject.name);

// The (runtime, reader) pairs that declare `tests` as the file running
// sheetCases against them, as `cases` or, on Windows, as `windowsCases`.
export const sheetReadersIn = (tests) =>
  OBLIGED.flatMap((subject) =>
    (Array.isArray(subject.sheetReaders) ? subject.sheetReaders : [])
      .filter((reader) => reader.cases === tests || reader.windowsCases === tests)
      .map((reader) => ({ runtime: subject.name, file: reader.file })),
  );
