#!/bin/bash
# Release zum Tag $TAG anlegen oder erneuern (.github/workflows/release.yml); braucht gh mit GH_TOKEN und GH_REPO
set -euo pipefail

# Der flache Checkout holt nur den Commit, nicht das Tag-Objekt mit der Beschreibung
git fetch -q --force origin "refs/tags/$TAG:refs/tags/$TAG"
TITLE=$(git for-each-ref "refs/tags/$TAG" --format='%(contents:subject)')
git for-each-ref "refs/tags/$TAG" --format='%(contents:body)' \
  | sed '/^-----BEGIN PGP SIGNATURE-----/,$d' \
  | sed '/^[[:space:]]*$/d; s/^[-*][[:space:]]*//; s/^/- /' > release-notes.md

ALL=$(gh api "repos/$GH_REPO/releases?per_page=50")
OWN=$(jq -c --arg t "$TAG" '[.[] | select(.tag_name == $t)][0] // empty' <<< "$ALL")
APPS_FROM='Apps unverändert aus Version '

if [ -n "$OWN" ] && [ "$(jq '.assets | length' <<< "$OWN")" -gt 0 ]; then
  # Dateien sind schon da: nur Text und Stand erneuern, den Hinweis auf die Herkunft behalten
  jq -r '.body // ""' <<< "$OWN" | grep -F "$APPS_FROM" >> release-notes.md || true
else
  LAST=$(jq -c --arg t "$TAG" '[.[] | select(.tag_name != $t and (.draft | not) and (.assets | length) > 0)][0] // empty' <<< "$ALL")
  if [ -n "$LAST" ]; then
    LAST_TAG=$(jq -r .tag_name <<< "$LAST")
    LAST_VERSION=${LAST_TAG#app-}   # bis 2.1.0 hingen die Dateien am Tag app-v…
    NOTE=$(jq -r '.body // ""' <<< "$LAST" | grep -F "$APPS_FROM" || true)
    printf '%s\n' "${NOTE:-- $APPS_FROM${LAST_VERSION#v}}" >> release-notes.md
    gh release download "$LAST_TAG" --dir dist
  else
    echo "::warning::Kein früheres Release mit App-Dateien gefunden."
  fi
fi

[ -n "$OWN" ] || gh release create "$TAG" --draft --verify-tag --title "$TITLE" --notes-file release-notes.md
[ ! -d dist ] || gh release upload "$TAG" dist/* --clobber
gh release edit "$TAG" --title "$TITLE" --notes-file release-notes.md --draft=false --latest
cat release-notes.md
