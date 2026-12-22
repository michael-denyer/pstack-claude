// The sync's registry files: the substitution rules and denylist, the upstream
// pins, and the declared forks.
import { describe, expect, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  applySubstitutions,
  denylistHits,
  parseForks,
  parseUpstream,
  parseRule,
  parseSubstitutions,
  syncComponent,
  unmatchedRules,
} from "../tools/sync.mjs";
import { RULES, tree, useSyncFixtures } from "./sync-fixtures.mjs";

useSyncFixtures();

describe("applySubstitutions", () => {
  test("rewrites Cursor primitives and counts per rule", () => {
    const { text, counts } = applySubstitutions(
      "Use the `Task` tool, then AskQuestion. Skills live in .cursor/skills/.",
      RULES.substitutions,
    );
    expect(text).toBe("Use the `Agent` tool, then AskUserQuestion. Skills live in .claude/skills/.");
    expect(counts.get("AskQuestion")).toBe(1);
  });

  test("leaves AskUserQuestion alone", () => {
    const { text } = applySubstitutions("Prefer AskUserQuestion here.", RULES.substitutions);
    expect(text).toBe("Prefer AskUserQuestion here.");
  });

  test("the override sheet path becomes the port's sheet name", () => {
    const { text } = applySubstitutions(
      "Use `arena runners` from `~/.cursor/rules/pstack-models.mdc` when present.",
      RULES.substitutions,
    );
    expect(text).toBe("Use `arena runners` from `pstack-models.md` when present.");
  });

  test("the driver-skill and model-default phrases rewrite as the port writes them", () => {
    const { text } = applySubstitutions(
      [
        "Capture a trace via the matching control skill.",
        "Reproduce via the control skill.",
        "Drive via the relevant control skill and through its control skill.",
        "<control skill path> and the control skill's commands",
        "Multiple `Task` calls in the Task tool.",
      ].join("\n"),
      RULES.substitutions,
    );
    expect(text).toBe(
      [
        "Capture a trace via the matching driver skill.",
        "Reproduce via the driver skill.",
        "Drive via the relevant driver skill and through its driver skill.",
        "<driver skill path> and the driver skill's commands",
        "Multiple `Agent` calls in the `Agent` tool.",
      ].join("\n"),
    );
  });

  test("a playbook model default points at poteto-mode's Models section, whatever the slug", () => {
    const line = (slug) => `your configured hillclimb model (default \`${slug}\`)`;
    for (const slug of ["grok-4.7-xhigh-fast", "claude-fable-5-1-thinking-max", "gpt-6-sol-max"]) {
      expect(applySubstitutions(line(slug), RULES.substitutions, "skills/poteto-mode/playbooks/hillclimb.md").text).toBe(
        "your configured hillclimb model (default in poteto-mode's Models section)",
      );
    }
    expect(applySubstitutions("(default `true`)", RULES.substitutions, "skills/reflect/SKILL.md").text).toBe(
      "(default `true`)",
    );
  });

  test("every rule's replacement is free of the denylist", () => {
    for (const rule of RULES.substitutions) {
      expect(denylistHits("rule", rule.replacement, RULES.denylist)).toEqual([]);
    }
  });

  test("no rule rewrites another rule's output", () => {
    for (const rel of ["skills/x/SKILL.md", "skills/poteto-mode/playbooks/x.md"]) {
      for (const rule of RULES.substitutions) {
        expect(applySubstitutions(rule.replacement, RULES.substitutions, rel).text).toBe(rule.replacement);
      }
    }
  });

  // One upstream sentence per rule that reaches more than one upstream file,
  // and the one form the port writes for it.
  test.each([
    [
      "skills/how/SKILL.md",
      "If the Task tool rejects a slug, use the default and say so.",
      "If the `Agent` tool rejects a slug, use the default and say so.",
    ],
    [
      "skills/how/SKILL.md",
      "Once all explorers have returned, spawn one Task subagent to synthesize their findings into one explanation:",
      "Once all explorers have returned, spawn one `Agent` subagent to synthesize their findings into one explanation:",
    ],
    [
      "skills/arena/SKILL.md",
      "Families go by prefix, and the longest match wins: `claude-fable-*`, `claude-*`, and `gemini-*`, after dropping a leading `cursor-`. Any other slug's family is its text before the first hyphen.",
      "Families go by model name, such as Opus, Fable, or Sonnet.",
    ],
    [
      "skills/setup-pstack/SKILL.md",
      "One runner is claude-opus-5-5-xhigh and one is gpt-5.5-high-fast. The last is grok-4.7-medium-fast.",
      "One runner is <slug> and one is <slug>. The last is <slug>.",
    ],
    [
      "skills/reflect/SKILL.md",
      "One message, three `Task` calls, `subagent_type: generalPurpose`, with `model` set as below.",
      'One message, three `Agent` calls, `subagent_type: "general-purpose"`, with `model` set as below.',
    ],
    [
      "skills/reflect/references/judgment-reviewer.md",
      "plugin-installed paths under `~/.cursor/plugins/`)\n- `Task` prompts that name a skill path",
      "plugin-installed paths under `${CLAUDE_CODE_PLUGIN_CACHE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins}/`)\n- `Agent` prompts that name a skill path",
    ],
    [
      "skills/show-me-your-work/SKILL.md",
      "Read this run's transcript under the active workspace's `agent-transcripts/` directory (the system prompt names the path). Don't glob across `~/.cursor/projects/*/`.",
      "Read this run's transcript under Claude Code's per-project transcripts directory at `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/<encoded-cwd>/`, which `node <plugin>/skills/reflect/scripts/claude-project-dir.mjs` prints. Don't glob across `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/`.",
    ],
    [
      "skills/poteto-mode/playbooks/eval.md",
      "Read each candidate's local transcript under the active workspace's `agent-transcripts/` directory (the system prompt names this path).",
      "Read each candidate's local transcript under Claude Code's per-project transcripts directory at `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/<encoded-cwd>/`, which `node <plugin>/skills/reflect/scripts/claude-project-dir.mjs` prints.",
    ],
    [
      "skills/poteto-mode/playbooks/multi-phase-plan.md",
      'Explore in subagents with `subagent_type: "poteto-agent"` and an explicit model.',
      'Explore in subagents with `subagent_type: "pstack:poteto-agent"` and an explicit model.',
    ],
    [
      "skills/automate-me/SKILL.md",
      "an inline mining pass, Cursor's built-in `create-skill` (authoring), and the **unslop** skill. Use Cursor's built-in `create-skill` skill to author the skill. Follow `create-skill`'s YAML rules.",
      "an inline mining pass, the **plugin-dev:skill-development** skill (authoring), and the **unslop** skill. Use the **plugin-dev:skill-development** skill to author the skill. Follow `plugin-dev:skill-development`'s YAML rules.",
    ],
    [
      "skills/poteto-mode/playbooks/authoring-a-skill.md",
      "1. Use the **create-skill** skill (Cursor's built-in for authoring SKILL.md files).",
      "1. Use the **plugin-dev:skill-development** skill (Claude Code's authoring guidance for SKILL.md files).",
    ],
    [
      "skills/poteto-mode/playbooks/autonomous-run.md",
      "Pick the wake mechanism using Cursor's `/loop` command (a built-in, not a pstack skill).",
      "Pick the wake mechanism using Claude Code's `loop` skill (a built-in, not a pstack skill).",
    ],
    [
      "skills/poteto-mode/playbooks/babysit.md",
      "This playbook replaces Cursor's built-in babysit skill for these requests.",
      "This playbook replaces the bundled **babysit** skill for these requests.",
    ],
    [
      "agents/poteto-agent.md",
      "search `~/.cursor/plugins/` for a file whose path ends in `skills/poteto-mode/SKILL.md`. If more than one file matches, use the copy whose `.cursor-plugin/plugin.json` has the highest `version`.",
      "search `${CLAUDE_CODE_PLUGIN_CACHE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins}/` for a file whose path ends in `skills/poteto-mode/SKILL.md`. If more than one file matches, use the copy whose `.claude-plugin/plugin.json` has the highest `version`.",
    ],
  ])("%s: an upstream sentence takes the port's one form", (rel, upstream, port) => {
    const { text } = applySubstitutions(upstream, RULES.substitutions, rel);
    expect(text).toBe(port);
    expect(denylistHits(rel, text, RULES.denylist)).toEqual([]);
  });
});

