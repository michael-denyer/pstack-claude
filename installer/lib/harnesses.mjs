import { isAbsolute, join } from "node:path";

const REPO = "michael-denyer/pstack-claude";
const SKILLS_LABEL =
  "~/.agents/skills (Gemini CLI, Prime Agent, DeepSeek Harness, skills-only Codex)";

const run = (...argv) => ({ kind: "run", argv });

// One row per harness, copied from the README install recipes. `steps` is a
// list of tagged steps: run (spawn the CLI), copy (a tree), stage (a fresh copy
// without the top-level entries in exclude), link-skills (one symlink per
// skill) or manual (in-session instructions, nothing to run).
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
    // Vibe's native plugin format needs its manifest at the plugin root, so the
    // build under vibe/ is copied there after the shared tree.
    // Vibe loads user plugins from $VIBE_HOME/plugins when VIBE_HOME is set. A
    // relative value is ignored, since Vibe resolves it against its own
    // working directory and this one may differ.
    steps: ({ home, env, pluginDir }) => [
      {
        kind: "stage",
        from: pluginDir,
        to: join(isAbsolute(env.VIBE_HOME ?? "") ? env.VIBE_HOME : join(home, ".vibe"), "plugins", "pstack"),
        add: [
          { from: "vibe/plugin.json", to: "plugin.json" },
          { from: "vibe/ai.mistral.vibe", to: "ai.mistral.vibe" },
        ],
      },
    ],
  },
  {
    id: "agy",
    name: "Antigravity (agy)",
    bin: "agy",
    needsBundle: true,
    steps: ({ pluginDir }) => {
      const agyDir = `${pluginDir}-agy`;
      return [
        { kind: "stage", from: pluginDir, to: agyDir, exclude: ["agents"] },
        run("agy", "plugin", "install", agyDir),
      ];
    },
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
