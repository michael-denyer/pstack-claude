// Unit tests for the generator: the region model that stamps model policy into
// skills, the version stamp, the validators, and the plan it writes from.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  apply,
  applyRegions,
  assertChangesHeading,
  changes,
  deriveSkill,
  loadLeadLines,
  noteSkills,
  effortSection,
  OWNED_DIRS,
  plan,
  PORTABLE_ASSETS,
  problems,
  stampLeadLine,
  fenceUnder,
  loadModels,
  publicSkills,
  slashCommands,
  regions,
  section,
  stampVersion,
  strayModelSlugs,
  tableRows,
} from "../tools/generate.mjs";
import { parseFrontmatter } from "../tools/markdown.mjs";
import { piModelNamesSection, RUNTIMES } from "../tools/runtimes.mjs";
import { walk } from "../tools/validate-skills.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const models = loadModels();
const leads = loadLeadLines();
const [codex, pi, copilot] = RUNTIMES;

const lines = (text) => text.split("\n");
const spanned = (locate, doc) => {
  const span = locate(doc);
  return span && doc.slice(...span);
};

describe("locators", () => {
  test("section spans from the heading to the next ## heading", () => {
    const doc = lines("# T\n\n## Models\n\nold\n\n## Next\nx");
    expect(spanned(section("Models"), doc)).toEqual(["", "old", ""]);
    expect(spanned(section("Next"), doc)).toEqual(["x"]);
    expect(spanned(section("Absent"), doc)).toBeNull();
  });

  test("fenceUnder spans the inside of the first matching fence after the titled step, whatever its number", () => {
    const doc = lines("### 5. Write the override sheet\n\ntext\n```markdown\na\nb\n```\nafter");
    const renumbered = lines("### 6. Write the override sheet\n```markdown\na\n```");
    const unclosed = lines("### 5. Write the override sheet\n```markdown\nunclosed");
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), doc)).toEqual(["a", "b"]);
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), renumbered)).toEqual(["a"]);
    expect(spanned(fenceUnder("Write the override sheet", "yaml"), doc)).toBeNull();
    expect(spanned(fenceUnder("Write", "markdown"), doc)).toBeNull();
    expect(spanned(fenceUnder("Absent", "markdown"), doc)).toBeNull();
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), unclosed)).toBeNull();
  });

  test("fenceUnder ignores headings and fences quoted inside examples", () => {
    const doc = ["~~~~", "### 2. Write the override sheet", "```markdown", "quoted", "```", "~~~~",
      "### 3. Write the override sheet", "````text", "### Later step", "````", "#### Template",
      "```markdown", "owned", "```"];
    expect(spanned(fenceUnder("Write the override sheet", "markdown"), doc)).toEqual(["owned"]);
  });

  test("tableRows spans the consecutive rows with the prefix after the separator", () => {
    const doc = lines("| Subagent | Default model |\n| --- | --- |\n| Reviewer A | x |\n| Reviewer B | y |\n\ntext");
    expect(spanned(tableRows("| Subagent | Default model |", "| Reviewer "), doc)).toEqual([
      "| Reviewer A | x |",
      "| Reviewer B | y |",
    ]);
    expect(spanned(tableRows("| Other |", "|"), doc)).toBeNull();
  });
});

describe("regions", () => {
  test("every skill in models.json gets its model defaults and the Reasoning effort section stamped", () => {
    const marked = {
      ...models,
      defaultEffort: "marker-effort",
      roles: models.roles.map((r) => ({ ...r, models: [`marker-${r.skill}`] })),
    };
    for (const skill of new Set(models.roles.map((r) => r.skill))) {
      const file = `plugins/pstack/skills/${skill}/SKILL.md`;
      const stamped = applyRegions(file, readFileSync(join(repoRoot, file), "utf8"), marked);
      expect(stamped).toContain(`\`marker-${skill}\``);
      expect(stamped).toContain("`marker-effort`");
    }
  });

  test("applyRegions stamps in place and is idempotent", () => {
    const file = "plugins/pstack/skills/swarm/SKILL.md";
    const text = "# swarm\n\n## Models\n\nstale\n\n## After\nkeep\n\n## Reasoning effort\n";
    const once = applyRegions(file, text, models);
    expect(once).not.toContain("stale");
    expect(once).toContain("## After\nkeep\n");
    expect(once).toContain("- swarm workers:");
    expect(applyRegions(file, once, models)).toBe(once);
  });

  test("applyRegions throws when an owned file lost its anchor", () => {
    expect(() => applyRegions("plugins/pstack/skills/swarm/SKILL.md", "# swarm\n\n## Reasoning effort\n", models)).toThrow(
      "plugins/pstack/skills/swarm/SKILL.md: no anchor for the Models section to stamp",
    );
  });

  test("a missing override-sheet fence leaves the next step's example alone", () => {
    const file = "plugins/pstack/skills/setup-pstack/SKILL.md";
    const text = ["## Models", "", "## Steps", "", "### 6. Write the override sheet", "### 7. Wire it in",
      "", "```markdown", "example to keep", "```", ""].join("\n");
    expect(() => applyRegions(file, text, models)).toThrow(/no anchor for the .*sheet/);
    expect(applyRegions(file, text, models, { strict: false })).toContain("example to keep");
  });

  test("applyRegions leaves a file the generator does not own untouched", () => {
    const text = "# other\n\n## Models\n\nprose\n";
    expect(applyRegions("plugins/pstack/skills/other/SKILL.md", text, models)).toBe(text);
  });

  test("a generated runtime sentence needs its own anchor", () => {
    const file = "plugins/pstack/skills/setup-pstack/references/runtimes.md";
    const text = readFileSync(join(repoRoot, file), "utf8")
      .replace(/The `session hook` line applies to [^.]+\./, "Only Claude Code supports the `session hook` line.");
    expect(() => applyRegions(file, text, models)).toThrow(/no anchor for the session hook runtime list/);
  });

  test("regenerating a runtime sentence keeps the prose that follows it", () => {
    const file = "plugins/pstack/skills/setup-pstack/references/runtimes.md";
    const text = readFileSync(join(repoRoot, file), "utf8")
      .replace(/The `session hook` line applies to [^.]+\./, "The `session hook` line applies to the Claude Code plugins and to the pstack Pi extension. Ask before changing the sheet.");
    const stamped = applyRegions(file, text, models);
    expect(stamped).toContain("Vibe plugins and to the pstack Pi extension. Ask before changing the sheet.");
  });

  test("regenerating the README runtime list preserves following sentences", () => {
    const file = "README.md";
    const source = readFileSync(join(repoRoot, file), "utf8");
    const text = source.replace(
      /^(pstack provides automatic routing on ).+?(?= The runtimes deliver)/m,
      "$1Claude Code and OpenCode 2.5. Consult its mapping before enabling the hook.",
    );
    expect(text).not.toBe(source);
    const stamped = applyRegions(file, text, models);
    expect(stamped).toContain("and Vibe. Consult its mapping before enabling the hook. The runtimes deliver");
  });

  test("setup-pstack override sheet scopes PSTACK_SESSION_HOOK=off to the runtimes that honor it", () => {
    const file = "plugins/pstack/skills/setup-pstack/SKILL.md";
    const stamped = applyRegions(file, readFileSync(join(repoRoot, file), "utf8"), models);
    const sheet = spanned(fenceUnder("Write the override sheet", "markdown"), lines(stamped))?.join("\n") ?? "";
    expect(sheet).not.toContain("leaves it on unless the environment sets `PSTACK_SESSION_HOOK=off`");
    expect(sheet).toContain("`session hook: off` stops the supported runtime's pstack routing hook from injecting the poteto-mode mandate; any other value, or no line, leaves it on.");
    expect(sheet).toContain("Setting `PSTACK_SESSION_HOOK=off` in the environment also keeps the hook off on Claude Code, and on Codex, GitHub Copilot, Muse, Antigravity, and Vibe when the runtime passes the variable to its hooks;");
    expect(sheet).toContain("MiniMax Code passes its hooks a fixed set of variables, and the Pi, OMP, and OpenCode 2 plugins read only the sheet.");
  });

  test("setup-pstack steps 4 and 8 scope the PSTACK_SESSION_HOOK claim to the runtimes that honor it", () => {
    const text = readFileSync(join(repoRoot, "plugins/pstack/skills/setup-pstack/SKILL.md"), "utf8");
    const step8 = text.slice(text.indexOf("### 8. Confirm"), text.indexOf("### 9."));
    expect(step8).not.toContain("When `PSTACK_SESSION_HOOK` is `off` in the environment, say");
    expect(step8).toContain("on Claude Code, or on Codex, GitHub Copilot, Muse, Antigravity, or Vibe when the runtime passes the variable to its hooks, say that it keeps the hook off over the sheet.");
    expect(step8).toContain("MiniMax Code passes its hooks a fixed set of variables, and the Pi, OMP, and OpenCode 2 plugins read only the sheet, so do not report it there.");
    expect(text).not.toContain("An environment that sets `PSTACK_SESSION_HOOK=off` keeps the hook off whatever the sheet says.");
    expect(text).toContain("On Claude Code, and on Codex, GitHub Copilot, Muse, Antigravity, and Vibe when the runtime passes the variable to its hooks, an environment that sets `PSTACK_SESSION_HOOK=off` keeps the hook off whatever the sheet says.");
  });
});