describe("parseSubstitutions", () => {
  const rule = (fields) => ({ replacement: "X", rationale: "fixture", ...fields });

  test("a misspelled field fails naming the rule instead of matching everywhere", () => {
    expect(() => parseRule(rule({ patern: "a" }), 3)).toThrow('substitutions[3]: unknown field "patern"');
    expect(() => parseRule(rule({ pattern: "a", file: "^skills/" }), 0)).toThrow('unknown field "file"');
  });

  test("a null or non-object rule fails naming the entry instead of a bare TypeError", () => {
    expect(() => parseRule(null, 4)).toThrow("substitutions[4]: must be an object");
    expect(() => parseRule(undefined, 1)).toThrow("substitutions[1]: must be an object");
    expect(() => parseRule(["pattern"], 0)).toThrow("substitutions[0]: must be an object");
    expect(() => parseRule("Cursor", 2)).toThrow("substitutions[2]: must be an object");
    expect(() => parseSubstitutions({ substitutions: [null], denylist: [] })).toThrow(
      "substitutions[0]: must be an object",
    );
  });

  test("a non-array substitutions or denylist fails naming the field instead of a bare TypeError", () => {
    expect(() => parseSubstitutions(null)).toThrow("substitutions.json: must be an object");
    expect(() => parseSubstitutions([])).toThrow("substitutions.json: must be an object");
    expect(() => parseSubstitutions({})).toThrow("substitutions: must be an array");
    expect(() => parseSubstitutions({ substitutions: null })).toThrow("substitutions: must be an array");
    expect(() => parseSubstitutions({ substitutions: {} })).toThrow("substitutions: must be an array");
    expect(() => parseSubstitutions({ substitutions: [], denylist: null })).toThrow("denylist: must be an array");
    expect(() => parseSubstitutions({ substitutions: [], denylist: {} })).toThrow("denylist: must be an array");
    expect(parseSubstitutions({ substitutions: [] })).toEqual({ substitutions: [], denylist: [] });
  });

  test("a rule needs exactly one matcher, a replacement, and a rationale", () => {
    expect(() => parseRule(rule({}), 0)).toThrow("exactly one of a non-empty pattern or regex");
    expect(() => parseRule(rule({ pattern: "a", regex: "a" }), 0)).toThrow("exactly one");
    expect(() => parseRule(rule({ pattern: "" }), 0)).toThrow("exactly one");
    expect(() => parseRule({ pattern: "a", rationale: "fixture" }, 0)).toThrow("needs a replacement string");
    expect(() => parseRule({ pattern: "a", replacement: "X" }, 0)).toThrow("needs a rationale");
  });

  test("an invalid regex or files regex fails naming the rule and the source", () => {
    expect(() => parseRule(rule({ regex: "a(" }), 7)).toThrow('substitutions[7]: regex "a(" is not a valid regex');
    expect(() => parseRule(rule({ pattern: "a", files: "^skills/[" }), 2)).toThrow(
      'substitutions[2]: files "^skills/[" is not a valid regex',
    );
  });

  test("a denylist entry needs exactly one matcher and a hint, and a bad regex names the entry", () => {
    const empty = { substitutions: [], denylist: [{ hint: "x" }] };
    expect(() => parseSubstitutions(empty)).toThrow(
      "denylist[0]: needs exactly one of a non-empty token or regex",
    );
    expect(() => parseSubstitutions({ substitutions: [], denylist: [{ token: "a", regex: "a", hint: "x" }] })).toThrow(
      "exactly one of a non-empty token or regex",
    );
    expect(() => parseSubstitutions({ substitutions: [], denylist: [{ token: "", hint: "x" }] })).toThrow(
      "exactly one of a non-empty token or regex",
    );
    expect(() => parseSubstitutions({ substitutions: [], denylist: [{ token: "a" }] })).toThrow("denylist[0]: needs a hint");
    expect(() => parseSubstitutions({ substitutions: [], denylist: [{ tokn: "a", hint: "x" }] })).toThrow(
      'denylist[0]: unknown field "tokn"',
    );
    expect(() => parseSubstitutions({ substitutions: [], denylist: [{ regex: "a(", hint: "x" }] })).toThrow(
      'denylist[0]: regex "a(" is not a valid regex',
    );
    const { denylist } = parseSubstitutions({ substitutions: [], denylist: [{ token: "Cursor", hint: "rewrite it" }] });
    expect(denylistHits("f.md", "no\nCursor here\nok", denylist)).toEqual([
      'f.md:2: "Cursor" — rewrite it',
    ]);
  });

  test("a pattern that contains an earlier rule's pattern fails, since it could never match", () => {
    const generic = rule({ pattern: "`Task`", replacement: "`Agent`" });
    const specific = rule({ pattern: "Spawn `Task` with", replacement: "Spawn an `Agent` with" });
    expect(() => parseSubstitutions({ substitutions: [generic, specific], denylist: [] })).toThrow(
      'substitutions[1] "Spawn `Task` with" contains substitutions[0] "`Task`"',
    );
    const { substitutions } = parseSubstitutions({ substitutions: [specific, generic], denylist: [] });
    expect(applySubstitutions("Spawn `Task` with it. One `Task` call.", substitutions).text).toBe(
      "Spawn an `Agent` with it. One `Agent` call.",
    );
  });

  test("one regex scoped to two path sets counts under two keys", () => {
    const { substitutions } = parseSubstitutions({
      substitutions: [
        rule({ regex: "a+", files: "^one/" }),
        rule({ regex: "a+", files: "^two/" }),
      ],
      denylist: [],
    });
    expect([...applySubstitutions("aa", substitutions, "one/x.md").counts.keys()]).toEqual(["a+ in ^one/"]);
    expect([...applySubstitutions("aa", substitutions, "two/x.md").counts.keys()]).toEqual(["a+ in ^two/"]);
  });
});

