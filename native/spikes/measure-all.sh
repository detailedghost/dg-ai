#!/bin/bash
# Publishes the baseline and each variant of the size spike in one run and writes <out>/summary.txt.
# Start it as: flock <suite.lock> <cap.sh> timeout 10800 native/spikes/measure-all.sh
set -u
out=${SPIKE_OUT:-$HOME/.local/state/ai/p/tg}
root=$(cd "$(dirname "$0")/../.." && pwd)
export MSBUILDDISABLENODEREUSE=1 DOTNET_CLI_USE_MSBUILD_SERVER=0 DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1
cd "$root"
summary=$out/summary.txt
: > "$summary"

publish() {
  local name=$1
  shift
  dotnet publish native/src/Dg.Cli -r linux-x64 -c Release -o "$out/$name" -p:UseSharedCompilation=false \
    -p:EnableTrimAnalyzer=true -p:EnableAotAnalyzer=true -p:EnableSingleFileAnalyzer=true "$@" > "$out/$name.log" 2>&1
  local code=$?
  if [ $code -ne 0 ] || [ ! -f "$out/$name/dg" ]; then
    echo "$name: publish failed ($code)" >> "$summary"
    return 1
  fi
  local raw zst warn
  raw=$(wc -c < "$out/$name/dg")
  zst=$(zstd -19 -c "$out/$name/dg" | wc -c)
  warn=$(grep -c -E 'warning (IL|ILC)[0-9]*|IL[0-9]{4}' "$out/$name.log")
  echo "$name: raw $raw zstd $zst warnings $warn" >> "$summary"
}

env_line="sdk $(dotnet --version), $(uname -sr), $(git rev-parse --short HEAD)"
echo "env: $env_line" >> "$summary"
publish base -p:TreatWarningsAsErrors=true
publish A -p:TraySpike=A -p:TreatWarningsAsErrors=false -p:TrimmerSingleWarn=false
publish B -p:TraySpike=B -p:TreatWarningsAsErrors=false -p:TrimmerSingleWarn=false
publish C -p:TraySpike=C -p:TreatWarningsAsErrors=false -p:TrimmerSingleWarn=false

field() { grep "^$1:" "$summary" | sed -E "s/.* $2 ([0-9]+).*/\1/"; }
rawB=$(field B raw)
rawC=$(field C raw)
warnB=$(field B warnings)
sel=C
if [ -n "${rawB:-}" ] && [ -n "${rawC:-}" ] && [ "${warnB:-1}" -eq 0 ] && [ $((rawB - rawC)) -lt 150000 ]; then sel=B; fi
echo "selected: $sel" >> "$summary"
publish SEL -p:TraySpike=$sel
publish WL -p:TraySpike=$sel -p:TrayWayland=true -p:TreatWarningsAsErrors=false -p:TrimmerSingleWarn=false
publish MAP -p:TraySpike=$sel -p:IlcGenerateMapFile=true
map=$(find native/src/Dg.Cli/obj -name '*.map.xml' -o -name 'dg.map*' 2>/dev/null | head -1)
if [ -n "$map" ]; then
  if grep -q SpikeWindowsOnly "$map"; then echo "Platform trim: no ($map)" >> "$summary"; else echo "Platform trim: yes ($map)" >> "$summary"; fi
else
  echo "Platform trim: map file not found" >> "$summary"
fi
dotnet publish native/spikes/tray-desktop/TrayDesktop.csproj -r linux-x64 -c Release -o "$out/desktop" -p:UseSharedCompilation=false -p:TraySpike=$sel -p:TreatWarningsAsErrors=false > "$out/desktop.log" 2>&1
echo "desktop: exit $? $(ls -l "$out/desktop/Dg.Spikes.TrayDesktop" 2>&1 | awk '{print $5}')" >> "$summary"
echo done >> "$summary"
