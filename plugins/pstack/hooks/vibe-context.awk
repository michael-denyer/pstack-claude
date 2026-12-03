# Prints the Vibe SessionStart output: one JSON object whose
# hook_specific_output.additional_context is the poteto-mode mandate. Run after
# json.awk, with the mandate as input.
{ lines[++n] = $0 }

END {
  out = ""
  for (i = 1; i <= n; i++) out = out (i > 1 ? "\\n" : "") esc(lines[i])
  print "{\"hook_specific_output\":{\"additional_context\":\"" out "\"}}"
}
