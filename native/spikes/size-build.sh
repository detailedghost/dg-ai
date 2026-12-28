#!/bin/bash
# usage: size-build.sh <name> [msbuild properties...]
# Publishes native/src/Dg.Cli for linux-x64 into <out>/<name> and prints raw and zstd bytes.
set -euo pipefail
name=$1
shift
out=${SPIKE_OUT:-$HOME/.local/state/ai/p/tg}
root=$(cd "$(dirname "$0")/../.." && pwd)
export MSBUILDDISABLENODEREUSE=1 DOTNET_CLI_USE_MSBUILD_SERVER=0 DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1
cd "$root"
flock "$HOME/.local/state/ai/p/suite.lock" "$HOME/.local/state/ai/p/cap.sh" timeout 2400 dotnet publish native/src/Dg.Cli \
  -r linux-x64 -c Release -o "$out/$name" -p:UseSharedCompilation=false \
  -p:TreatWarningsAsErrors=true -p:EnableTrimAnalyzer=true -p:EnableAotAnalyzer=true -p:EnableSingleFileAnalyzer=true "$@" \
  > "$out/$name.log" 2>&1
raw=$(wc -c < "$out/$name/dg")
zst=$(zstd -19 -c "$out/$name/dg" | wc -c)
echo "$name raw $raw zstd $zst"
