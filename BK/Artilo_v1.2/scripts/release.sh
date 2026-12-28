#!/usr/bin/env bash
# Release a new version: update public/version.json, add a CHANGES.md heading,
# commit + tag in Git, deploy to Firebase, push to GitHub.
#   Usage:  scripts/release.sh 1.2.1 "Fixed the upload retry message"
# Run it from Git Bash on Windows, or Terminal on Mac/Linux.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:-}"
NOTE="${2:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: scripts/release.sh 1.2.1 \"what changed\""
  echo "Current version: $(grep -o '"version": *"[^"]*"' public/version.json | cut -d'"' -f4)"
  exit 1
fi
if [ ! -f public/js/config.js ]; then
  echo "public/js/config.js is missing. Copy your config file there first."; exit 1
fi

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null; then
    echo "Version $VERSION was already released. Use a higher number."; exit 1
  fi
  if [ -n "$(git status --porcelain)" ]; then
    echo "You have changes that aren't committed yet. Commit them first:"
    echo "  git add -A && git commit -m \"describe the change\""
    exit 1
  fi
  USE_GIT=1
else
  echo "Note: this folder isn't a Git repository yet, so no version history is kept. See RELEASE.md."
  USE_GIT=0
fi

TODAY="$(date +%F)"
printf '{\n  "version": "%s",\n  "released": "%s"\n}\n' "$VERSION" "$TODAY" > public/version.json

# New heading at the top of CHANGES.md (below the title)
{
  head -n 1 CHANGES.md
  echo
  echo "## $VERSION — $TODAY"
  [ -n "$NOTE" ] && echo "- $NOTE"
  tail -n +2 CHANGES.md
} > CHANGES.md.tmp && mv CHANGES.md.tmp CHANGES.md

if [ "$USE_GIT" = 1 ]; then
  git add -A
  git commit -m "Release v$VERSION${NOTE:+: $NOTE}"
  git tag -a "v$VERSION" -m "${NOTE:-Release v$VERSION}"
fi

echo "Deploying v$VERSION to Firebase…"
firebase deploy --only hosting,firestore:rules,firestore:indexes -m "v$VERSION${NOTE:+ - $NOTE}"

if [ "$USE_GIT" = 1 ] && git remote | grep -q .; then
  git push --follow-tags
fi
echo "Done. Version $VERSION is live. People with the app open will see a 'new version' bar."
