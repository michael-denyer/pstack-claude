# Prints the GitHub Copilot SessionStart output: one JSON object whose
# additionalContext is the poteto-mode mandate with the Copilot notes inside its
# closing tag. Run after json.awk and setup-pstack's sheet.awk, with the sheet
# as input, -v found=<1 when the sheet exists>, -v off=<1 when the session hook
# is off>, and PSTACK_HOOKS=<this directory> in the environment.
# With the session hook off, the context is a valid sheet's note and role lines
# alone, without the mandate or the Copilot notes, and with no valid sheet
# nothing is printed.
# Only a valid sheet's known role lines reach the context, rebuilt from their
# checked values, so no other text in the sheet does.
{ sheet_add($0) }

END {
  n = sheet_roles(roles, panel)
  problems = found ? sheet_problems() : "no sheet"
  if (problems == "") {
    saved = hook_text("session-start-copilot-sheet.md") "\n"
    for (i = 1; i <= n; i++) saved = saved "\n" roles[i] ": " VALUE[roles[i]]
    if ("default effort" in VALUE) saved = saved "\ndefault effort: " VALUE["default effort"]
  }
  if (off) {
    if (problems != "") exit
    body = saved
  } else {
    notes = hook_text("session-start-copilot.md")
    if (problems == "") notes = notes "\n\n" saved
    else {
      if (found) notes = notes "\n\nsheet invalid: " problems
      notes = notes "\n\n" hook_text("session-start-copilot-setup.md")
    }
    body = hook_text("session-start-context.md")
    close_tag = "</EXTREMELY_IMPORTANT>"
    i = index(body, close_tag)
    if (i) body = substr(body, 1, i - 1) "\n" notes "\n" substr(body, i)
    else body = body "\n" notes
  }
  print "{\"additionalContext\":\"" json_lines(body "\n") "\"}"
}