describe("parseUpstream", () => {
  test("a null or non-object root or components map fails naming it instead of a bare TypeError", () => {
    expect(() => parseUpstream(null)).toThrow("upstream.json: must be an object");
    expect(() => parseUpstream(undefined)).toThrow("upstream.json: must be an object");
    expect(() => parseUpstream([])).toThrow("upstream.json: must be an object");
    expect(() => parseUpstream("x")).toThrow("upstream.json: must be an object");
    expect(() => parseUpstream({})).toThrow('upstream.json: "components" must be an object');
    expect(() => parseUpstream({ components: null })).toThrow('upstream.json: "components" must be an object');
    expect(() => parseUpstream({ components: [] })).toThrow('upstream.json: "components" must be an object');
    expect(() => parseUpstream({ components: { kit: null } })).toThrow(
      'upstream.json: component "kit" must be an object',
    );
    expect(() => parseUpstream({ components: { kit: [] } })).toThrow(
      'upstream.json: component "kit" must be an object',
    );
    expect(parseUpstream({ components: {} })).toEqual({ components: {} });
    expect(parseUpstream({ remote: "https://example.invalid", components: { kit: { sha: "abc" } } })).toEqual({
      remote: "https://example.invalid",
      components: { kit: { sha: "abc" } },
    });
  });
});

