#!/bin/bash
# Release zum Tag $TAG anlegen oder erneuern; braucht gh mit GH_TOKEN und GH_REPO. $NAME steht vor dem Titel.
# In WMap, MusicTrack, WMucon und WKeePass dieselbe Datei.
#   release.sh          ohne App-Bau (release.yml, Tag v…): App-Dateien aus dem letzten Release, das welche hat
#   release.sh ORDNER   nach dem App-Bau (Tag app-v…): alle Dateien aus ORDNER, andere App-Dateien fallen weg
set -euo pipefail
BUILT=${1:-}

# Der flache Checkout holt nur den Commit, nicht das Tag-Objekt mit der Beschreibung
git fetch -q --force origin "refs/tags/$TAG:refs/tags/$TAG"
if [ -z "$BUILT" ]; then
  APP=$(git ls-remote origin "refs/tags/app-$TAG^{}" | cut -f1)
  if [ -n "$APP" ] && [ "$APP" = "$(git rev-parse "$TAG^{commit}")" ]; then
    echo "app-$TAG baut die Apps zu diesem Stand und veröffentlicht das Release danach selbst."
    exit 0
  fi
fi

TITLE="${NAME:+$NAME }$(git for-each-ref "refs/tags/$TAG" --format='%(contents:subject)')"
git for-each-ref "refs/tags/$TAG" --format='%(contents:body)' \
  | sed '/^-----BEGIN PGP SIGNATURE-----/,$d' \
  | sed '/^[[:space:]]*$/d; s/^[-*][[:space:]]*//; s/^/- /' > release-notes.md

ALL=$(gh api "repos/$GH_REPO/releases?per_page=50")
OWN=$(jq -c --arg t "$TAG" '[.[] | select(.tag_name == $t)][0] // empty' <<< "$ALL")
APPS_FROM='Apps unverändert aus Version '
FILES=()

if [ -n "$BUILT" ]; then
  mapfile -d '' FILES < <(find "$BUILT" -type f -print0)
  [ ${#FILES[@]} -gt 0 ] || { echo "::error::Keine gebauten Dateien in $BUILT."; exit 1; }
elif [ -n "$OWN" ] && [ "$(jq '.assets | length' <<< "$OWN")" -gt 0 ]; then
  # Dateien sind schon da: nur Text und Stand erneuern, den Hinweis auf die Herkunft behalten
  jq -r '.body // ""' <<< "$OWN" | grep -F "$APPS_FROM" >> release-notes.md || true
else
  LAST=$(jq -c --arg t "$TAG" '[.[] | select(.tag_name != $t and (.draft | not) and (.assets | length) > 0)][0] // empty' <<< "$ALL")
  if [ -n "$LAST" ]; then
    LAST_TAG=$(jq -r .tag_name <<< "$LAST")
    LAST_VERSION=${LAST_TAG#app-}
    NOTE=$(jq -r '.body // ""' <<< "$LAST" | grep -F "$APPS_FROM" || true)
    printf '%s\n' "${NOTE:-- $APPS_FROM${LAST_VERSION#v}}" >> release-notes.md
    gh release download "$LAST_TAG" --dir dist
    mapfile -d '' FILES < <(find dist -type f -print0)
  else
    echo "::warning::Kein früheres Release mit App-Dateien gefunden."
  fi
fi

# Bis alle Dateien da sind, bleibt ein neues Release ein Entwurf
[ -n "$OWN" ] || gh release create "$TAG" --draft --verify-tag --title "$TITLE" --notes-file release-notes.md
[ ${#FILES[@]} -eq 0 ] || gh release upload "$TAG" "${FILES[@]}" --clobber
if [ -n "$BUILT" ] && [ -n "$OWN" ]; then
  # Übernommene Dateien mit anderem Namen (alte Version im Namen) weg; GitHub schreibt Sonderzeichen in Namen als Punkt
  plain() { sed -E 's/[^A-Za-z0-9_-]+/./g'; }
  NEW=$(for f in "${FILES[@]}"; do basename "$f"; done | plain)
  jq -r '.assets[].name' <<< "$OWN" | while IFS= read -r old; do
    grep -qxF -- "$(plain <<< "$old")" <<< "$NEW" || gh release delete-asset "$TAG" "$old" --yes
  done
fi
gh release edit "$TAG" --title "$TITLE" --notes-file release-notes.md --draft=false --latest
cat release-notes.md
