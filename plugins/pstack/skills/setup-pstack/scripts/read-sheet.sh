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
etx=$(printf '\003')
# Command substitution in the callers drops NUL bytes, which would join the
# text around a NUL into a line the sheet never held. NUL travels as \001
# instead: neither byte can appear in a line any consumer accepts.
# sed drops one CR only when an LF follows it. Appending \003 at EOF keeps a
# lone CR at EOF from sitting at sed's $, so it survives as \001 like any other
# non-CRLF carriage return (and any \002 or \003 in the sheet becomes \001
# first). Under Git for Windows' sh, sed, grep, awk and command substitution
# each drop a CR before an LF, so CR travels as \002 until sed has run.
{
  if $utf16; then iconv -f UTF-16LE -t UTF-8 "$sheet"; else cat "$sheet"; fi | tr '\000\002\003\015' '\001\001\001\002'
  printf '%s' "$etx"
} | sed -e "1s/^$bom//" -e "s/$stx\$//" -e "s/$etx\$//" | tr '\002' '\001'
