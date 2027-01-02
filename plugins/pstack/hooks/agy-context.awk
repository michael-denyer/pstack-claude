# Prints the Antigravity SessionStart output: one JSON object whose injectSteps
# systemMessage is the poteto-mode mandate for Antigravity, followed by any
# checked role lines from the Antigravity model sheet and the names of the
# roles whose line the hook ignored. Run after json.awk and setup-pstack's
# sheet.awk, with the sheet as input, -v found=<1 when the sheet exists>,
# -v off=<1 when the session hook is off>, and PSTACK_HOOKS=<this directory>
# in the environment.
# With the session hook off, the mandate is left out and the rest stays, since
# the agent cannot read the sheet. With nothing left, the output is {}.
# Only known role lines whose entries are explicit Antigravity invoke_subagent
# Model display names (such as Gemini Neon (High), Orchestrator (Neon), Claude
# Opus 5.5 (Thinking), or GPT-OSS 120B (Medium)), inherit, or pstack aliases
# (inherit-parent, auto) reach the output, rebuilt from their checked values,
# so no other text in the sheet does. Bare tier aliases (pro, flash, flash_lite)
# are deliberately rejected: they select fixed models outside the saved choice
# (pro selects Helium XHigh, not Neon). invoke_subagent takes no separate
# reasoning effort parameter, so a known effort suffix is dropped before the
# check. A known role whose line fails it is named from the stamped role list,
# never from the sheet.
{ sheet_add($0) }

END {
  body = off ? "" : hook_text("session-start-agy.md")
  if (found) {
    n = sheet_roles(roles, panel)
    for (i = 1; i <= SHEET_N; i++) raw[sheet_key(SHEET[i])] = sheet_value(SHEET[i])
    role_lines = ""
    ignored = ""
    for (i = 1; i <= n; i++) {
      label = roles[i]
      if (!(label in raw)) continue
      m = split(raw[label], E, ",")
      ok = m > 0
      rebuilt = ""
      for (j = 1; j <= m; j++) {
        e = sheet_model(sheet_trim(E[j]))
        if (!agy_model(e)) { ok = 0; break }
        rebuilt = rebuilt (j > 1 ? ", " : "") e
      }
      if (ok) role_lines = role_lines (role_lines == "" ? "" : "\n") label ": " rebuilt
      else ignored = ignored "\n" label
    }
    if (role_lines != "") body = paragraph(body, hook_text("session-start-agy-sheet.md") "\n" role_lines)
    if (ignored != "") body = paragraph(body, hook_text("session-start-agy-ignored.md") ignored)
  }
  if (body == "") {
    print "{}"
    exit
  }
  print "{\"injectSteps\":[{\"systemMessage\":{\"systemMessage\":\"" json_lines(body) "\"}}]}"
}

function paragraph(body, s) {
  return body == "" ? s : body "\n\n" s
}

function agy_model(id) {
  if (length(id) > 64) return 0
  return id == "inherit" || sheet_alias(id) || agy_family_model(id) || agy_orchestrator(id)
}

# Capitalized identifier (Neon, Flash-Lite, Sonnet) or version/size token
# (3, 3.1, 5.5, 120B). Each hyphenated segment starts with an uppercase letter
# or digit, so lowercase prose words and hyphenated lowercase tails do not match.
function agy_token(s) {
  return s ~ /^([A-Z][A-Za-z0-9]*(-[A-Z0-9][A-Za-z0-9]*)*|[0-9]+(\.[0-9]+)*[A-Za-z]?)$/
}

# Documented single-word thinking/effort qualifier in parentheses on a family model.
function agy_qualifier(s) {
  return s ~ /^(Low|Medium|High|XHigh|Extra|Max|Minimal|Thinking|thinking)$/
}

# Space-separated display name base for a supported Antigravity model family:
# Gemini <1-3 tokens>, Claude <1-3 tokens>, or GPT-<id> [<0-2 tokens>].
# Only single ASCII spaces separate tokens; double spaces, tabs, and non-ASCII
# bytes fail before split().
function agy_family_base(base,    n, T, i) {
  if (base == "" || base ~ /  |^ | $/ || base ~ /[^A-Za-z0-9 .-]/) return 0
  n = split(base, T, " ")
  if (T[1] == "Gemini" || T[1] == "Claude") {
    if (n < 2 || n > 4) return 0
    for (i = 2; i <= n; i++) if (!agy_token(T[i])) return 0
    return 1
  }
  if (T[1] ~ /^GPT(-[A-Z0-9][A-Za-z0-9]*(\.[0-9]+)*)+$/) {
    if (n < 1 || n > 3) return 0
    for (i = 2; i <= n; i++) if (!agy_token(T[i])) return 0
    return 1
  }
  return 0
}

# Family model with an optional single trailing (<qualifier>).
function agy_family_model(s,    base, qual) {
  base = s
  if (match(s, / \([^()]*\)$/)) {
    qual = substr(s, RSTART + 2, RLENGTH - 3)
    if (!agy_qualifier(qual)) return 0
    base = substr(s, 1, RSTART - 1)
  }
  return agy_family_base(base)
}

# Orchestrator (<planner>): either one capitalized planner name (Neon, Carbon,
# Argon, excluding bare family prefixes) or a family model base (Claude Opus 5.5,
# Gemini Neon).
function agy_orchestrator(s,    inner) {
  if (substr(s, 1, 14) != "Orchestrator (" || substr(s, length(s), 1) != ")") return 0
  inner = substr(s, 15, length(s) - 15)
  if (inner == "Gemini" || inner == "Claude") return 0
  return inner ~ /^[A-Z][A-Za-z0-9]*(-[A-Z0-9][A-Za-z0-9]*)*$/ || agy_family_base(inner)
}
