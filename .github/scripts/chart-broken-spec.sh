#!/bin/bash
# Charts a spec with a broken rule into $OUT, and checks that statechart exits 1
# and writes the committed report and chart. Run it from the statechart scripts
# folder.
set -eo pipefail

corpus=test/corpus/MediaPlayer
status=0
node --disable-warning=ExperimentalWarning statechart.ts "$corpus/MediaPlayer.tla" --view "$corpus/view.mjs" --out "$OUT" || status=$?
echo "statechart exited $status"
test "$status" -eq 1
diff "$corpus/report.md" "$OUT/report.md"
diff "$corpus/chart.mmd" "$OUT/chart.mmd"
