import { code } from "../plugin.mjs";
import { panelSkills, roleSkills } from "./shared.mjs";

export function dshModelNamesSection(models) {
  return (
    "DSH selects providers, models, and reasoning efforts through its current deployment. " +
    "Do not pass Claude Code model aliases to DSH or use the Pi/Copilot mapping merely because the parent model comes from that provider. " +
    "Use `list_subagent_models` when exposed: first list providers, then models for a provider, then efforts for the exact provider/model pair. " +
    "Without that tool, use the deployment's model settings or omit unsupported selectors. Pass `provider`, `model`, and " +
    "`reasoning_effort` only when the live delegation schema accepts them; omit all selectors to use its documented defaults.\n\n" +
    `Roles used by ${roleSkills(models).map(code).join(", ")} are prompt responsibilities, not DSH model IDs or built-in agent types. ` +
    `Diverse-model panels (${panelSkills(models)}) require distinct available model families; report when that is unavailable. ` +
    "Do not manufacture diversity by relabeling the same model.\n\n" +
    "This skills-only integration has no automatic per-role sheet reader. `setup-pstack` uses the " +
    "native delegation defaults, as its Other runtimes table describes."
  );
}

export default {
  id: "dsh",
  install: "skills",
  name: "DeepSeek Harness",
  routing: "none",
  envOptOut: "none",
  mapping: "dsh-tools.md",
  modelNames: dshModelNamesSection,
  windowsHook: { form: "none", why: "no hook: the skills-only integration ships the skill tree and nothing that runs" },
  sheetReaders: { none: "no sheet reader: dsh-tools.md says this integration has no automatic per-role sheet reader" },
  reflect: { unknown: "dsh-tools.md has no reflect row and names no folder DeepSeek Harness loads project skills from" },
  sessionHookOff: { form: "none", why: "no hook: the skills-only integration ships the skill tree and nothing that runs" },
  wakeUp: [
    {
      when: "any session",
      answer: "unknown",
      why: "dsh-tools.md does not show that a `schedule_create` run returns to this session",
      stated: "so count the session as unable to wake itself",
    },
  ],
  // Skills-only: the filesystem provider reads the shared tree; no native
  // plugin manifest or host package dependencies are needed.
  hookSources: () => [],
};
