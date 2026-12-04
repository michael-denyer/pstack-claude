// The system prompt sections the extension sets on every agent start.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sheetCasesFor } from "../session-hook-sheets.mjs";
import { pluginRoot, useWorld } from "./harness.mjs";

const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");
// Every pstack:<name> in the mandate is a skill, which Pi lists by its bare name.
const piMandate = mandate.replaceAll("pstack:", "");
const piTools = join(pluginRoot, "skills/poteto-mode/references/pi-tools.md");
const always = {
  "pstack-parallel-calls":
    "If you intend to call multiple tools and there are no dependencies between the calls, make all of the independent calls in the same response, otherwise you MUST wait for previous calls to finish first to determine the dependent values.",
  "pstack-pi-tools": `pstack skills are written for Claude Code. When one names a Claude Code tool (Agent, Skill, AskUserQuestion, Bash), a bundled skill, or a Claude model, read ${piTools} for the Pi equivalent before following it.`,
};

const setup = useWorld();

async function sectionsAfterStart(pi, ctx) {
  const event = { prompt: "hi", systemPrompt: "", systemPromptOptions: { sections: {} } };
  await pi.emit("before_agent_start", event, ctx);
  return event.systemPromptOptions.sections;
}

describe("before_agent_start", () => {
  test("injects the mandate when there is no sheet", async () => {
    const { pi, ctx } = setup();
    expect(await sectionsAfterStart(pi, ctx)).toEqual({ ...always, "pstack-session-start": piMandate });
  });

  test("injects the mandate and the full sheet on every agent start", async () => {
    const sheet = "arena runners: opus, fable, sonnet\nsession hook: on\n";
    const { pi, ctx } = setup({ sheet });
    for (let i = 0; i < 2; i++) {
      expect(await sectionsAfterStart(pi, ctx)).toEqual({ ...always, "pstack-session-start": piMandate, "pstack-models": sheet });
    }
  });

  test("session hook: off drops the mandate but keeps the sheet and the tool mapping pointer", async () => {
    const sheet = "swarm workers: opus\nsession hook: off\n";
    const { pi, ctx } = setup({ sheet });
    expect(await sectionsAfterStart(pi, ctx)).toEqual({ ...always, "pstack-models": sheet });
  });

  for (const { name, sheet, off } of sheetCasesFor("Pi", "plugins/pstack/pi/config.ts", "tests/pi/prompt.test.mjs")) {
    test(`${off ? "drops" : "keeps"} the mandate when the sheet has ${name}`, async () => {
      const { pi, ctx } = setup({ sheet });
      const sections = await sectionsAfterStart(pi, ctx);
      expect(sections["pstack-session-start"]).toBe(off ? undefined : piMandate);
    });
  }

  test("a child pi gets the sheet but not the mandate", async () => {
    const sheet = "swarm workers: opus\n";
    const { pi, ctx } = setup({ sheet, settings: { depth: 1 } });
    expect(await sectionsAfterStart(pi, ctx)).toEqual({ ...always, "pstack-models": sheet });
  });

  test("the mandate names each pstack skill by the bare name Pi lists it under", async () => {
    const { pi, ctx } = setup();
    const section = (await sectionsAfterStart(pi, ctx))["pstack-session-start"];
    const skills = [...mandate.matchAll(/pstack:([a-z0-9-]+)/g)].map(([, name]) => name);
    expect(skills).toEqual(["poteto-mode", "tdd", "architect", "how", "why", "arena", "interrogate"]);
    expect(section).not.toContain("pstack:");
    for (const name of skills) {
      expect(section).toContain(`\`${name}\``);
      expect(readFileSync(join(pluginRoot, "skills", name, "SKILL.md"), "utf8")).toContain(`name: ${name}`);
    }
  });

  test("on omo, which has no sections map, appends the sections to the turn's system prompt", async () => {
    const { pi, ctx } = setup();
    const results = await pi.emit("before_agent_start", { prompt: "hi", systemPrompt: "base", systemPromptOptions: {} }, ctx);
    const sections = Object.values({ ...always, "pstack-session-start": piMandate });
    expect(results.find((r) => r?.systemPrompt)).toEqual({ systemPrompt: ["base", ...sections].join("\n\n") });
  });

  test("on omo, a preview of the next turn's system prompt gets the sections that turn gets", async () => {
    const { pi, ctx } = setup();
    const event = { systemPrompt: "base", systemPromptOptions: {} };
    const [preview] = await pi.emit("before_agent_start", { ...event, prompt: "", preview: true }, ctx);
    const [turn] = await pi.emit("before_agent_start", { ...event, prompt: "hi" }, ctx);
    expect(turn.systemPrompt).toContain(piMandate);
    expect(preview).toEqual(turn);
  });

  test("the tool mapping pointer names the installed pi-tools.md, which exists", async () => {
    const { pi, ctx } = setup();
    expect((await sectionsAfterStart(pi, ctx))["pstack-pi-tools"]).toContain(piTools);
    expect(readFileSync(piTools, "utf8")).toContain("# Pi tool mapping");
  });
});
