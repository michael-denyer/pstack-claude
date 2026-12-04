# Prints the Antigravity SessionStart output: one JSON object whose injectSteps
# systemMessage is the poteto-mode mandate for Antigravity, followed by any
# checked role lines from the Antigravity model sheet and the names of the
# roles whose line the hook ignored. Run after json.awk and setup-pstack's
# sheet.awk, with the sheet as input, -v found=<1 when the sheet exists>,
# -v off=<1 when the session hook is off>, and PSTACK_HOOKS=<this directory>
# in the environment.
# With the session hook off, the mandate is left out and the rest stays, since
# the agent cannot read the sheet. With nothing left, the output is {}.
# Only known role lines whose entries are Antigravity invoke_subagent Model
# values (inherit, flash_lite, flash, pro) or pstack aliases (inherit-parent,
# auto) reach the output, rebuilt from their checked values, so no other text
# in the sheet does. invoke_subagent takes no reasoning effort, so a known
# effort suffix is dropped before the check. A known role whose line fails it
# is named from the stamped role list, never from the sheet.
{ sheet_add($0) }

END {
  body = off ? "" : text("session-start-agy.md")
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
    if (role_lines != "") body = paragraph(body, text("session-start-agy-sheet.md") "\n" role_lines)
    if (ignored != "") body = paragraph(body, text("session-start-agy-ignored.md") ignored)
  }
  if (body == "") {
    print "{}"
    exit
  }
  n = split(body, L, "\n")
  out = ""
  for (i = 1; i <= n; i++) out = out (i > 1 ? "\\n" : "") esc(L[i])
  print "{\"injectSteps\":[{\"systemMessage\":{\"systemMessage\":\"" out "\"}}]}"
}

function paragraph(body, s) {
  return body == "" ? s : body "\n\n" s
}

function agy_model(id) {
  return id == "inherit" || sheet_alias(id) || id == "flash_lite" || id == "flash" || id == "pro"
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
