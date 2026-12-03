#!/bin/sh
# Decode the sheet once, before any consumer interprets its lines. PowerShell
# 5.1 writes UTF-16LE; other writers may add a UTF-8 BOM or CRLF line endings.
set -eu
# The tools below then treat the sheet as bytes, as sheet.awk does. Under a
# UTF-8 locale, macOS tr stops at a byte that is not UTF-8.
export LC_ALL=C
sheet=$1
[ -f "$sheet" ] && [ -r "$sheet" ] || exit 1
utf16=false
if [ "$(od -An -tx1 -N2 "$sheet" | tr -d ' ')" = fffe ]; then
  # A sheet iconv cannot decode counts as missing, and iconv's message stays
  # off the hook's stderr. The check runs here because the pipeline below
  # exits with sed's status, not iconv's.
  iconv -f UTF-16LE -t UTF-8 "$sheet" >/dev/null 2>&1 || exit 1
  utf16=true
fi
bom=$(printf '\357\273\277')
stx=$(printf '\002')
# Command substitution in the callers drops NUL bytes, which would join the
# text around a NUL into a line the sheet never held. NUL travels as \001
# instead: neither byte can appear in a line any consumer accepts.
# sed drops the one CR at the end of each line. Every other CR travels as \001
# too, since under Git for Windows' sh a tool between the sheet and grep -x
# dropped a CR before an LF, and `off` with two CRs read as off. So that no
# CR-LF pair reaches sed, a CR is \002 until sed has run, and a \002 from the
# sheet is \001.
if $utf16; then iconv -f UTF-16LE -t UTF-8 "$sheet"; else cat "$sheet"; fi |
  tr '\000\002\015' '\001\001\002' | sed -e "1s/^$bom//" -e "s/$stx\$//" | tr '\002' '\001'
