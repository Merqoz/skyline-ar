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
# the GeoNames file is downloaded, read and deleted. A build that finds far
# fewer names than its scope should have fails (a broken download), so the
# workflow publishes nothing and the packs already online stay.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCOPE=${1:-world}
OUT=${2:-site}
WHO="github.com/${GITHUB_REPOSITORY:-skyline-ar}"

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
echo "Summits from $OSM; places from $GN"

mkdir -p "$OUT"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Places first: the smaller download, and a quick failure if GeoNames is down.
curl -fsSL -A "SkylineAR place pack ($WHO)" -o "$TMP/geonames.zip" "$GN"
python "$HERE/build_places.py" --input "$TMP/geonames.zip" --out "$OUT/places/v1" \
  --source "$(basename "$GN") (GeoNames, $(date -u +%F))" --min-count "$MIN_PLACES"
rm -f "$TMP/geonames.zip"

# The file's own name (planet-YYMMDD.osm.pbf) goes into the index.
NAME=$(curl -fsSL "$OSM.md5" 2>/dev/null | awk '{print $2}' || true)
NAME=${NAME:-$(basename "$OSM")}
echo "Reading $NAME from $OSM"
curl -fsSL -A "SkylineAR summit pack ($WHO)" "$OSM" \
  | python "$HERE/build_pack.py" --input - --out "$OUT/peaks/v1" --source "$NAME" --min-count "$MIN_PEAKS"
