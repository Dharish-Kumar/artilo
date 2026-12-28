#!/usr/bin/env bash
# Put the current code on a private test address (a Firebase preview channel) for 7 days.
# The live site is not changed.  Usage:  scripts/preview.sh [name]
# NOTE: the preview uses the SAME database and Drive folders as the live site, so anything
# you create there is real. Use clearly named test requests and delete them afterwards.
set -euo pipefail
cd "$(dirname "$0")/.."
CHANNEL="${1:-preview}"
firebase hosting:channel:deploy "$CHANNEL" --expires 7d
echo
echo "First time only: add the preview address above to"
echo "  1) Firebase console → Authentication → Settings → Authorized domains"
echo "  2) Google Cloud console → APIs & Services → Credentials → your OAuth client → Authorized JavaScript origins"
