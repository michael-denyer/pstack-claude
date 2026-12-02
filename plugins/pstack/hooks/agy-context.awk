# Prints the Antigravity SessionStart output: one JSON object whose injectSteps
# systemMessage is the poteto-mode mandate for Antigravity, followed by any
# checked role lines from the Antigravity model sheet. Run after json.awk and
# setup-pstack's sheet.awk, with the sheet as input, -v found=<1 when the sheet
# exists>, and PSTACK_HOOKS=<this directory> in the environment.
# Only known role lines whose entries are Antigravity invoke_subagent Model
# values (inherit, flash_lite, flash, pro) or pstack aliases (inherit-parent,
# auto) reach the output, rebuilt from their checked values, so no other text
# in the sheet does.
{ sheet_add($0) }

END {
  body = text("session-start-agy.md")
  if (found) {
    n = sheet_roles(roles, panel)
    split("", want)
    for (i = 1; i <= n; i++) want[roles[i]] = 1
    split("", raw)
    for (i = 1; i <= SHEET_N; i++) {
      label = sheet_key(SHEET[i])
      if (label in want) raw[label] = sheet_value(SHEET[i])
    }
    role_lines = ""
    for (i = 1; i <= n; i++) {
      label = roles[i]
      if (!(label in raw)) continue
      m = split(raw[label], E, ",")
      if (m == 0) continue
      ok = 1
      rebuilt = ""
      for (j = 1; j <= m; j++) {
        e = sheet_trim(E[j])
        if (!agy_model(e)) { ok = 0; break }
        rebuilt = rebuilt (j > 1 ? ", " : "") e
      }
      if (ok) role_lines = role_lines (role_lines == "" ? "" : "\n") label ": " rebuilt
    }
    if (role_lines != "") body = body "\n\n" text("session-start-agy-sheet.md") "\n" role_lines
  }
  n = split(body, L, "\n")
  out = ""
  for (i = 1; i <= n; i++) out = out (i > 1 ? "\\n" : "") esc(L[i])
  print "{\"injectSteps\":[{\"systemMessage\":{\"systemMessage\":\"" out "\"}}]}"
}

function agy_model(id) {
  return id == "inherit" || id == "inherit-parent" || id == "auto" || id == "flash_lite" || id == "flash" || id == "pro"
}

# The file's text without its trailing newline.
function text(name,    file, line, s, first) {
  file = ENVIRON["PSTACK_HOOKS"] "/" name
  s = ""
  first = 1
  while ((getline line < file) > 0) {
    s = s (first ? "" : "\n") line
    first = 0
  }
  close(file)
  return s
}
