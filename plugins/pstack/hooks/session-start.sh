#!/bin/sh
set -eu

# Resolve an environment home override that accepts absolute paths and a
# leading ~ (and on Windows Git Bash, backslashes, UNC shares, and drive-root
# paths). Relative values that do not start with ~ are ignored because the hook
# runs in the plugin root rather than the harness's launch directory.
resolve_home_dir() {
  dir="$1"
  fallback="$2"
  case "$(uname -s 2>/dev/null || true)" in
    MINGW* | MSYS* | CYGWIN* | Windows_NT)
      # Keep any trailing newlines in the path through command substitution.
      dir=$(printf '%s.' "$dir" | tr '\134' /)
      dir=${dir%.}
      case "$dir" in
        //*) ;;
        /*)
          drive=$(cygpath -am . 2>/dev/null) || drive=
          drive=${drive%%/*}
          case "$drive" in
            [A-Za-z]:) dir=$drive$dir ;;
            *) dir= ;;
          esac
          ;;
      esac
      ;;
  esac
  case "$dir" in
    /* | [A-Za-z]:[\\/]*) resolved_home_dir=$dir ;;
    "~" | "~"/*) resolved_home_dir=$HOME${dir#?} ;;
    *) resolved_home_dir=$fallback ;;
  esac
}

# Each runtime's hooks file passes its own name. MiniMax Code runs Claude
# Code's hooks file, so it is known by the MINIMAX_PLUGIN_ROOT it sets.
runtime="${1:-}"
if [ "$runtime" = claude ] && [ -n "${MINIMAX_PLUGIN_ROOT:-}" ]; then
  runtime=minimax
fi

# Literal plugin paths, so a static reader of the hooks files can follow them.
case "$runtime" in
  agy)
    # Antigravity starts hooks in the plugin root. On Windows, Antigravity
    # stores its sheet under %USERPROFILE%\.gemini\config even when HOME points
    # elsewhere.
    agy_home=$HOME
    agy_windows=0
    case "$(uname -s 2>/dev/null || true)" in
      MINGW* | MSYS* | CYGWIN* | Windows_NT) agy_windows=1 ;;
    esac
    [ "${OS:-}" != Windows_NT ] || agy_windows=1
    if [ "$agy_windows" = 1 ] && [ -n "${USERPROFILE:-}" ]; then
      resolve_home_dir "$USERPROFILE" "$HOME"
      agy_home=$resolved_home_dir
    fi
    sheet="$agy_home/.gemini/config/pstack-models.md"
    reader=./skills/setup-pstack/scripts/read-sheet.sh
    ;;
  claude)
    sheet="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pstack-models.md"
    # A sheet committed with the project replaces the user's in that project.
    # Claude Code may start in a subdirectory, so look at the repository root.
    if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
      root=$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel 2>/dev/null) || root=$CLAUDE_PROJECT_DIR
      [ ! -f "$root/.claude/pstack-models.md" ] || sheet="$root/.claude/pstack-models.md"
    fi
    reader="${CLAUDE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  minimax)
    # MiniMax Code withholds MINIMAX_DATA_DIR from hooks and its bash tool.
    sheet="$HOME/.minimax/pstack-models.md"
    reader="${MINIMAX_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  codex)
    sheet="${CODEX_HOME:-$HOME/.codex}/pstack-models.md"
    # Codex expands ${CLAUDE_PLUGIN_ROOT} in the command string but may not
    # set it in the hook's environment, so fall back to this script's own
    # location. The root then serves the reader and the mandate below.
    : "${CLAUDE_PLUGIN_ROOT:=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)}"
    reader="${CLAUDE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  copilot)
    sheet="${COPILOT_HOME:-$HOME/.copilot}/pstack-models.md"
    reader="${COPILOT_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  muse)
    # On Windows the manifest's PowerShell hook owns Muse. `uname -s` names a
    # Windows sh, busybox-w32's as Windows_NT, and OS covers one without uname.
    case "$(uname -s 2>/dev/null || true)" in
      MINGW*|MSYS*|CYGWIN*|Windows_NT) exit 0 ;;
    esac
    [ "${OS:-}" != Windows_NT ] || exit 0
    sheet="${XDG_CONFIG_HOME:-$HOME/.config}/muse/pstack-models.md"
    reader="${MUSE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  vibe)
    # Vibe sets PLUGIN_ROOT for a plugin hook and runs it in the plugin root.
    : "${PLUGIN_ROOT:=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)}"
    resolve_home_dir "${VIBE_HOME:-}" "$HOME/.vibe"
    sheet="$resolved_home_dir/pstack-models.md"
    reader="${PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  pigo)
    # pigo injects a hook's context into one model request and keeps none of it,
    # so it runs this on every user prompt. It blocks the prompt when the hook
    # exits 2, so the shipped command turns any failure into exit 1. It names no
    # plugin root: an inherited CLAUDE_PLUGIN_ROOT is another plugin's.
    CLAUDE_PLUGIN_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
    sheet="${XDG_CONFIG_HOME:-$HOME/.config}/pigo/pstack-models.md"
    reader="${CLAUDE_PLUGIN_ROOT}/skills/setup-pstack/scripts/read-sheet.sh"
    ;;
  *)
    echo "session-start.sh: unknown runtime '${1:-}' (expected agy, claude, codex, copilot, muse, pigo, or vibe)" >&2
    exit 2
    ;;
esac

# A sheet that cannot be decoded counts as missing, so injection stays on.
found=0
if [ -f "$sheet" ] && [ -r "$sheet" ] && normalized=$(sh "$reader" "$sheet"); then
  found=1
else
  normalized=
fi
# PSTACK_SESSION_HOOK=off reaches sessions whose home starts empty, such as
# Claude Code cloud sessions, where no user sheet survives. Off drops the
# mandate. Antigravity's agent cannot read its sheet, Muse's is never told to,
# and Copilot's read asks for path access, so those hooks go on below to
# inject the sheet's checked lines without the mandate.
off=0
if [ "${PSTACK_SESSION_HOOK:-}" = off ] || printf '%s\n' "$normalized" | grep -qx 'session hook: off'; then
  case "$runtime" in
    agy | copilot | muse) off=1 ;;
    *) exit 0 ;;
  esac
fi

# Antigravity parses stdout as one JSON object with injectSteps. Its sheet sits
# behind Antigravity's system protection boundary, so the hook checks the sheet
# and adds its known role lines to the mandate, and the agent never reads the
# file.
if [ "$runtime" = agy ]; then
  printf '%s\n' "$normalized" | PSTACK_HOOKS=./hooks LC_ALL=C awk -v found="$found" -v off="$off" \
    -f ./hooks/json.awk \
    -f ./skills/setup-pstack/scripts/sheet.awk \
    -f ./hooks/agy-context.awk
  exit 0
fi

# GitHub Copilot parses stdout as one JSON object. Its sheet sits outside
# Copilot's path sandbox, so the hook checks the sheet and adds its role lines
# to the mandate, and the agent never reads the file. The hooks directory goes
# through the environment, since awk expands backslash escapes in a -v value.
if [ "$runtime" = copilot ]; then
  printf '%s\n' "$normalized" | PSTACK_HOOKS="${COPILOT_PLUGIN_ROOT}/hooks" LC_ALL=C awk -v found="$found" -v off="$off" \
    -f "${COPILOT_PLUGIN_ROOT}/hooks/json.awk" \
    -f "${COPILOT_PLUGIN_ROOT}/skills/setup-pstack/scripts/sheet.awk" \
    -f "${COPILOT_PLUGIN_ROOT}/hooks/copilot-context.awk"
  exit 0
fi

# Muse reads stdout as plain additional context. Its sheet has no include
# mechanism, so the hook adds the sheet's known role lines to the Muse
# mandate itself, rebuilt from their checked values.
if [ "$runtime" = muse ]; then
  printf '%s\n' "$normalized" | PSTACK_HOOKS="${MUSE_PLUGIN_ROOT}/hooks" LC_ALL=C awk -v found="$found" -v off="$off" \
    -f "${MUSE_PLUGIN_ROOT}/skills/setup-pstack/scripts/sheet.awk" \
    -f "${MUSE_PLUGIN_ROOT}/hooks/muse-context.awk"
  exit 0
fi

# Vibe reads stdout as one JSON object and adds
# hook_specific_output.additional_context to the session's next user message.
if [ "$runtime" = vibe ]; then
  LC_ALL=C awk -f "${PLUGIN_ROOT}/hooks/json.awk" -f "${PLUGIN_ROOT}/hooks/vibe-context.awk" \
    "${PLUGIN_ROOT}/hooks/session-start-context.md"
  exit 0
fi

if [ "$runtime" = minimax ]; then
  cat "${MINIMAX_PLUGIN_ROOT}/hooks/session-start-minimax.md"
  exit 0
fi

# pigo parses stdout as the HookOutput JSON object and injects additionalContext.
if [ "$runtime" = pigo ]; then
  LC_ALL=C awk -f "${CLAUDE_PLUGIN_ROOT}/hooks/json.awk" -f "${CLAUDE_PLUGIN_ROOT}/hooks/pigo-context.awk" \
    "${CLAUDE_PLUGIN_ROOT}/hooks/session-start-context.md"
  exit 0
fi

cat "${CLAUDE_PLUGIN_ROOT}/hooks/session-start-context.md"

# Orca sets ORCA_TERMINAL_HANDLE in its terminals and ORCA_STRUCTURED_SESSION in
# its chat panel. Only there can an Orca worker report back to this session.
if [ "$runtime" = claude ] && [ -n "${ORCA_TERMINAL_HANDLE:-}${ORCA_STRUCTURED_SESSION:-}" ] &&
  printf '%s\n' "$normalized" | grep -q '^orca seats:[[:space:]]*[^[:space:]]'; then
  printf '\nThis session runs in Orca. Use `%s` for every role, including `orca seats:`, even if CLAUDE.md imports another sheet. Before `arena` or `interrogate` fans out, read `%s`.\n' \
    "$sheet" "${CLAUDE_PLUGIN_ROOT}/skills/poteto-mode/references/orca-seats.md"
  # Claude Code sets sdk-cli for `claude -p`, which Orca cannot wake. The
  # variable is undocumented, so any other value keeps the reference's default.
  if [ "${CLAUDE_CODE_ENTRYPOINT:-}" = sdk-cli ] && [ -z "${ORCA_STRUCTURED_SESSION:-}" ]; then
    printf 'This is a `claude -p` session, so Orca cannot wake it. When a panel runs, stay in the turn as the seats reference says.\n'
  fi
fi