describe("runtime model names", () => {
  test("each runtime's mapping file owns a stamped Model names section (and Wake-up verdicts when opted in)", () => {
    for (const runtime of RUNTIMES) {
      const expected = runtime.stampWakeUp ? ["Model names section", "Wake-up verdicts subsection"] : ["Model names section"];
      expect(regions(models).filter((r) => r.file === runtime.tools).map((r) => r.name)).toEqual(expected);
    }
  });

  test("the Pi section tables every alias per provider, names the fallback, and names the sheet override", () => {
    const tables = { ...models.pi.models, marker: { opus: "marker/o", fable: "marker/f", sonnet: "marker/s", haiku: "marker/h" } };
    const text = piModelNamesSection({ ...models, pi: { fallback: "marker", models: tables } });
    expect(text).toContain(`| Alias | ${Object.keys(tables).map((p) => `\`${p}\``).join(" | ")} |`);
    for (const alias of models.available) {
      expect(text).toContain(`| \`${alias}\` | ${Object.values(tables).map((t) => `\`${t[alias]}\``).join(" | ")} |`);
    }
    expect(text).toContain("Other providers use the `marker` column.");
    expect(piModelNamesSection(models)).toContain(
      "The `anthropic` column's `opus` runs `anthropic/claude-opus-5-6` and its `sonnet` runs `anthropic/claude-sonnet-5-6` when the session's model registry lists that model, and the ID in the table otherwise.",
    );
    expect(text).toContain("`pi models: ");
  });
});

describe("strayModelSlugs", () => {
  test("a slug inside an owned region is exempt", () => {
    const file = "plugins/pstack/skills/swarm/SKILL.md";
    const text = applyRegions(file, "# swarm\n\n## Models\n\nx\n\n## Reasoning effort\n", models);
    expect(strayModelSlugs(file, text, models)).toEqual([]);
  });

  test("a slug under a Models heading in a file the generator does not own is a stray", () => {
    const text = "# other\n\n## Models\n\nUse claude-opus-99 always.\n";
    expect(strayModelSlugs("plugins/pstack/skills/other/SKILL.md", text, models)).toEqual([
      "plugins/pstack/skills/other/SKILL.md:5: Use claude-opus-99 always.",
    ]);
  });

  test("a slug outside the owned region of an owned file is a stray", () => {
    const file = "plugins/pstack/skills/swarm/SKILL.md";
    const text = applyRegions(file, "# swarm\n\n## Models\n\nx\n\n## Setup\n\nPrefer claude-sonnet-4-6.\n\n## Reasoning effort\n", models);
    const strays = strayModelSlugs(file, text, models);
    expect(strays).toHaveLength(1);
    expect(strays[0]).toContain("Prefer claude-sonnet-4-6.");
  });

  test("a backticked family name outside an owned region is a stray", () => {
    const text = "# other\n\nDelegate to `fable` for this.\n";
    expect(strayModelSlugs("plugins/pstack/skills/other/SKILL.md", text, models)).toEqual([
      "plugins/pstack/skills/other/SKILL.md:3: Delegate to `fable` for this.",
    ]);
  });

  test.each([
    "claude-3-opus-20240229",
    "claude-3-5-haiku-20241022",
    "claude-3.7-sonnet",
    "anthropic/claude-3.5-sonnet",
    "anthropic.claude-3-5-sonnet-20240620-v1:0",
  ])("a claude-* ID that puts version numbers before a listed family is a stray: %s", (id) => {
    const file = "plugins/pstack/skills/other/SKILL.md";
    expect(strayModelSlugs(file, `# other\n\nDispatch with \`${id}\`.\n`, models)).toEqual([`${file}:3: Dispatch with \`${id}\`.`]);
  });

  test.each([
    "Run it in claude-code and read claude-mem.",
    "Needs claude-code-2.1.267 or newer.",
    "Needs claude-code-2.x or newer.",
    "Needs claude-code-2 or newer.",
    "Pin claude-agent-sdk-0.2.x in package.json.",
    "Pin claude-sdk-1.x in package.json.",
    "Sandbox scratch lives in /tmp/claude-501/.",
    "Sandbox scratch lives in /tmp/claude-99-cwd/.",
    "Back up to ~/.claude-backup-20261006 first.",
    "Back up to ~/.claude-backup-06-10 first.",
    "Tracked as claude-code-issue-12345.",
    "Tracked as claude-issue-42.",
    "Name the worktrees claude-wt-1 and claude-wt-2.",
    "Step claude-1-setup, then claude-2-run.",
    "Name the worktree claude-wt-opus.",
    "Run the claude-octopus demo.",
  ])("a claude-* slug with no listed family after claude- or its version numbers is not a stray: %s", (line) => {
    expect(strayModelSlugs("plugins/pstack/skills/other/SKILL.md", `# other\n\n${line}\n`, models)).toEqual([]);
  });
});

describe("stampVersion", () => {
  test("rewrites the single version field and keeps formatting", () => {
    const text = '{\n  "name": "x",\n  "version":   "0.1.0",\n  "keywords": []\n}\n';
    expect(stampVersion(text, "0.2.0", "m.json")).toBe(
      '{\n  "name": "x",\n  "version":   "0.2.0",\n  "keywords": []\n}\n',
    );
  });

  test("refuses a manifest with zero or two version fields", () => {
    expect(() => stampVersion('{"name":"x"}', "1.0.0", "m.json")).toThrow('m.json: expected exactly 1 "version" field, found 0');
    expect(() => stampVersion('{"version":"1","dep":{"version":"2"}}', "1.0.0", "m.json")).toThrow("found 2");
  });
});

