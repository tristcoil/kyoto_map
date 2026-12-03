#!/usr/bin/env bash
# Build more of the USA mode: the states given (postal codes, in that order; DC, PR, VI, GU, AS, MP too), or with
# none everything not built yet; then the area map again. Resumable: stop it any time (Ctrl+C) and run it again.
# The machine is kept awake meanwhile (systemd-inhibit: no sleep, no idle suspend, the lid does not suspend), and
# only one build runs at a time.
#
#   bash scripts/usa/more.sh CO CA HI     three states
#   bash scripts/usa/more.sh              everything left (about a day and a half on 10 workers)
#   node scripts/usa/build.mjs --status   what is built, and how long each state would take
#   WORKERS=8 bash scripts/usa/more.sh TX   fewer workers (default: by cores and free memory)
set -euo pipefail
cd "$(dirname "$0")/../.."
for a in "$@"; do
  case "$a" in -*) echo "more.sh takes state codes only (e.g. CO CA), not '$a'; see the top of this file" >&2; exit 2 ;; esac
done
states=$(IFS=,; printf '%s' "$*")
args=()
[ -n "$states" ] && args+=("--states=$states")
[ -n "${WORKERS:-}" ] && args+=("--workers=$WORKERS")
# one run at a time (a second one would build the same border blocks into the same files)
DATA="${USA_DATA:-.cache/usa}"
mkdir -p "$DATA"
exec 9> "$DATA/more.lock"
flock -n 9 || { echo "a USA build is already running (more.sh or all.sh): wait for it, or stop it first" >&2; exit 2; }
trap 'echo; echo "stopped: run the same command again to go on; to see what is built so far meanwhile: node scripts/usa/build.mjs --manifest && node scripts/usa/overview.mjs" >&2; exit 130' INT TERM
# the blocks, then the area map: also after some blocks failed (the rest is built: exit 1), not when nothing was
# attempted (exit 2: an unknown state, another build running)
build() {
  local rc=0
  node scripts/usa/build.mjs "$@" || rc=$?
  [ "$rc" -ge 2 ] && return "$rc"
  node scripts/usa/overview.mjs
  return "$rc"
}
export -f build
rc=0
if command -v systemd-inhibit > /dev/null; then
  systemd-inhibit --what=sleep:idle:handle-lid-switch --who="USA map build" --why="building the offline map" --mode=block bash -c 'build "$@"' _ "${args[@]}" || rc=$?
else
  build "${args[@]}" || rc=$?
fi
if [ "$rc" -eq 0 ]; then echo "done: reload the USA page in the browser"
elif [ "$rc" -eq 1 ]; then echo "some blocks failed (see above): the rest is built and on the map; run the same command again to retry them" >&2
fi
exit "$rc"
