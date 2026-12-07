# Prints the Vibe SessionStart output: one JSON object whose
# hook_specific_output.additional_context is the poteto-mode mandate. Run after
# json.awk, with the mandate as input.
{ body = NR == 1 ? $0 : body "\n" $0 }

END {
  print "{\"hook_specific_output\":{\"additional_context\":\"" json_lines(body) "\"}}"
}