describe("parseForks", () => {
  const components = { kit: { localPath: "plugins/pstack/skills" } };
  const path = "plugins/pstack/skills/s.md";
  const entry = { kind: "policy", why: "Fixture fork.", since: "0.9.48", upstream: "not-proposed" };
  const parse = (fields) => parseForks({ kit: { [path]: { ...entry, ...fields } } }, components);

  test("keys each entry by its path under the component", () => {
    expect(parse({}).kit).toEqual(new Map([["s.md", entry]]));
  });

  test("a malformed entry fails naming the component and path", () => {
    expect(() => parse({ reason: "x" })).toThrow(`forks.json kit "${path}": unknown field "reason"`);
    expect(() => parse({ why: undefined })).toThrow(`forks.json kit "${path}": missing field "why"`);
    expect(() => parse({ kind: "translation" })).toThrow(`forks.json kit "${path}": unknown kind "translation"`);
    expect(() => parse({ since: "latest" })).toThrow(`forks.json kit "${path}": since "latest" is not a version`);
    expect(() => parse({ upstream: "maybe" })).toThrow(`forks.json kit "${path}": upstream "maybe"`);
  });

  test("an unknown component or a path outside the component fails", () => {
    expect(() => parseForks({ other: {} }, components)).toThrow('forks.json: unknown component "other"');
    expect(() => parseForks({ kit: { "tools/s.md": entry } }, components)).toThrow("not under plugins/pstack/skills");
  });

  test("a null or non-object registry or component map fails naming it instead of a bare TypeError", () => {
    expect(() => parseForks(null, components)).toThrow("forks.json: must be an object");
    expect(() => parseForks([], components)).toThrow("forks.json: must be an object");
    expect(() => parseForks({ kit: null }, components)).toThrow("forks.json kit: must be an object");
    expect(() => parseForks({ kit: [] }, components)).toThrow("forks.json kit: must be an object");
    expect(parseForks({}, components)).toEqual({});
    expect(parseForks({ kit: {} }, components).kit).toEqual(new Map());
  });
});