describe("assertChangesHeading", () => {
  test("requires the current version's heading and one shape for every release heading", () => {
    expect(() => assertChangesHeading("## 0.9.1 - title\n## 0.9.0 - older\n", "0.9.1")).not.toThrow();
    expect(() => assertChangesHeading("## 0.9.10 - title\n", "0.9.1")).toThrow('no "## 0.9.1 - <title>" heading');
    expect(() => assertChangesHeading("## 0.9.1 - title\n## 0.9.0 — em dash\n## 0.8.9\n", "0.9.1")).toThrow(
      'read "## <version> - <title>":\n## 0.9.0 — em dash\n## 0.8.9',
    );
  });

  test("a heading newer than VERSION fails naming both, so an entry without a bump cannot ship", () => {
    expect(() => assertChangesHeading("# Changes\n\n## 0.9.71 - newer\n\n## 0.9.70 - current\n", "0.9.70")).toThrow(
      'CHANGES.md\'s newest release heading is "## 0.9.71 - newer", but VERSION is 0.9.70',
    );
  });

  test("a newer version that only extends VERSION fails like any other", () => {
    expect(() => assertChangesHeading("# Changes\n\n## 0.9.70 - newer\n\n## 0.9.7 - current\n", "0.9.7")).toThrow(
      'CHANGES.md\'s newest release heading is "## 0.9.70 - newer", but VERSION is 0.9.7',
    );
  });

  test.each(["## v0.9.71 - newer", "## [0.9.71] - newer", "##  0.9.71 - newer", "##0.9.71 - newer", "### 0.9.71 - newer", "# 0.9.71 - newer"])(
    "an entry headed %s above the VERSION heading fails, whatever its level, spacing, or decoration",
    (heading) => {
      expect(() => assertChangesHeading(`# Changes\n\n${heading}\n\n## 0.9.70 - current\n`, "0.9.70")).toThrow(
        `CHANGES.md's newest release heading is "${heading}", but VERSION is 0.9.70`,
      );
    },
  );

  test.each(["## About this file", "## Unreleased", "## Format since 0.9.13", "## 2.0 plans"])(
    "a heading that does not lead with a three-part version is no entry and may sit above the newest: %s",
    (heading) => {
      expect(() => assertChangesHeading(`# Changes\n\n${heading}\n\n## 0.9.71 - new\n\n## 0.9.70 - old\n`, "0.9.71")).not.toThrow();
    },
  );

  test("a version that heads two entries fails naming both, so new work under the old number cannot ship", () => {
    expect(() => assertChangesHeading("# Changes\n\n## 0.9.70 - newer work\n\n## 0.9.70 - current\n", "0.9.70")).toThrow(
      "CHANGES.md heads two entries with one version:\n## 0.9.70 - newer work\n## 0.9.70 - current",
    );
  });

  test("a heading that is not a release may sit below the newest entry", () => {
    expect(() => assertChangesHeading("## 0.9.1 - title\n\n## Upstream review\n\n## 0.9.0 - older\n", "0.9.1")).not.toThrow();
  });

  test.each([
    ["an older heading quoted in the newest entry", "## 0.9.71 - new\n\n```\n## 0.9.70 - old\n```\n\n## 0.9.70 - old\n"],
    ["a sample heading above the first entry", "```md\n## 1.2.3 - title\n```\n\n## 0.9.71 - new\n\n## 0.9.70 - old\n"],
    ["a tilde fence", "## 0.9.71 - new\n\n~~~\n## 0.9.70 - old\n~~~\n\n## 0.9.70 - old\n"],
    ["an indented fence", "## 0.9.71 - new\n\n ```\n## 0.9.70 - old\n ```\n\n## 0.9.70 - old\n"],
    ["a longer fence holding a shorter one", "## 0.9.71 - new\n\n````\n```\n## 0.9.70 - old\n```\n````\n\n## 0.9.70 - old\n"],
    ["a tilde line inside a backtick fence", "## 0.9.71 - new\n\n```\n~~~\n## 0.9.70 - old\n~~~\n```\n\n## 0.9.70 - old\n"],
    ["a longer run closing a shorter fence", "```\n## 1.2.3 - sample\n````\n\n## 0.9.71 - new\n\n## 0.9.70 - old\n"],
    ["a marker with an info string inside a fence", "```\n```md\n## 1.2.3 - sample\n```\n\n## 0.9.71 - new\n\n## 0.9.70 - old\n"],
  ])("a heading inside a code fence heads no entry: %s", (_, body) => {
    expect(() => assertChangesHeading(`# Changes\n\n${body}`, "0.9.71")).not.toThrow();
  });

  test.each([
    ["in the middle of a line", "Quote a heading in a ``` fence."],
    ["indented four spaces, which is a code block", "    ```"],
  ])("three backticks %s open no fence", (_, line) => {
    expect(() => assertChangesHeading(`# Changes\n\n${line}\n\n## 0.9.71 - new\n\n## 0.9.70 - old\n`, "0.9.71")).not.toThrow();
  });

  test("a VERSION heading that sits only inside a code fence is no heading", () => {
    expect(() => assertChangesHeading("# Changes\n\n```\n## 0.9.71 - new\n```\n\n## 0.9.70 - old\n", "0.9.71")).toThrow(
      'no "## 0.9.71 - <title>" heading',
    );
  });
});

describe("slashCommands", () => {
  const reference = (rows) => `# R\n\n| command | use it when |\n| --- | --- |\n${rows.join("\n")}\n\nafter\n`;

  test("reads names in row order", () => {
    const text = reference(["| `/b` | second thing |", "| `/a` | first thing |"]);
    expect(slashCommands(text, ["a", "b"])).toEqual([{ name: "b" }, { name: "a" }]);
  });

  test("names a skill without a row and a row without a skill", () => {
    expect(() => slashCommands(reference(["| `/a` | x |", "| `/gone` | y |"]), ["a", "new"])).toThrow(
      "row without a skill: gone; skill without a row: new",
    );
  });

  test("rejects a malformed row and a missing table", () => {
    expect(() => slashCommands(reference(["| /a | x |"]), ["a"])).toThrow("row 1 is not");
    expect(() => slashCommands("# R\n\nno table\n", ["a"])).toThrow("table header not found");
  });

  test("the live reference names exactly the public skills, poteto-mode first", () => {
    const text = readFileSync(join(repoRoot, "docs/reference.md"), "utf8");
    const rows = slashCommands(text, publicSkills(join(repoRoot, "plugins/pstack/skills")));
    expect(rows[0].name).toBe("poteto-mode");
  });
});

describe("parseFrontmatter", () => {
  test("splits the YAML block from the body", () => {
    expect(parseFrontmatter("---\nname: x\nflag: false \n---\n\nbody\n")).toEqual({
      data: { name: "x", flag: false },
      body: "\nbody\n",
    });
  });

  test("reads a CRLF block", () => {
    expect(parseFrontmatter("---\r\nname: x\r\n---\r\nbody\r\n")).toEqual({ data: { name: "x" }, body: "body\r\n" });
  });

  test("returns null data and the whole text when there is no block", () => {
    expect(parseFrontmatter("# title\n---\nname: x\n---\n")).toEqual({
      data: null,
      body: "# title\n---\nname: x\n---\n",
    });
  });
});

