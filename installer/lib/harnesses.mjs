import { isAbsolute, join, resolve, sep } from "node:path";

const REPO = "michael-denyer/pstack-claude";
const SKILLS_LABEL =
  "~/.agents/skills (Gemini CLI, Prime Agent, DeepSeek Harness, skills-only Codex)";

const run = (...argv) => ({ kind: "run", argv });

export const VIBE_LAYOUT = {
  add: [
    { from: "vibe/plugin.json", to: "plugin.json" },
    { from: "vibe/ai.mistral.vibe", to: "ai.mistral.vibe" },
  ],
};

export const AGY_LAYOUT = {
  exclude: ["agents"],
};

// Vibe loads user plugins from $VIBE_HOME/plugins when VIBE_HOME is set. It
// expands a leading ~ to the home directory, and so does this. Any other
// relative value is ignored, with a warning, since Vibe resolves it against
// its own working directory and this one may differ.
export function resolveVibeHome(value = "", home, pathSep = sep) {
  const tilde = value === "~" || value.startsWith("~/") || (pathSep === "\\" && value.startsWith("~\\"));
  const expanded = tilde ? join(home, value.slice(1)) : value;
  const ignored = expanded !== "" && !isAbsolute(expanded);
  const root = isAbsolute(expanded) ? expanded : join(home, ".vibe");
  return { root, to: join(root, "plugins", "pstack"), ignored };
}

// pigo uses PIGO_HOME and PIGO_SKILLS_DIR as written: it expands no ~, and
// resolves a relative value against the folder it starts in. Only an absolute
// value names one place, so any other is ignored, with a warning.
const resolvePigoDir = (value = "", fallback) =>
  isAbsolute(value) ? { to: value, ignored: false } : { to: fallback, ignored: value !== "" };

