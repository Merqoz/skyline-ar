#!/usr/bin/env bash
# Builds the SkylineAR summit and place packs.
#
#   bash build.sh <world|norway> [OUT]
#
# writes OUT/peaks/v1/ and OUT/places/v1/ (OUT defaults to "site"). Both
# GitHub workflows run this: the one in this folder (packs in a repository of
# their own) and the one at the app's root (the app and its packs together).
#
# Optional, in the environment:
#   OSM_SOURCE        another .osm.pbf address for the summits
#   GEONAMES_SOURCE   another GeoNames .zip address for the places
#   GITHUB_REPOSITORY named in the downloads' User-Agent, as the download
#                     sites ask (GitHub sets it)
#
# The OpenStreetMap file is streamed through the builder and never stored;
# the GeoNames file is downloaded, read and deleted. Downloads that stall
# fail and are tried again rather than hanging. A build that finds far
# fewer names than its scope should have fails (a broken download), so the
# workflow publishes nothing and the packs already online stay.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCOPE=${1:-world}
OUT=${2:-site}
WHO="github.com/${GITHUB_REPOSITORY:-skyline-ar}"
log() { echo "[$(date -u +%H:%M:%S)] $*"; }

# Downloads give up rather than hang: a connection that cannot be made in
# 30 s, or that drops below 50 KB/s for five minutes (STALL_S, shorter in
# tests), fails, and is tried again.
STALL_S=${STALL_S:-300}
GET=(curl --fail --location --silent --show-error --connect-timeout 30
     --speed-limit 51200 --speed-time "$STALL_S")

case "$SCOPE" in
  norway)
    OSM=https://download.geofabrik.de/europe/norway-latest.osm.pbf
    GN=https://download.geonames.org/export/dump/NO.zip
    MIN_PEAKS=1000; MIN_PLACES=1000 ;;
  world)
    OSM=https://planet.openstreetmap.org/pbf/planet-latest.osm.pbf
    GN=https://download.geonames.org/export/dump/allCountries.zip
    MIN_PEAKS=300000; MIN_PLACES=1000000 ;;
  *)
    echo "build.sh: the scope is world or norway, not '$SCOPE'" >&2
    exit 64 ;;
esac
if [ -n "${OSM_SOURCE:-}" ]; then OSM=$OSM_SOURCE; MIN_PEAKS=1; fi
if [ -n "${GEONAMES_SOURCE:-}" ]; then GN=$GEONAMES_SOURCE; MIN_PLACES=1; fi
log "Summits from $OSM; places from $GN"

mkdir -p "$OUT"
TMP=$(mktemp -d)
HEARTBEAT=
# shellcheck disable=SC2329  # run by the EXIT trap
cleanup() { [ -n "$HEARTBEAT" ] && kill "$HEARTBEAT" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

# Places first: the smaller download, and a quick failure if GeoNames is down.
# A file on disk can be fetched again where it broke off, so curl retries it.
log "Downloading $(basename "$GN")"
"${GET[@]}" --retry 5 --retry-delay 30 --retry-all-errors --continue-at - \
  -A "SkylineAR place pack ($WHO)" -o "$TMP/geonames.zip" "$GN"
log "Got $(du -h "$TMP/geonames.zip" | cut -f1); building the place pack"
python "$HERE/build_places.py" --input "$TMP/geonames.zip" --out "$OUT/places/v1" \
  --source "$(basename "$GN") (GeoNames, $(date -u +%F))" --min-count "$MIN_PLACES"
rm -f "$TMP/geonames.zip"

# The file's own name (planet-YYMMDD.osm.pbf) goes into the index.
NAME=$("${GET[@]}" --max-time 60 "$OSM.md5" 2>/dev/null | awk '{print $2}' || true)
NAME=${NAME:-$(basename "$OSM")}

# The summits are read as the file streams in, so a broken-off download
# cannot be resumed: the whole read starts again, up to three times. Too few
# summits in a complete file (the builder's exit code 2) is not retried.
# A line every five minutes shows the read is still going.
# (sleep's output goes nowhere, so a sleep outliving the loop holds no pipe open.)
(while sleep 300 > /dev/null 2>&1; do log "still reading $NAME"; done) &
HEARTBEAT=$!
for attempt in 1 2 3; do
  log "Reading $NAME from $OSM (try $attempt of 3)"
  set +e
  "${GET[@]}" -A "SkylineAR summit pack ($WHO)" "$OSM" \
    | python "$HERE/build_pack.py" --input - --out "$OUT/peaks/v1" --source "$NAME" --min-count "$MIN_PEAKS"
  st=("${PIPESTATUS[@]}")
  set -e
  if [ "${st[1]}" -eq 0 ]; then log "Summit pack done"; exit 0; fi
  if [ "${st[0]}" -eq 0 ] && [ "${st[1]}" -eq 2 ]; then log "Too few summits in a complete file: not trying again"; exit 2; fi
  log "The download (curl exit ${st[0]}) or the read (exit ${st[1]}) failed"
  [ "$attempt" -lt 3 ] && sleep "${RETRY_WAIT_S:-60}"
done
log "Gave up after three tries"
exit 1