describe("deriveSkill", () => {
  const front = (flags, name = "x") => `---\nname: ${name}\ndescription: d\n${flags}---\n\nbody\n`;

  test("drops disable-model-invocation on a public skill and swaps it on a principle leaf", () => {
    expect(deriveSkill("plugins/pstack/skills/x/SKILL.md", front("disable-model-invocation: true\n"), models, leads)).toBe(
      front(""),
    );
    expect(
      deriveSkill(
        "plugins/pstack/skills/principle-x/SKILL.md",
        front("disable-model-invocation: true\n", "principle-x"),
        models,
        leads,
      ),
    ).toBe(front("user-invocable: false\n", "principle-x"));
  });

  test("names a skill after its directory and an agent after its file, and drops Cursor-only keys", () => {
    const cursorKeys = "mode: true\nicon: crown\ncolor: yellow\nreminder: >-\n  New task?\n  Apply it.\n";
    expect(
      deriveSkill("plugins/pstack/skills/x/SKILL.md", front(`${cursorKeys}disable-model-invocation: true\n`, "X Mode"), models, leads),
    ).toBe(front(""));
    expect(deriveSkill("plugins/pstack/agents/comment-sicko.md", front("is_background: true\n", "Comment Sicko"), models, leads)).toBe(
      front("", "comment-sicko"),
    );
  });

  test("leaves a reference file's frontmatter alone", () => {
    const text = front("mode: true\n", "Some Reference");
    expect(deriveSkill("plugins/pstack/skills/x/references/y.md", text, models, leads)).toBe(text);
  });

  test.each(["|-", ">-"])("drops every paragraph of a %s reminder without changing adjacent fields", (style) => {
    const text = front(`reminder: ${style}\n  First paragraph.\n\n  Second paragraph.\n  \n  Last paragraph.\nallowed-tools:\n  - Read\n`);
    const out = deriveSkill("plugins/pstack/skills/x/SKILL.md", text, models, leads);

    expect(parseFrontmatter(out)).toEqual({
      data: { name: "x", description: "d", "allowed-tools": ["Read"] },
      body: parseFrontmatter(text).body,
    });
    expect(deriveSkill("plugins/pstack/skills/x/SKILL.md", out, models, leads)).toBe(out);
  });

  test("leaves a prose mention of the flag alone", () => {
    const text = front("", "automate-me") + "Never write `disable-model-invocation: true` on a skill.\n";
    expect(deriveSkill("plugins/pstack/skills/automate-me/SKILL.md", text, models, leads)).toBe(text);
  });

  test("leaves a flag line in the body alone when the frontmatter has none", () => {
    const text = front("", "automate-me") + "disable-model-invocation: true\n";
    expect(deriveSkill("plugins/pstack/skills/automate-me/SKILL.md", text, models, leads)).toBe(text);
  });

  test("appends and stamps a Models section when upstream has none", () => {
    const out = deriveSkill("plugins/pstack/skills/swarm/SKILL.md", front("disable-model-invocation: true\n"), models, leads);
    expect(out.endsWith("body\n\n## Models\n\nRole defaults, stamped from")).toBe(false);
    expect(out).toContain("body\n\n## Models\n\nRole defaults, stamped from");
    expect(out).toContain("- swarm workers:");
    expect(out.endsWith("\n")).toBe(true);
    expect(deriveSkill("plugins/pstack/skills/swarm/SKILL.md", out, models, leads)).toBe(out);
  });

  test("leaves a region whose anchor upstream lacks unstamped instead of throwing", () => {
    const text = front("disable-model-invocation: true\n") + "no override sheet here\n";
    const out = deriveSkill("plugins/pstack/skills/setup-pstack/SKILL.md", text, models, leads);
    expect(out).toBe(front("", "setup-pstack") + "no override sheet here\n");
  });

  test("appends and stamps interrogate's Models section with the reviewer panel", () => {
    const out = deriveSkill("plugins/pstack/skills/interrogate/SKILL.md", front("disable-model-invocation: true\n"), models, leads);
    expect(out).toContain("body\n\n## Models\n\nRole defaults, stamped from");
    expect(out).toContain("- interrogate reviewers:");
    expect(out.indexOf("## Models")).toBeLessThan(out.indexOf("## Reasoning effort"));
  });

  test("appends the Reasoning effort section after the Models section", () => {
    const out = deriveSkill("plugins/pstack/skills/swarm/SKILL.md", front("disable-model-invocation: true\n"), models, leads);
    expect(out.indexOf("## Models")).toBeLessThan(out.indexOf("## Reasoning effort"));
    expect(out).toContain("`effort` on the Claude Code `Agent` call");
  });

  test("stamps a file's lead line in its own paragraph under the first heading", () => {
    for (const file of ["plugins/pstack/skills/teach/SKILL.md", "plugins/pstack/skills/poteto-mode/playbooks/refactoring.md"]) {
      const text = "---\nname: teach\ndescription: d\n---\n\n# Title\n\nbody\n";
      const out = deriveSkill(file, text, models, leads);
      expect(out).toBe(text.replace("# Title\n\n", `# Title\n\n${leads.get(file).join("\n\n")}\n\n`));
      expect(deriveSkill(file, out, models, leads)).toBe(out);
    }
  });

  test("a file the generator does not own passes through", () => {
    const text = "# plain\n\nreference text\n";
    expect(deriveSkill("plugins/pstack/skills/how/references/x.md", text, models, leads)).toBe(text);
  });
});

