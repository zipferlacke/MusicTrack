#!/usr/bin/env bash
# Die deutschen Werbebilder (fastlane) als Screenshots der Web-App: Chrome zeigt sie beim
# Installieren. Erst `gjs ../takeShots/takeShots.js all tools/takeshots.json`, dann dieses Skript.
set -euo pipefail
cd "$(dirname "$0")/.."
QUELLE=fastlane/metadata/android/de-DE/images
ZIEL=web/appdata/screenshots
mkdir -p "$ZIEL"
rm -f "$ZIEL"/*.webp
for art in phone:narrow tenInch:wide; do
  for bild in "$QUELLE/${art%%:*}Screenshots"/*.png; do
    name=$(basename "$bild" .png)
    magick "$bild" -resize '1920x1920>' -quality 85 -define webp:method=6 "$ZIEL/${art##*:}-$name.webp"
  done
done
ls -lh "$ZIEL"
