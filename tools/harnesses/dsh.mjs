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
  preamble:
    "On DeepSeek Harness, read the [platform mapping](../poteto-mode/references/dsh-tools.md), including its per-skill notes, " +
    "before following this skill. If the relative link is missing, find `poteto-mode` in the skill catalog and open " +
    "`references/dsh-tools.md` from its directory.",
  modelNames: dshModelNamesSection,
  windowsHook: { form: "none", why: "no hook: the skills-only integration ships the skill tree and nothing that runs" },
  sheetReaders: { none: "no sheet reader: dsh-tools.md says this integration has no automatic per-role sheet reader" },
  reflect: {
    folder: "`.agents/skills/<skill>/`",
    stated: "the repository's `.agents/skills/<skill>/` for a project copy",
  },
  sessionHookOff: { form: "none", why: "no hook: the skills-only integration ships the skill tree and nothing that runs" },
  wakeUp: [
    {
      when: "a non-delegated SDK session with the schedule tools and an explicit scheduling request",
      answer: "able",
      stated: "Count a non-delegated SDK session with the schedule tools and such a request as able to wake itself while a Host runs",
      evidence:
        "apps/cli/tests/profiles/sdk/schedule-resume.e2e.ts L12-L73 and docs/subsystems/schedule.md L125-L142 " +
        "in deepseek-ai/deepseek-harness at dsh-v0.3.0-rc.4, read and not run",
    },
    {
      when: "a session in any other profile with the schedule tools",
      answer: "unknown",
      why:
        "apps/web/tests/schedule-after.e2e.ts at dsh-v0.3.0-rc.4 delivers to a web session that is still loaded, " +
        "and docs/user/guide/schedule.md L80 describes a delivery after a Host restart that no test read here covers outside the SDK profile",
      stated: "in any other profile, or when you cannot tell which one this is, count the session as unable to wake itself",
    },
    {
      when: "a session without the schedule tools or an explicit scheduling request, or a delegated subagent",
      answer: "unable",
      stated: "Without the schedule tools, in a delegated session, or without an explicit scheduling request, count the session as unable to wake itself",
      evidence: "packages/schedule/tool-schedule/README.md in deepseek-ai/deepseek-harness at dsh-v0.3.0-rc.4, read and not run",
    },
  ],
  // Skills-only: the filesystem provider reads the shared tree; no native
  // plugin manifest or host package dependencies are needed.
  hookSources: () => [],
};