describe("lead lines", () => {
  test("a lead line goes under the first heading after the frontmatter, once", () => {
    const text = "---\nname: x\n# a YAML comment\n---\n\n# Title\n\nbody\n";
    const once = stampLeadLine(text, "Lead.");
    expect(once).toBe("---\nname: x\n# a YAML comment\n---\n\n# Title\n\nLead.\n\nbody\n");
    expect(stampLeadLine(once, "Lead.")).toBe(once);
    expect(stampLeadLine("no heading\n", "Lead.")).toBeNull();
  });

  test("stamping converges a duplicated lead line, one that lost a blank separator on either side, and one out of order", () => {
    const canonical = "# X\n\nA.\n\nB.\n\nBody.\n";
    expect(stampLeadLine("# X\n\nA.\nA.\n\nB.\n\nBody.\n", ["A.", "B."])).toBe(canonical);
    expect(stampLeadLine("# X\nA.\n\nB.\n\nBody.\n", ["A.", "B."])).toBe(canonical);
    expect(stampLeadLine("# X\n\nA.\n\nB.\nBody.\n", ["A.", "B."])).toBe(canonical);
    expect(stampLeadLine("# X\nA.\nB.\nBody.\n", ["A.", "B."])).toBe(canonical);
    expect(stampLeadLine("# X\n\nB.\n\nA.\n\nBody.\n", ["A.", "B."])).toBe(canonical);
  });

  test("removing a lead glued to the text below it keeps the blank line that ended the paragraph above", () => {
    expect(stampLeadLine("# X\n\nIntro.\n\nA.\n\nB.\nBody.\n", ["A.", "B."])).toBe("# X\n\nA.\n\nB.\n\nIntro.\n\nBody.\n");
    expect(stampLeadLine("# X\n\nB.\n\nBody one.\n\nA.\nBody two.\n", ["A.", "B."])).toBe("# X\n\nA.\n\nB.\n\nBody one.\n\nBody two.\n");
  });

  test("a lead line that ends the file gains no blank line after it", () => {
    for (const text of ["# X\n\nA.\n", "# X\n\nA."]) expect(stampLeadLine(text, "A.")).toBe(text);
  });

  test("Codex, Copilot, Muse, Antigravity, OpenCode, Vibe, and Freehand stamp noted skill preambles; the other runtimes, including DSH, stamp none", () => {
    expect(RUNTIMES.map((r) => r.name)).toEqual(["Codex", "Pi", "GitHub Copilot", "Muse", "MiniMax Code", "Antigravity", "OMP", "Kimi Code CLI", "Grok Build", "DeepSeek Harness", "OpenCode 2", "Vibe", "Freehand"]);
    expect(codex.preamble).toBe(
      "On Codex, read the [platform mapping](../poteto-mode/references/codex-tools.md), including its per-skill notes, before following this skill.",
    );
    expect(copilot.preamble).toBe(
      "On GitHub Copilot, read the [platform mapping](../poteto-mode/references/copilot-tools.md), including its per-skill notes, before following this skill.",
    );
    expect(RUNTIMES.find((r) => r.name === "Muse").preamble).toBe(
      "On Muse, read the [platform mapping](../poteto-mode/references/muse-tools.md), including its per-skill notes, before following this skill.",
    );
    expect(RUNTIMES.find((r) => r.name === "Antigravity").preamble).toBe(
      "On Antigravity, read the [platform mapping](../poteto-mode/references/agy-tools.md), including its per-skill notes, before following this skill.",
    );
    expect(RUNTIMES.find((r) => r.name === "OpenCode 2").preamble).toBe(
      "On OpenCode 2, read the [platform mapping](../poteto-mode/references/opencode-tools.md), including its per-skill notes, before following this skill.",
    );
    expect(RUNTIMES.find((r) => r.name === "Vibe").preamble).toBe(
      "On Vibe, read the [platform mapping](../poteto-mode/references/vibe-tools.md), including its per-skill notes, before following this skill.",
    );
    const freehand = RUNTIMES.find((r) => r.id === "freehand");
    expect(freehand.preamble).toContain("find `poteto-mode` in the skill catalog");
    for (const skill of [
      "automate-me", "create-formal-verification-skill", "create-verification-skill", "maintain-formal-verification-skill",
      "maintain-verification-skill", "recall", "reflect", "setup-pstack", "show-me-your-work",
    ]) {
      expect(leads.get(`plugins/pstack/skills/${skill}/SKILL.md`)).toContain(freehand.preamble);
    }
    expect(RUNTIMES.find((r) => r.name === "Kimi Code CLI").preamble).toBeNull();
    expect(pi.preamble).toBeNull();
    expect(RUNTIMES.find((r) => r.name === "MiniMax Code").preamble).toBeNull();
    expect(RUNTIMES.find((r) => r.name === "OMP").preamble).toBeNull();
    expect(RUNTIMES.find((r) => r.name === "Grok Build").preamble).toBeNull();
    expect(RUNTIMES.find((r) => r.name === "DeepSeek Harness").preamble).toBeNull();
    expect([...leads.values()].flat().filter((line) => /(?:pi|minimax|dsh)-tools\.md/.test(line))).toEqual([]);
  });

  test("poteto-mode's Platform Adaptation sentence points at every runtime's mapping in RUNTIMES order", () => {
    const text = readFileSync(join(repoRoot, "plugins/pstack/skills/poteto-mode/SKILL.md"), "utf8");
    const pointers = [...text.matchAll(/On ([^,.]+), read \[`references\/([^`]+)`\]/g)].map(([, name, mapping]) => [name, mapping]);
    expect(pointers).toEqual(RUNTIMES.map((r) => [r.name, r.mapping]));
  });

  test("a notes table lists its skills in row order and rejects a row without one", () => {
    const table = (...rows) => ["| Skill | On Pi |", "|-------|-------|", ...rows, "", "after"].join("\n");
    expect(noteSkills(pi, table("| `how` | fan-out |", "| `teach` | images |"))).toEqual(["how", "teach"]);
    expect(() => noteSkills(pi, table("| how | fan-out |"))).toThrow("does not start with a backticked skill: | how |");
    expect(() => noteSkills(codex, "no table\n")).toThrow('"| Skill | On Codex |" table header not found');
  });

});

describe("effort section", () => {
  const pluginRoot = join(fileURLToPath(new URL("..", import.meta.url)), "plugins/pstack");

  test("plugin.json carries no agents list, so Claude Code registers agents/ by default", () => {
    expect(JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin/plugin.json"), "utf8"))).not.toHaveProperty("agents");
  });

  test("no effort-agents directory ships", () => {
    expect(existsSync(join(pluginRoot, "effort-agents"))).toBe(false);
  });

  test("the stamped section names every level, the default, and the effort field of Claude Code and Codex", () => {
    const text = effortSection(["low", "max"], "high");
    for (const level of ["low", "max", "high"]) expect(text).toContain(`\`${level}\``);
    expect(text).toContain("`effort` on the Claude Code `Agent` call");
    expect(text).toContain("`reasoning_effort`");
    expect(text).not.toContain("effort-<level>");
  });

  test("Codex model and effort fields defer to the platform mapping's schema check", () => {
    const text = effortSection(["low", "max"], "high");
    expect(text).toContain("On Codex, pass `model` and `reasoning_effort` only as the platform mapping's schema check allows");
  });

  test("session effort outside Claude Code defers to the platform mapping", () => {
    const text = effortSection(["low", "max"], "session");
    expect(text).toContain("On other runtimes, follow the platform mapping for `session`");
  });
});

