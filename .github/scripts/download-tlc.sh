#!/bin/bash
# Downloads the TLC jar to $TLA2TOOLS. TLC_TOOL in run.ts pins the release and
# checksum the skill installs with mise, so CI checks the same jar. Run it from
# the statechart scripts folder.
set -eo pipefail

pin=$(node -e 'const [, sum, version] = require("fs").readFileSync("run.ts", "utf8").match(/const TLC_TOOL =\s*"[^"]*sha256:([0-9a-f]{64})\]@([^"]+)"/); console.log(version, sum);')
read -r version sum <<< "$pin"
curl --proto '=https' --tlsv1.2 --fail --location --output "$TLA2TOOLS" \
  "https://github.com/tlaplus/tlaplus/releases/download/v$version/tla2tools.jar"
echo "$sum  $TLA2TOOLS" | sha256sum --check