// One row per harness. `steps` is a list of tagged steps: run (spawn the CLI),
// copy (a tree), stage (a fresh copy without the top-level entries in exclude),
// link-skills (one symlink per skill) or manual (in-session instructions,
// nothing to run). A row with `optIn`, the reason it is never chosen by default,
// is installed only when picked by id or number. Profiles that transform the staged plugin tree declare
// `layout` here so build validators and the generator read the same overlay or
// exclusion data.
export const HARNESSES = [
  {
    id: "claude",
    name: "Claude Code",
    bin: "claude",
    needsBundle: false,
    steps: () => [
      run("claude", "plugin", "marketplace", "add", REPO),
      run("claude", "plugin", "install", "pstack@pstack-claude"),
    ],
  },
  {
    id: "codex",
    name: "Codex",
    bin: "codex",
    needsBundle: false,
    steps: () => [
      run("codex", "plugin", "marketplace", "add", REPO),
      run("codex", "plugin", "add", "pstack@pstack-claude"),
    ],
  },
  {
    id: "pi",
    name: "Pi",
    bin: "pi",
    needsBundle: false,
    steps: () => [run("pi", "install", `git:github.com/${REPO}`)],
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    bin: "copilot",
    needsBundle: false,
    steps: () => [
      run("copilot", "plugin", "marketplace", "add", REPO),
      run("copilot", "plugin", "install", "pstack@pstack-claude"),
    ],
  },
  {
    id: "muse",
    name: "Muse",
    bin: "muse",
    needsBundle: true,
    steps: ({ pluginDir }) => [
      run("muse", "plugins", "install", pluginDir),
      run("muse", "plugins", "approve", "pstack"),
    ],
  },
  {
    id: "omp",
    name: "OMP",
    bin: "omp",
    needsBundle: false,
    steps: () => [
      run("omp", "plugin", "marketplace", "add", REPO),
      run("omp", "plugin", "install", "--scope", "user", "pstack@pstack-claude"),
    ],
  },
  {
    id: "kimi",
    name: "Kimi Code CLI",
    bin: "kimi",
    needsBundle: false,
    steps: () => [
      {
        kind: "manual",
        lines: [
          "Close other Kimi sessions, start a fresh Kimi Code CLI session, then run:",
          `/plugins install https://github.com/${REPO}`,
          "/reload",
        ],
      },
    ],
  },
  {
    id: "grok",
    name: "Grok Build",
    bin: "grok",
    needsBundle: true,
    steps: ({ pluginDir }) => [
      run("grok", "plugin", "install", pluginDir, "--trust"),
      run("grok", "plugin", "enable", "pstack"),
    ],
  },
  {
    id: "minimax",
    name: "MiniMax Code",
    bin: "mcode",
    needsBundle: true,
    steps: ({ home, env, pluginDir }) => {
      const dataDir = env.MINIMAX_DATA_DIR ?? "";
      return [
        {
          kind: "copy",
          from: pluginDir,
          to: join(isAbsolute(dataDir) ? dataDir : join(home, ".minimax"), "plugins", "pstack"),
        },
      ];
    },
  },
  {
    id: "opencode",
    name: "OpenCode 2",
    bin: "opencode",
    needsBundle: false,
    steps: () => [run("opencode", "plugin", "add", `github:${REPO}#main`)],
  },
  {
    id: "vibe",
    name: "Vibe",
    bin: "vibe",
    needsBundle: true,
    layout: VIBE_LAYOUT,
    // Vibe's native plugin format needs its manifest at the plugin root, so the
    // build under vibe/ is copied there after the shared tree.
    steps: ({ home, env, pluginDir }) => {
      const value = env.VIBE_HOME ?? "";
      const { to, ignored } = resolveVibeHome(value, home);
      return [
        {
          kind: "stage",
          from: pluginDir,
          to,
          add: VIBE_LAYOUT.add,
          ...(ignored && {
            warning: `VIBE_HOME "${value}" is not an absolute path, so pstack goes to ${to} instead. Vibe resolves a relative VIBE_HOME against the folder it starts in. Set VIBE_HOME to an absolute path and run again.`,
          }),
        },
      ];
    },
  },
  {
    id: "agy",
    name: "Antigravity (agy)",
    bin: "agy",
    needsBundle: true,
    layout: AGY_LAYOUT,
    steps: ({ pluginDir }) => {
      const agyDir = `${pluginDir}-agy`;
      return [
        { kind: "stage", from: pluginDir, to: agyDir, exclude: AGY_LAYOUT.exclude },
        run("agy", "plugin", "install", agyDir),
      ];
    },
  },
  {
    id: "pigo",
    name: "pigo",
    bin: "pigo",
    needsBundle: true,
    optIn: "it reads ~/.agents/skills, and so do Codex and OpenCode, which would load each skill twice",
    steps: ({ home, env, platform, pluginDir }) => {
      // On Windows pigo skips a junction in its skills directory and loads only
      // plugin files with an execute bit, which Windows files never have.
      if (platform === "win32") {
        return [{ kind: "unsupported", why: "pstack does not support pigo on Windows, where pigo loads neither the linked skills nor the plugin" }];
      }
      const skills = resolvePigoDir(env.PIGO_SKILLS_DIR, join(home, ".agents", "skills"));
      const pigoHome = resolvePigoDir(env.PIGO_HOME, join(home, ".pigo"));
      const warnings = [["PIGO_SKILLS_DIR", skills], ["PIGO_HOME", pigoHome]]
        .filter(([, dir]) => dir.ignored)
        .map(([name, { to }]) => `${name} "${env[name]}" is not an absolute path, so pstack uses ${to} instead. pigo does not expand ~ and resolves a relative ${name} against the folder it starts in. Set ${name} to an absolute path and run again.`);
      const plugins = join(pigoHome.to, "plugins");
      return [
        {
          kind: "link-skills",
          from: join(pluginDir, "skills"),
          to: skills.to,
          ...(warnings.length && { warning: warnings.join("\n    ") }),
        },
        // The .mjs name makes every Node version read the plugin as an ES module.
        {
          kind: "pigo-plugin",
          from: join(pluginDir, "pigo", "plugin.mjs"),
          to: join(plugins, "pstack.mjs"),
          config: join(plugins, "pstack.json"),
          skillsDir: skills.to,
        },
        { kind: "pigo-hook", from: join(pluginDir, "hooks", "pigo-hooks.json"), to: join(pigoHome.to, "config.json"), pluginDir },
      ];
    },
  },
  {
    id: "freehand",
    name: "Freehand",
    bin: "freehand",
    needsBundle: true,
    steps: ({ home, env, pluginDir }) => [
      {
        kind: "link-skills",
        from: join(pluginDir, "skills"),
        to: resolve(env.FREEHAND_HOME || join(home, ".freehand"), "skills"),
      },
    ],
  },
  {
    id: "skills",
    name: SKILLS_LABEL,
    bin: null,
    needsBundle: true,
    steps: ({ home, pluginDir }) => [
      {
        kind: "link-skills",
        from: join(pluginDir, "skills"),
        to: join(home, ".agents", "skills"),
      },
    ],
  },
];

export const harnessById = (id) => HARNESSES.find((harness) => harness.id === id);