test("sync uses repository paths for nested exclusions, scoped rules, and fork ownership", () => {
  const name = "skills/demo/SKILL.md";
  const up = tree({ [name]: "upstream", "assets/icons/demo.svg": "icon" });
  const local = tree({ [name]: "port edit" });
  const rules = [parseRule({ pattern: "upstream", replacement: "derived", files: "^skills/demo/", rationale: "fixture" })];
  const exclude = ["assets"];
  expect(unmatchedRules(rules, [{ dir: up, exclude }])).toEqual([]);
  const derived = new Set();
  const report = syncComponent({
    oldDir: up, newDir: up, localDir: local, rules, exclude, atPin: true, dryRun: true,
    forks: new Map([[name, {}]]), derive: (rel, text) => { derived.add(rel); return text; },
  });
  expect([...derived]).toEqual([name]);
  expect(report.excluded).toBe(1);
  expect(report.undeclared).toEqual([]);
  expect(report.stale).toEqual([]);
  expect(report.forked.map(({ rel }) => rel)).toEqual([name]);
});

describe("unmatchedRules", () => {
  const rules = (...substitutions) =>
    parseSubstitutions({
      substitutions: substitutions.map((rule) => ({ replacement: "x", rationale: "fixture", ...rule })),
      denylist: [],
    }).substitutions;

  test("lists the rules that match no file in any tree, in rule order", () => {
    const first = tree({ "skills/a.md": "alpha\n" });
    const second = tree({ "b.md": "beta\n" });
    const unmatched = unmatchedRules(rules({ pattern: "gamma" }, { pattern: "alpha" }, { pattern: "beta" }, { regex: "del+ta" }), [
      { dir: first, exclude: [] },
      { dir: second, exclude: [] },
    ]);
    expect(unmatched).toEqual(["gamma", "del+ta"]);
  });

  test("skips excluded, binary, and symlinked files", () => {
    const outside = tree({ "linked.md": "linked\n" });
    const dir = tree({ "docs/excluded.md": "excluded\n", "kept.md": "kept\n" });
    writeFileSync(join(dir, "binary.png"), Buffer.from("binary\0"));
    symlinkSync(join(outside, "linked.md"), join(dir, "link.md"));
    const unmatched = unmatchedRules(
      rules({ pattern: "excluded" }, { pattern: "binary" }, { pattern: "linked" }, { pattern: "kept" }),
      [{ dir, exclude: ["docs/"] }],
    );
    expect(unmatched).toEqual(["excluded", "binary", "linked"]);
  });

  test("scopes a files rule to the path inside its tree", () => {
    const dir = tree({ "skills/a.md": "word\n", "skills/b.md": "term\n" });
    const unmatched = unmatchedRules(
      rules({ regex: "word", files: "^skills/a\\.md$" }, { regex: "term", files: "^skills/a\\.md$" }),
      [{ dir, exclude: [] }],
    );
    expect(unmatched).toEqual(["term in ^skills/a\\.md$"]);
  });

  test("counts a rule whose text an earlier rule rewrote as unmatched", () => {
    const dir = tree({ "a.md": "cloud workers\n" });
    const unmatched = unmatchedRules(rules({ pattern: "cloud", replacement: "local" }, { regex: "cloud workers" }), [
      { dir, exclude: [] },
    ]);
    expect(unmatched).toEqual(["cloud workers"]);
  });
});