describe("plan, changes, apply", () => {
  const made = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    made.push(dir);
    return dir;
  };
  const repoCopy = () => {
    const dir = scratch("pstack-generate-");
    cpSync(repoRoot, dir, { recursive: true, filter: (src) => ![".git", "node_modules"].includes(basename(src)) });
    symlinkSync(join(repoRoot, "node_modules"), join(dir, "node_modules"));
    return dir;
  };
  const snapshot = (dir) => Object.fromEntries(walk(dir).map((path) => [path, readFileSync(path, "utf8")]));
  const quiet = { log: () => {} };
  const PLANNED = "plugins/pstack/skills/poteto-mode/references/licenses/LICENSE";
  const STRAY = "plugins/pstack/skills/poteto-mode/references/agents/stray.md";

  test("the working tree is what the plan says", () => {
    expect(changes(repoRoot, plan(repoRoot))).toEqual([]);
  });

  test("plan rejects a malformed source routing block", () => {
    const root = repoCopy();
    const file = "plugins/pstack/hooks/session-start-context.md";
    const path = join(root, file);
    writeFileSync(path, readFileSync(path, "utf8").replace("It routes", "This routes"));
    expect(() => plan(root)).toThrow(`${file}: missing shared routing criteria block to stamp`);
  });

  test("plan regenerates a newly discovered Build mandate copy", () => {
    const root = repoCopy();
    const dir = "plugins/pstack/hooks";
    const file = `${dir}/session-start-example.md`;
    const template = readFileSync(join(root, dir, "session-start-agy.md"), "utf8");
    writeFileSync(join(root, file), template.replace(/^- it involves .+$/m, "- a stale criterion"));
    const intended = plan(root);
    expect(changes(root, intended)).toContainEqual({ kind: "write", path: file });
    expect(intended.files[file]).toBe(template);
  });

  test("plan rejects a known mandate copy that loses its introductory anchor", () => {
    const root = repoCopy();
    const file = "plugins/pstack/hooks/session-start-agy.md";
    const path = join(root, file);
    writeFileSync(path, readFileSync(path, "utf8").replace("when a task meets any of these:", "for these tasks:"));
    expect(() => plan(root)).toThrow(`${file}: missing shared routing criteria block to stamp`);
  });

  test("the build rejects swapped Vibe and Antigravity install profiles", () => {
    const root = repoCopy();
    for (const [id, install] of [["vibe", "agy"], ["agy", "vibe"]]) {
      const file = join(root, "tools/harnesses", `${id}.mjs`);
      writeFileSync(file, readFileSync(file, "utf8").replace(`install: "${id}"`, `install: "${install}"`));
    }
    const result = spawnSync(process.execPath, [join(root, "tools/generate.mjs"), "--check"], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Vibe.*profile "agy".*overlay/);
  });

  test("a manifestless DSH runtime still gets mapping regions while both manifest loops skip it", () => {
    const runtime = RUNTIMES.find((row) => row.name === "DeepSeek Harness");
    expect(runtime.manifest).toBeUndefined();
    expect(runtime.key).toBeUndefined();
    const mapped = regions(models).find((region) => region.file === runtime.tools && region.name === "Model names section");
    expect(mapped).toBeDefined();
    const intended = plan(repoRoot);
    expect(intended.files[runtime.tools]).toContain(runtime.modelNames(models));
    expect(intended.files["plugins/pstack/skills/poteto-mode/SKILL.md"]).toContain("references/dsh-tools.md");
    expect(Object.hasOwn(intended.files, "undefined")).toBe(false);
    // plan() exercises VERSIONED_MANIFESTS; problems() exercises the separate
    // packaging loop. Neither may attempt read(undefined) for a skills-only row.
    expect(problems(repoRoot)).toEqual([]);
  });

  test("plan computes from the sources, repeats itself, and writes nothing", () => {
    const root = repoCopy();
    const current = readFileSync(join(root, PLANNED), "utf8");
    writeFileSync(join(root, PLANNED), "stale\n");
    writeFileSync(join(root, STRAY), "orphan\n");
    const before = snapshot(root);
    const first = plan(root);
    expect(plan(root)).toEqual(first);
    expect(first.files[PLANNED]).toBe(current);
    expect(Object.hasOwn(first.files, STRAY)).toBe(false);
    expect(snapshot(root)).toEqual(before);
  });

  test("--check on a stale tree exits 1 naming each stale path, writes nothing, and passes once regenerated", () => {
    const root = repoCopy();
    writeFileSync(join(root, PLANNED), "stale\n");
    writeFileSync(join(root, STRAY), "orphan\n");
    const before = snapshot(root);
    const run = (...args) => spawnSync(process.execPath, [join(root, "tools/generate.mjs"), ...args], { encoding: "utf8" });
    const stale = run("--check");
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain(
      `FAIL: generated output is stale; run bun tools/generate.mjs:\n  write: ${PLANNED}\n  remove: ${STRAY}\n`,
    );
    expect(snapshot(root)).toEqual(before);
    expect(run().status).toBe(0);
    expect(run("--check").status).toBe(0);
  });

  test("apply rewrites only the files whose bytes differ", () => {
    const root = repoCopy();
    const intended = plan(root);
    writeFileSync(join(root, PLANNED), "stale\n");
    const past = new Date("2001-01-01T00:00:00Z");
    for (const path of Object.keys(intended.files)) utimesSync(join(root, path), past, past);
    expect(apply(root, intended, quiet)).toEqual([{ kind: "write", path: PLANNED }]);
    expect(readFileSync(join(root, PLANNED), "utf8")).toBe(intended.files[PLANNED]);
    const touched = Object.keys(intended.files).filter(
      (path) => statSync(join(root, path)).mtimeMs !== past.getTime(),
    );
    expect(touched).toEqual([PLANNED]);
  });

  test("apply writes each planned file and removes every other entry in an owned directory", () => {
    const root = scratch("pstack-apply-");
    mkdirSync(join(root, "out/leftover"), { recursive: true });
    writeFileSync(join(root, "out/a.md"), "old");
    writeFileSync(join(root, "out/extra.md"), "orphan");
    const intended = { files: { "out/a.md": "A", "out/b.md": "B", "top/c.json": "C" }, ownedDirs: ["out"] };
    expect(apply(root, intended, quiet)).toEqual([
      { kind: "write", path: "out/a.md" },
      { kind: "write", path: "out/b.md" },
      { kind: "write", path: "top/c.json" },
      { kind: "remove", path: "out/extra.md" },
      { kind: "remove", path: "out/leftover" },
    ]);
    expect(readdirSync(join(root, "out")).sort()).toEqual(["a.md", "b.md"]);
    expect(readFileSync(join(root, "out/a.md"), "utf8")).toBe("A");
    expect(readFileSync(join(root, "top/c.json"), "utf8")).toBe("C");
    expect(changes(root, intended)).toEqual([]);
  });

  test("apply refuses a symlink at a planned path before writing anything", () => {
    const root = scratch("pstack-apply-");
    const outside = join(scratch("pstack-outside-"), "target.md");
    writeFileSync(outside, "original");
    mkdirSync(join(root, "out"));
    symlinkSync(outside, join(root, "out/b.md"));
    const intended = { files: { "out/a.md": "A", "out/b.md": "B" }, ownedDirs: ["out"] };
    expect(() => apply(root, intended, quiet)).toThrow("out/b.md is a symlink; the generator never writes through one");
    expect(readFileSync(outside, "utf8")).toBe("original");
    expect(existsSync(join(root, "out/a.md"))).toBe(false);
  });

  test("apply removes a stray symlink in an owned directory without touching its target", () => {
    const root = scratch("pstack-apply-");
    const outside = scratch("pstack-outside-");
    writeFileSync(join(outside, "target.md"), "original");
    mkdirSync(join(root, "out"));
    symlinkSync(join(outside, "target.md"), join(root, "out/stray.md"));
    symlinkSync(outside, join(root, "out/stray-dir"), "dir");
    apply(root, { files: { "out/a.md": "A" }, ownedDirs: ["out"] }, quiet);
    expect(readdirSync(join(root, "out"))).toEqual(["a.md"]);
    expect(readFileSync(join(outside, "target.md"), "utf8")).toBe("original");
  });

  test("apply refuses a planned path under a symlinked directory", () => {
    const root = scratch("pstack-apply-");
    const outside = scratch("pstack-outside-");
    mkdirSync(join(root, "skills"));
    symlinkSync(outside, join(root, "skills/out"), "dir");
    for (const intended of [
      { files: { "skills/out/a.md": "A" }, ownedDirs: ["skills/out"] },
      { files: { "skills/out/deep/a.md": "A" }, ownedDirs: [] },
    ]) {
      expect(() => apply(root, intended, quiet)).toThrow("skills/out is a symlink; the generator never writes through one");
    }
    expect(readdirSync(outside)).toEqual([]);
  });

  test("apply refuses a symlinked owned directory with no planned files and deletes nothing through it", () => {
    const root = scratch("pstack-apply-");
    const outside = scratch("pstack-outside-");
    writeFileSync(join(outside, "keep.md"), "original");
    symlinkSync(outside, join(root, "out"), "dir");
    expect(() => apply(root, { files: {}, ownedDirs: ["out"] }, quiet)).toThrow(
      "out is a symlink; the generator never writes through one",
    );
    expect(readFileSync(join(outside, "keep.md"), "utf8")).toBe("original");
  });

  test("changes refuses a directory at a planned path", () => {
    const root = scratch("pstack-apply-");
    mkdirSync(join(root, "out/a.md"), { recursive: true });
    expect(() => changes(root, { files: { "out/a.md": "A" }, ownedDirs: ["out"] })).toThrow(
      "out/a.md is not a regular file; the generator never overwrites one",
    );
  });

  test("a planned file nested under an owned directory converges instead of being removed", () => {
    const root = scratch("pstack-apply-");
    const intended = { files: { "out/sub/a.md": "A" }, ownedDirs: ["out"] };
    apply(root, intended, quiet);
    expect(changes(root, intended)).toEqual([]);
    expect(readFileSync(join(root, "out/sub/a.md"), "utf8")).toBe("A");
  });

  test("plan refuses a portable copy outside the owned directories and an owned directory nested in another", () => {
    const cases = [
      [
        PORTABLE_ASSETS,
        { source: "NOTICE-skills.md", target: "poteto-mode/references/NOTICE.md" },
        "plugins/pstack/skills/poteto-mode/references/NOTICE.md is not directly inside a generator-owned directory",
      ],
      [
        PORTABLE_ASSETS,
        { source: "LICENSE", target: "poteto-mode/references/licenses/old/LICENSE" },
        "plugins/pstack/skills/poteto-mode/references/licenses/old/LICENSE is not directly inside a generator-owned directory",
      ],
      [
        OWNED_DIRS,
        "plugins/pstack/skills/poteto-mode/references/agents/nested",
        "generator-owned directory plugins/pstack/skills/poteto-mode/references/agents/nested is nested inside plugins/pstack/skills/poteto-mode/references/agents",
      ],
    ];
    for (const [list, entry, message] of cases) {
      list.push(entry);
      try {
        expect(() => plan(repoRoot)).toThrow(message);
      } finally {
        list.pop();
      }
    }
  });

  const generate = (root, ...args) =>
    spawnSync(process.execPath, [join(root, "tools/generate.mjs"), ...args], { encoding: "utf8" });
  const append = (root, rel, text) => writeFileSync(join(root, rel), readFileSync(join(root, rel), "utf8") + text);
  const STRAY_SLUG = ["plugins/pstack/skills/tdd/SKILL.md", "\nUse claude-opus-99 here.\n"];

  test("plan restores every lead line removed by hand", () => {
    const root = repoCopy();
    const leadFiles = [...loadLeadLines(root)];
    expect(leadFiles.length).toBeGreaterThan(0);
    for (const [file, lines] of leadFiles) {
      for (const line of lines) {
        const text = readFileSync(join(root, file), "utf8");
        writeFileSync(join(root, file), text.replace(`\n\n${line}\n`, "\n"));
        expect(readFileSync(join(root, file), "utf8")).not.toContain(line);
      }
    }
    const { files } = plan(root);
    for (const [file] of leadFiles) expect(files[file]).toBe(readFileSync(join(repoRoot, file), "utf8"));
  });

  test("plan converges a duplicated lead line, so --check flags the file as stale", () => {
    const root = repoCopy();
    const file = "plugins/pstack/skills/swarm/SKILL.md";
    const original = readFileSync(join(root, file), "utf8");
    expect(original).toContain(`\n\n${codex.preamble}\n`);
    writeFileSync(join(root, file), original.replace(`\n\n${codex.preamble}\n`, `\n\n${codex.preamble}\n${codex.preamble}\n`));
    const intended = plan(root);
    expect(intended.files[file]).toBe(original);
    expect(changes(root, intended)).toEqual([{ kind: "write", path: file }]);
  });

  test("two producers on one path compose", () => {
    const root = repoCopy();
    const skill = "plugins/pstack/skills/swarm/SKILL.md";
    const text = (rel) => readFileSync(join(root, rel), "utf8");
    writeFileSync(
      join(root, skill),
      text(skill)
        .replace(`\n\n${leads.get(skill)[0]}\n`, "\n")
        .replace(/^- swarm workers: .*$/m, "- swarm workers: stale"),
    );
    const { files } = plan(root);
    expect(files[skill]).toBe(readFileSync(join(repoRoot, skill), "utf8"));
  });

  test("plan refuses a path two producers write whole with different text", () => {
    const target = "poteto-mode/references/licenses/LICENSE";
    PORTABLE_ASSETS.push({ source: "NOTICE-skills.md", target });
    try {
      expect(() => plan(repoRoot)).toThrow(`plugins/pstack/skills/${target} is planned twice with different text`);
    } finally {
      PORTABLE_ASSETS.pop();
    }
  });

  test("plan copies the root LICENSE to the plugin root, so an edited license leaves the plugin copy stale", () => {
    const root = repoCopy();
    append(root, "LICENSE", "\nAmended.\n");
    const intended = plan(root);
    expect(intended.files["plugins/pstack/LICENSE"]).toBe(readFileSync(join(root, "LICENSE"), "utf8"));
    expect(changes(root, intended)).toContainEqual({ kind: "write", path: "plugins/pstack/LICENSE" });
  });

  test.each(RUNTIMES.map((runtime) => [runtime.name, runtime]))("a %s per-skill note for a skill that does not exist fails", (_, runtime) => {
    const root = repoCopy();
    const tools = join(root, runtime.tools);
    const markdown = readFileSync(tools, "utf8");
    const [skill] = noteSkills(runtime, markdown);
    writeFileSync(tools, markdown.replace(`| \`${skill}\` |`, "| `gone` |"));
    expect(() => loadLeadLines(root)).toThrow(`${runtime.tools}: per-skill note for "gone", which has no SKILL.md`);
  });

  test("problems reports a lead line in a file that does not own it", () => {
    const root = repoCopy();
    append(root, "plugins/pstack/skills/tdd/SKILL.md", `\n${codex.preamble}\n`);
    const codexTools = "plugins/pstack/skills/poteto-mode/references/codex-tools.md";
    writeFileSync(join(root, codexTools), readFileSync(join(root, codexTools), "utf8").replace(/^\| `why` \|.*\n/m, ""));
    const failures = problems(root).filter((f) => f.startsWith("generator-owned lead lines"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("\nplugins/pstack/skills/why/SKILL.md:");
    expect(failures[0]).toContain("\nplugins/pstack/skills/tdd/SKILL.md:");
  });

  test("problems reports every broken contract, and --check prints each and exits 1", () => {
    const root = repoCopy();
    append(root, ...STRAY_SLUG);
    append(root, "plugins/pstack/skills/deslop/SKILL.md", "\n[gone](missing.md)\n");
    append(root, "plugins/pstack/skills/unslop/SKILL.md", '\nsubagent_type: "poteto-agent"\n');
    const failures = problems(root);
    expect(failures).toEqual([
      expect.stringContaining("plugins/pstack/skills/tdd/SKILL.md:"),
      "invalid local markdown links:\ndeslop/SKILL.md -> missing.md (missing)",
      expect.stringContaining("skills/unslop/SKILL.md:"),
    ]);
    const check = generate(root, "--check");
    expect(check.status).toBe(1);
    for (const failure of failures) expect(check.stderr).toContain(`FAIL: ${failure}\n`);
  });

  test("a public skill without a slash-command row fails both runs, and the write run writes nothing", () => {
    const root = repoCopy();
    const reference = join(root, "docs/reference.md");
    writeFileSync(reference, readFileSync(reference, "utf8").replace(/^\| `\/tdd` \|.*\n/m, ""));
    writeFileSync(join(root, PLANNED), "stale\n");
    for (const args of [["--check"], []]) {
      const run = generate(root, ...args);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("slash-command table is out of sync with the public skills; skill without a row: tdd");
    }
    expect(readFileSync(join(root, PLANNED), "utf8")).toBe("stale\n");
  });

  test("a write run regenerates before it validates, so a slug left only in a stale copy passes", () => {
    const root = repoCopy();
    const copy = "plugins/pstack/skills/poteto-mode/references/agents/comment-sicko.md";
    append(root, copy, "\nUse claude-opus-99 here.\n");
    expect(generate(root).status).toBe(0);
    expect(readFileSync(join(root, copy), "utf8")).toBe(
      readFileSync(join(root, "plugins/pstack/agents/comment-sicko.md"), "utf8"),
    );
  });

  test("--check reports a symlink at a planned path alongside the other failures and writes nothing", () => {
    const root = repoCopy();
    const outside = join(scratch("pstack-outside-"), "target.md");
    writeFileSync(outside, "original");
    rmSync(join(root, PLANNED));
    symlinkSync(outside, join(root, PLANNED));
    append(root, ...STRAY_SLUG);
    const check = generate(root, "--check");
    expect(check.status).toBe(1);
    expect(check.stderr).toContain(`FAIL: ${PLANNED} is a symlink; the generator never writes through one\n`);
    expect(check.stderr).toContain("FAIL: model names outside generator-owned regions");
    expect(readFileSync(outside, "utf8")).toBe("original");
  });

  test.each([
    ["quoted", '"Quoted: with a colon."', "Quoted: with a colon."],
    ["folded", ">\n  Folded over\n  two lines.", "Folded over two lines."],
  ])("a %s agent description reaches the Vibe subagent document as its text", (_, yaml, text) => {
    const root = repoCopy();
    const agent = "plugins/pstack/agents/comment-sicko.md";
    writeFileSync(
      join(root, agent),
      readFileSync(join(root, agent), "utf8").replace(/^description: .*$/m, `description: ${yaml}`),
    );
    const { files } = plan(root);
    const document = Bun.TOML.parse(files["plugins/pstack/vibe/ai.mistral.vibe/agents/comment-sicko.toml"]);
    expect(document.description).toBe(text);
  });

  test("problems reports an agent whose frontmatter strict YAML cannot read", () => {
    const root = repoCopy();
    const agent = "plugins/pstack/agents/comment-sicko.md";
    writeFileSync(
      join(root, agent),
      readFileSync(join(root, agent), "utf8").replace(/^description: .*$/m, "description: `backticked` first"),
    );
    expect(problems(root)).toEqual([
      expect.stringMatching(/^agent frontmatter is not readable YAML:\n\.\/agents\/comment-sicko\.md: /),
    ]);
  });

  test("problems reports a bare dispatch of one agent beside another agent it cannot read", () => {
    const root = repoCopy();
    const agent = "plugins/pstack/agents/comment-sicko.md";
    writeFileSync(join(root, agent), readFileSync(join(root, agent), "utf8").replace(/^name: .*$/m, "name: sicko"));
    append(root, "plugins/pstack/skills/unslop/SKILL.md", '\nsubagent_type: "poteto-agent"\n');
    expect(problems(root)).toEqual([
      expect.stringContaining("./agents/comment-sicko.md: "),
      expect.stringContaining("skills/unslop/SKILL.md:"),
    ]);
  });

  test.each(["", "2026"])("problems reports an agent whose description is not text: %p", (value) => {
    const root = repoCopy();
    const agent = "plugins/pstack/agents/comment-sicko.md";
    writeFileSync(
      join(root, agent),
      readFileSync(join(root, agent), "utf8").replace(/^description: .*$/m, `description: ${value}`),
    );
    expect(problems(root)).toEqual([
      expect.stringContaining("./agents/comment-sicko.md: frontmatter needs a name and a description"),
    ]);
  });

  test("problems reports an agent whose frontmatter name is not its file name", () => {
    const root = repoCopy();
    const agent = "plugins/pstack/agents/comment-sicko.md";
    writeFileSync(join(root, agent), readFileSync(join(root, agent), "utf8").replace(/^name: .*$/m, "name: sicko"));
    expect(problems(root)).toEqual([
      expect.stringContaining('./agents/comment-sicko.md: frontmatter name "sicko" != file name "comment-sicko"'),
    ]);
  });

  test("problems reports a malformed Codex manifest as one failure and still runs the other checks", () => {
    const root = repoCopy();
    const manifest = "plugins/pstack/.codex-plugin/plugin.json";
    append(root, ...STRAY_SLUG);
    for (const text of [readFileSync(join(root, manifest), "utf8") + "}\n", "null\n"]) {
      writeFileSync(join(root, manifest), text);
      expect(problems(root)).toEqual([
        expect.stringContaining(`${manifest}: `),
        expect.stringContaining("plugins/pstack/skills/tdd/SKILL.md:"),
      ]);
    }
  });

  test("problems checks the Copilot manifest and the hooks file it names", () => {
    const root = repoCopy();
    const manifest = "plugins/pstack/.github/plugin/plugin.json";
    const hooks = "plugins/pstack/hooks/copilot-hooks.json";
    writeFileSync(join(root, hooks), readFileSync(join(root, hooks), "utf8").replace("hooks/pre-tool-use.sh", "hooks/gone.sh"));
    expect(problems(root)).toEqual([expect.stringContaining("hooks/gone.sh does not exist")]);
    const text = readFileSync(join(root, manifest), "utf8");
    writeFileSync(join(root, manifest), text.replace('"name": "pstack"', '"name": "other"'));
    expect(problems(root)).toEqual([
      expect.stringContaining(`${manifest}: name "other"`),
      expect.stringContaining("hooks/gone.sh does not exist"),
    ]);
  });

  // #265: 0.9.83 shipped this file, and Codex then loaded no plugin hooks.
  test("problems reports a root plugin.json, and --check exits 1", () => {
    const root = repoCopy();
    const manifest = { $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "pstack" };
    writeFileSync(join(root, "plugins/pstack/plugin.json"), JSON.stringify(manifest));
    const failure = "plugins/pstack/plugin.json exists; Codex then skips the hooks .codex-plugin/plugin.json names (#265)";
    expect(problems(root)).toEqual([
      expect.stringContaining("plugins/pstack/plugin.json: MiniMax Code reads this manifest instead"),
      failure,
    ]);
    const check = generate(root, "--check");
    expect(check.status).toBe(1);
    expect(check.stderr).toContain(`FAIL: ${failure}\n`);
  });

  test("problems reports a hook path that resolves outside the plugin, through .. or through a symlink", () => {
    const root = repoCopy();
    const hooks = "plugins/pstack/hooks/hooks.json";
    const text = readFileSync(join(root, hooks), "utf8");
    writeFileSync(join(root, hooks), text.replace("hooks/session-start.sh", "../../tools/generate.mjs"));
    expect(problems(root)).toEqual([expect.stringContaining("../../tools/generate.mjs does not exist in the plugin")]);
    const outside = join(scratch("pstack-outside-"), "start.sh");
    writeFileSync(outside, "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync(outside, join(root, "plugins/pstack/hooks/linked.sh"));
    writeFileSync(join(root, hooks), text.replace("hooks/session-start.sh", "hooks/linked.sh"));
    expect(problems(root)).toEqual([expect.stringContaining("hooks/linked.sh does not exist in the plugin")]);
  });

  test("problems reports a root with no plugin directory, down to the last check, and does not throw", () => {
    expect(problems(scratch("pstack-empty-"))).toContainEqual(expect.stringContaining("plugins/pstack/hooks/hooks.json"));
  });
});
