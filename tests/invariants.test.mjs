// Proves each static layout invariant still fails when it should. A check
// that quietly matches nothing looks identical to a pass, and that already
// happened once (the 0.9.10 quad check hunted a retired slug for a whole
// release), so every check gets a fixture that must trip it.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { agentSkills, validatePluginLayout } from "../tools/generate.mjs";
import { pluginAgents } from "../tools/plugin-layout.mjs";

const shippedAgents = pluginAgents(fileURLToPath(new URL("../plugins/pstack", import.meta.url))).map(({ name }) => name);

function skill(root, name, front, body = "body\n") {
  mkdirSync(join(root, "skills", name), { recursive: true });
  writeFileSync(
    join(root, "skills", name, "SKILL.md"),
    `---\nname: ${name}\ndescription: fixture\n${front}---\n\n${body}`,
  );
}

function agent(root, name) {
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "agents", `${name}.md`), `---\nname: ${name}\ndescription: fixture\n---\n`);
}

const fixtures = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function plugin(mutate = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "invariants-"));
  fixtures.push(root);
  skill(root, "good", "");
  skill(root, "principle-good", "user-invocable: false\n");
  mutate(root);
  return root;
}

const check = (root) => {
  agentSkills(join(root, "skills"));
  validatePluginLayout(root, pluginAgents(root));
};

describe("static plugin invariants", () => {
  test("a clean tree passes", () => {
    expect(() => check(plugin())).not.toThrow();
  });

  test("a commands/ directory fails", () => {
    const root = plugin((r) => mkdirSync(join(r, "commands"), { recursive: true }));
    expect(() => check(root)).toThrow("plugins/pstack/commands/ exists");
  });

  test("a root plugin.json fails", () => {
    const root = plugin((r) => writeFileSync(join(r, "plugin.json"), "{}\n"));
    expect(() => check(root)).toThrow("plugins/pstack/plugin.json exists");
  });

  test("an agents list in the Claude plugin manifest fails", () => {
    const root = plugin((r) => {
      mkdirSync(join(r, ".claude-plugin"), { recursive: true });
      writeFileSync(join(r, ".claude-plugin/plugin.json"), '{"agents": ["./agents/a.md"]}\n');
    });
    expect(() => check(root)).toThrow('has an "agents" list');
  });

  test("disable-model-invocation on a skill fails and names the file", () => {
    const root = plugin((r) => skill(r, "flagged", "disable-model-invocation: true\n"));
    expect(() => check(root)).toThrow(/skills\/flagged\/SKILL\.md: disable-model-invocation: true breaks/);
  });

  test("a principle leaf missing user-invocable: false fails", () => {
    const root = plugin((r) => skill(r, "principle-visible", ""));
    expect(() => check(root)).toThrow(/principle-visible\/SKILL\.md: principle leaves carry user-invocable: false/);
  });

  test("a principle leaf carrying disable-model-invocation fails", () => {
    const root = plugin((r) => skill(r, "principle-dead", "user-invocable: false\ndisable-model-invocation: true\n"));
    expect(() => check(root)).toThrow(/principle-dead\/SKILL\.md: disable-model-invocation/);
  });

  test("a skill dispatching a plugin agent by its bare name fails and names the site", () => {
    const root = plugin((r) => {
      agent(r, "poteto-agent");
      skill(r, "caller", "", 'Spawn with `subagent_type: "poteto-agent"`.\n');
    });
    expect(() => check(root)).toThrow(
      'skills/caller/SKILL.md:6: subagent_type: "poteto-agent" (use "pstack:poteto-agent")',
    );
  });

  test.each([
    "subagent_type: poteto-agent",
    "subagent_type: 'poteto-agent'",
    "subagent_type: `poteto-agent`",
    'subagent_type:"poteto-agent"',
    '"subagent_type": "poteto-agent"',
  ])("a bare dispatch spelled %s fails and names the site", (line) => {
    const root = plugin((r) => {
      agent(r, "poteto-agent");
      skill(r, "caller", "", `Spawn with ${line}.\n`);
    });
    expect(() => check(root)).toThrow('skills/caller/SKILL.md:6: subagent_type: "poteto-agent" (use "pstack:poteto-agent")');
  });

  test.each([
    "- `subagent_type`: `NAME`",
    'Agent(subagent_type="NAME", prompt=...)',
    "**subagent_type**: NAME",
    '{\\"subagent_type\\": \\"NAME\\"}',
    "'subagent_type': 'NAME'",
    '"subagent_type" : "NAME"',
    "subagent_type: **NAME**",
    'Use\\nsubagent_type: "NAME"',
    '"prompt": "Dispatch:\\nsubagent_type: \\"NAME\\""',
  ])("a bare dispatch spelled %s fails for every shipped agent", (spelling) => {
    expect(shippedAgents.length).toBeGreaterThan(0);
    const root = plugin((r) => shippedAgents.forEach((name) => agent(r, name)));
    for (const name of shippedAgents) {
      skill(root, "caller", "", `${spelling.replace("NAME", name)}\n`);
      expect(() => check(root)).toThrow(`skills/caller/SKILL.md:6: subagent_type: "${name}" (use "pstack:${name}")`);
    }
  });

  test.each([
    'subagent_type: "pstack:poteto-agent"',
    "subagent_type: pstack:poteto-agent",
    "subagent_type: `pstack:poteto-agent`",
    'subagent_type: "poteto-agent-extra"',
    "subagent_type: poteto-agent_v2",
    "subagent_type: poteto-agent.local",
    "subagent_type: poteto-agentX",
    "subagent_type: poteto-agent.2",
    "subagent_type: poteto-agent-extra_v2",
    "subagent_type: poteto-agent-extra.local",
    "my_subagent_type: poteto-agent",
    "my\\_subagent_type: poteto-agent",
    "presubagent_type: poteto-agent",
  ])("a namespaced, longer, or differently keyed dispatch %s passes", (line) => {
    const root = plugin((r) => {
      agent(r, "poteto-agent");
      skill(r, "caller", "", `Spawn with ${line}.\n`);
    });
    expect(() => check(root)).not.toThrow();
  });

  test("an unresolved sync conflict in any plugin file fails and names each marker line", () => {
    const root = plugin((r) => {
      mkdirSync(join(r, "skills/good/scripts"), { recursive: true });
      writeFileSync(
        join(r, "skills/good/scripts/run.sh"),
        "echo\n<<<<<<< local\necho port\n||||||| base\necho\n=======\necho upstream\n>>>>>>> upstream\n",
      );
    });
    expect(() => check(root)).toThrow(
      /skills\/good\/scripts\/run\.sh:2: <<<<<<< local\n.*run\.sh:4: \|{7} base\n.*run\.sh:6: =======\n.*run\.sh:8: >>>>>>> upstream/,
    );
  });

  test("the body of a skill may mention the flag in prose", () => {
    const root = plugin();
    writeFileSync(
      join(root, "skills/good/SKILL.md"),
      "---\nname: good\ndescription: fixture\n---\n\nNever set disable-model-invocation: true on a skill.\n",
    );
    expect(() => check(root)).not.toThrow();
  });
});
