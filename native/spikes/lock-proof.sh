#!/bin/bash
# usage: lock-proof.sh <dg-binary>
# Use the variant A binary (no D-Bus). Proves that dg tray refuses a second copy and that kill -9 frees the lock. Uses a temporary DG_HOME and no display.
set -u
bin=$1
base=${SPIKE_OUT:-$HOME/.local/state/ai/p/tg}
work=$(mktemp -d "$base/lk.XXXX")
export HOME="$work/home" DG_HOME="$work/dg" DG_PORT=0 DG_FRONT=1
export DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent
unset WAYLAND_DISPLAY
mkdir -p "$HOME"
pids=()
cleanup() {
  for p in "${pids[@]}"; do kill -9 "$p" 2>/dev/null; done
  rm -rf "$work"
}
trap cleanup EXIT
"$bin" tray >"$work/first.out" 2>&1 &
first=$!
pids+=("$first")
for _ in $(seq 1 50); do grep -q 'stub ready' "$work/first.out" && break; sleep 0.1; done
second=$("$bin" tray 2>&1 </dev/null; echo "exit $?")
echo "second: $second"
kill -0 "$first" 2>/dev/null && echo "first still running: yes" || echo "first still running: no"
kill -9 "$first"
wait "$first" 2>/dev/null
start=$(date +%s%3N)
"$bin" tray >"$work/third.out" 2>&1 &
third=$!
pids+=("$third")
for _ in $(seq 1 50); do grep -q 'stub ready' "$work/third.out" && break; sleep 0.05; done
end=$(date +%s%3N)
grep -q 'stub ready' "$work/third.out" && echo "third took the lock in $((end - start)) ms" || echo "third did not take the lock"
if grep -q 'stub ready' "$work/third.out" && [ $((end - start)) -lt 1000 ]; then echo "Lock: fileshare"; else echo "Lock: flock"; fi
