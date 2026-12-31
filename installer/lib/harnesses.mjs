import { isAbsolute, join, resolve, sep } from "node:path";

const REPO = "michael-denyer/pstack-claude";

// Quotes a path for a POSIX shell single-quoted word.
const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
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

// pigo loads user skills from $PIGO_SKILLS_DIR when set, else ~/.agents/skills.
// A leading ~ is expanded; a relative value is ignored, because pigo resolves
// it against its launch directory rather than the home directory.
export function resolvePigoDir(value = "", home, fallback, pathSep = sep) {
  const tilde = value === "~" || value.startsWith("~/") || (pathSep === "\\" && value.startsWith("~\\"));
  const expanded = tilde ? join(home, value.slice(1)) : value;
  const ignored = expanded !== "" && !isAbsolute(expanded);
  return { to: isAbsolute(expanded) ? expanded : join(home, ...fallback), ignored };
}

export const resolvePigoSkillsDir = (value, home, pathSep) => {
  const { to, ignored } = resolvePigoDir(value, home, [".agents", "skills"], pathSep);
  return { to, ignored };
};

export const resolvePigoHome = (value, home, pathSep) => resolvePigoDir(value, home, [".pigo"], pathSep);

// One row per harness. `steps` is a list of tagged steps: run (spawn the CLI),
// copy (a tree), stage (a fresh copy without the top-level entries in exclude),
// link-skills (one symlink per skill) or manual (in-session instructions,
// nothing to run). Profiles that transform the staged plugin tree declare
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
    steps: ({ home, env, pluginDir }) => [
      {
        kind: "copy",
        from: pluginDir,
        to: join(env.MINIMAX_DATA_DIR || join(home, ".minimax"), "plugins", "pstack"),
      },
    ],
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
    // pigo reads skills from ~/.agents/skills or $PIGO_SKILLS_DIR and hooks
    // from ${XDG_CONFIG_HOME:-~/.config}/pigo/config.toml. open-pstack writes a
    // marked SessionStart block there, replacing only its own previous block.
    steps: ({ home, env, pluginDir }) => {
      const value = env.PIGO_SKILLS_DIR ?? "";
      const { to, ignored } = resolvePigoSkillsDir(value, home);
      const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
      const command = `sh ${shellQuote(join(pluginDir, "hooks", "session-start.sh"))} pigo`;
      const pigoHomeValue = env.PIGO_HOME ?? "";
      const { to: pigoHome, ignored: ignoredHome } = resolvePigoHome(pigoHomeValue, home);
      const warnings = [
        ignored && `PIGO_SKILLS_DIR "${value}" is not an absolute path, so pstack goes to ${to} instead. pigo resolves a relative PIGO_SKILLS_DIR against its launch directory. Set PIGO_SKILLS_DIR to an absolute path and run again.`,
        ignoredHome && `PIGO_HOME "${pigoHomeValue}" is not an absolute path, so the pstack pigo plugin goes to ${pigoHome} instead. pigo resolves a relative PIGO_HOME against its launch directory. Set PIGO_HOME to an absolute path and run again.`,
      ].filter(Boolean);
      return [
        {
          kind: "link-skills",
          from: join(pluginDir, "skills"),
          to,
          ...(warnings.length && { warning: warnings.join("\n    ") }),
        },
        {
          kind: "pigo-plugin",
          from: join(pluginDir, "pigo", "plugin.mjs"),
          to: join(pigoHome, "plugins", "pstack"),
          config: join(pigoHome, "plugins", "pstack.json"),
          skillsDir: to,
        },
        { kind: "pigo-hooks", path: join(configHome, "pigo", "config.toml"), command },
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
