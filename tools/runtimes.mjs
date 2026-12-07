// Registry of every runtime pstack ships to. Each harness lives in its own
// adapter module under tools/harnesses/<id>.mjs, owning its manifest,
// validator, model-names renderer, obligations, and generator hooks.
//
// `RUNTIMES` holds every non-Claude runtime in presentation order (which
// controls poteto-mode's Platform Adaptation sentence and bug-report options);
// `CLAUDE_CODE` sits beside them in `OBLIGED`.
import { SKILLS } from "./plugin.mjs";
import { harnessById } from "../installer/lib/harnesses.mjs";

import agy, { AGY_HOOKS, agyModelNamesSection, validateAgyManifest } from "./harnesses/agy.mjs";
import { CLAUDE_CODE } from "./harnesses/claude.mjs";
import codex, { codexModelNamesSection, validateCodexMarketplace } from "./harnesses/codex.mjs";
import copilot, { copilotModelNamesSection, validateCopilotManifest } from "./harnesses/copilot.mjs";
import dsh, { dshModelNamesSection } from "./harnesses/dsh.mjs";
import freehand from "./harnesses/freehand.mjs";
import grok, { grokModelNamesSection, validateGrokPlugin } from "./harnesses/grok.mjs";
import kimi, { kimiModelNamesSection, validateKimiManifest } from "./harnesses/kimi.mjs";
import minimax, { MINIMAX_MANIFESTS, minimaxModelNamesSection, validateMiniMaxPackage } from "./harnesses/minimax.mjs";
import muse, { MUSE_HOOKS, museModelNamesSection, stampMuseManifest, validateMuseManifest } from "./harnesses/muse.mjs";
import omp, { ompModelNamesSection, validateOmpPackage } from "./harnesses/omp.mjs";
import opencode, { openCodeModelNamesSection, validateOpenCodePackage } from "./harnesses/opencode.mjs";
import pi, { piModelNamesSection, validatePiPackage } from "./harnesses/pi.mjs";
import vibe, { validateVibeBuild, vibeAgentToml, vibeDescription, vibeModelNamesSection } from "./harnesses/vibe.mjs";

import {
  obligationFaults,
  registryFaults as checkRegistry,
  renderWakeUpVerdicts,
  SESSION_HOOK_OFF_FORMS,
  WAKE_UP_ANSWERS,
  WINDOWS_COMMAND_FORMS,
  WINDOWS_HOOK_FORMS,
  windowsSessionStart,
} from "./harnesses/obligations.mjs";
import { roleSkills, SESSION_START_STATUS } from "./harnesses/shared.mjs";

export {
  AGY_HOOKS,
  agyModelNamesSection,
  CLAUDE_CODE,
  codexModelNamesSection,
  copilotModelNamesSection,
  dshModelNamesSection,
  grokModelNamesSection,
  kimiModelNamesSection,
  MINIMAX_MANIFESTS,
  minimaxModelNamesSection,
  MUSE_HOOKS,
  museModelNamesSection,
  obligationFaults,
  ompModelNamesSection,
  openCodeModelNamesSection,
  piModelNamesSection,
  renderWakeUpVerdicts,
  roleSkills,
  SESSION_HOOK_OFF_FORMS,
  SESSION_START_STATUS,
  stampMuseManifest,
  validateAgyManifest,
  validateCodexMarketplace,
  validateCopilotManifest,
  validateGrokPlugin,
  validateKimiManifest,
  validateMiniMaxPackage,
  validateMuseManifest,
  validateOmpPackage,
  validateOpenCodePackage,
  validatePiPackage,
  validateVibeBuild,
  vibeAgentToml,
  vibeDescription,
  vibeModelNamesSection,
  WAKE_UP_ANSWERS,
  WINDOWS_COMMAND_FORMS,
  WINDOWS_HOOK_FORMS,
  windowsSessionStart,
};

export const RUNTIMES = [codex, pi, copilot, muse, minimax, agy, omp, kimi, grok, dsh, opencode, vibe, freehand].map((runtime) => ({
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
  const pointer = (runtime) => `On ${runtime.name}, read [\`references/${runtime.mapping}\`](references/${runtime.mapping})`;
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

// Derived prose sentences stamped into README.md, setup-pstack, and the
// override sheet so adding a harness cannot leave a runtime list behind.
export function autoRoutingRuntimesSentence() {
  const names = OBLIGED.filter((r) => ["hook", "module", "prompt"].includes(r.routing)).map((r) => r.name);
  return `pstack provides automatic routing on ${englishList(names)}.`;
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
