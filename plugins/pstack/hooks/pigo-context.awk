# Prints pigo's SessionStart output: one JSON object whose additionalContext is
# the poteto-mode mandate. Run after json.awk, with the mandate as input.
{ body = NR == 1 ? $0 : body "\n" $0 }

END {
  print "{\"additionalContext\":\"" json_lines(body) "\"}"
}
