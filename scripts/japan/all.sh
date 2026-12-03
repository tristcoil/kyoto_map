#!/usr/bin/env bash
# The Japan mode's data for all of Japan, step by step (docs/japan-mode.md). Every step is resumable and skips
# what is already done: after an interruption (network, the laptop asleep), run this again.
#   bash scripts/japan/all.sh          (≈20 min of elevation, ≈1 h of PLATEAU, ≈1.5 h of building)
#   bash scripts/japan/all.sh cells    only the mobile networks (OpenCelliD → out/cells/), none of the steps before
set -euo pipefail
cd "$(dirname "$0")/../.."
# the mobile networks for the RAN simulation: independent of the map's data (≈560 MB once, then ≈40 s; skipped
# when out/cells/ is up to date; only the files whose content changes are rewritten, each atomically, so the app
# can stay open)
if [ "${1:-}" = "cells" ]; then node scripts/japan/cells.mjs; exit 0; fi
node scripts/japan/coverage.mjs
node scripts/japan/dem-mirror.mjs                 # elevation from the bulk mirror, rendered on all cores (≈20 min)
# or, slower (≈9 h) but with tiles GSI's server itself served (no approval needed to republish them):
#   node scripts/japan/fetch-dem.mjs --parallel=4
node scripts/japan/osm.mjs --heap=6g
node scripts/japan/plateau.mjs
node scripts/japan/build.mjs --workers=10
node scripts/japan/overview.mjs
node scripts/japan/cells.mjs
echo "all of Japan built: $(date)"
