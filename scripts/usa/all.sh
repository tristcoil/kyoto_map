#!/usr/bin/env bash
# The whole USA mode, from nothing to <data>/out (see docs/usa-data.md). Every step is resumable: run it again after
# an interruption and it continues where it stopped. Roughly: downloads 3-4 h (12.3 GB OSM, 21 GB elevation,
# 30 GB buildings, at ~10 MB/s), Planetiler ~1 h, the build about a day on 10 workers, ~150 GB on disk at the end.
set -euo pipefail
# a laptop must not sleep through it (the first full run lost 13 h to suspend): the whole run under an inhibitor
if [ -z "${USA_AWAKE:-}" ] && command -v systemd-inhibit > /dev/null; then
  USA_AWAKE=1 exec systemd-inhibit --what=sleep:idle:handle-lid-switch --who="USA map build" --why="building the offline map" --mode=block bash "$0" "$@"
fi
cd "$(dirname "$0")/../.."
# one run at a time, shared with scripts/usa/more.sh
mkdir -p "${USA_DATA:-.cache/usa}"
exec 9> "${USA_DATA:-.cache/usa}/more.lock"
flock -n 9 || { echo "a USA build is already running (more.sh or all.sh): wait for it, or stop it first" >&2; exit 2; }
node scripts/usa/coverage.mjs          # which z14 tiles are US land (Census outlines)
node scripts/usa/fetch-dem.mjs         # elevation: Mapterhorn z12 over that land
node scripts/usa/osm.mjs               # OSM extracts -> z14 vector tiles (US, Puerto Rico, Virgin Islands, Pacific)
node scripts/usa/buildings.mjs         # Overture buildings -> one file per block
node scripts/usa/build.mjs --workers="${WORKERS:-10}"
node scripts/usa/overview.mjs          # the area map's pyramid and the place index
echo "the USA mode is built: $(date)"
# to build in stages instead: bash scripts/usa/more.sh CO CA (some states, then the area map); node scripts/usa/build.mjs --status