describe("denylistHits", () => {
  test("a Cursor model slug fails the scan", () => {
    expect(denylistHits("playbook.md", "default `grok-4.8-fast`", RULES.denylist)).toHaveLength(1);
    expect(denylistHits("playbook.md", "default `gpt-5.6-sol-max`", RULES.denylist)).toHaveLength(1);
    expect(denylistHits("playbook.md", "default `gpt-6-sol-max`", RULES.denylist)).toHaveLength(1);
    expect(denylistHits("arena.md", "one each on `claude-opus-5-5-max`", RULES.denylist)).toHaveLength(1);
    expect(denylistHits("how.md", "the role line in the `pstack-models.mdc` rule", RULES.denylist)).toHaveLength(1);
  });

  test("a Cursor phrase that no rule rewrites any more fails the scan if upstream brings it back", () => {
    for (const line of [
      'on "restart Cursor"',
      "Rules in .cursor/rules/ apply.",
      "One Cursor cloud agent per PR owns build.",
      "arm a `/goal` with the full program objective.",
    ]) {
      const { text } = applySubstitutions(line, RULES.substitutions);
      expect(denylistHits("playbook.md", text, RULES.denylist)).toHaveLength(1);
    }
  });

  test("a model name in an example is not a Cursor slug", () => {
    expect(denylistHits("synthesizer.md", "we renamed `gpt-4` to `gpt-4o` in `encodingForModel`", RULES.denylist)).toEqual([]);
  });

  test("UI repair advice points to the canonical driver policy", () => {
    const hits = denylistHits("playbook.md", "Drive with control-ui.", RULES.denylist);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("poteto-mode/SKILL.md");
    expect(hits[0]).not.toContain("`verify` built-in");
  });

  test("rejects the old UI instruction but permits project and legacy skill references", () => {
    expect(denylistHits("playbook.md", "Use the `verify` skill (UIs).", RULES.denylist)).toHaveLength(1);
    const supported = "The bundled `/verify` is user-invocable only. " +
      "Use the project `verify` skill or maintain `.claude/skills/verify-*/`.";
    expect(denylistHits("policy.md", supported, RULES.denylist)).toEqual([]);
  });

  test("the subagent tool named bare fails the scan, and other Task words pass", () => {
    for (const sentence of [
      "Spawn one Task subagent that explores and explains in one pass:",
      "If a Task tool rejects a slug, use the default.",
      "a nested spawn has the full Task schema including `environment`",
      "the role runs on the parent chat model (omit Task `model`).",
    ]) {
      expect(denylistHits("skills/x/SKILL.md", sentence, RULES.denylist)).toHaveLength(1);
    }
    for (const sentence of ["Use TaskCreate and TaskUpdate.", "## <Task as a verb phrase> (<PR id>)"]) {
      expect(denylistHits("skills/x/SKILL.md", sentence, RULES.denylist)).toEqual([]);
    }
  });

  test("flags residual Cursor-isms with file, line, and hint", () => {
    const hits = denylistHits("skills/x/SKILL.md", "line one\nrun control-cli now\n", RULES.denylist);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("skills/x/SKILL.md:2");
    expect(hits[0]).toContain("control-cli");
  });

  test.each([
    ["create-skill", "hand to Cursor's built-in `create-skill` skill"],
    ["generalPurpose", "three `Task` calls, `subagent_type: generalPurpose`, with `model` set"],
    ["agent-transcripts", "The system prompt names the active workspace's `agent-transcripts/` directory."],
    ['environment: "cloud"', 'Always `environment: "cloud"` unless the task needs this machine'],
    ["is_background", "is_background: true"],
  ])("an upstream sentence carrying %s fails the scan", (token, sentence) => {
    const hits = denylistHits("skills/x/SKILL.md", sentence, RULES.denylist);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain(`"${token}"`);
  });
});
