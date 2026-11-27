#!/usr/bin/env bash
# save-to-dropbox.sh - copy the project from the WSL working copy into Dropbox.
#
#     bash scripts/save-to-dropbox.sh
#
# Does two things:
#   1. If a git remote named "dropbox" exists, pushes all committed work to it.
#      (This is what other computers pull from. It never creates commits itself.)
#   2. Mirrors the source files into a plain Dropbox folder, one way, so the latest
#      source can be read from Windows. Build output and .git are left out.
#      Files deleted here are deleted from the mirror too. Never edit the mirror directly.
#
# Locations (override with environment variables if Dropbox is elsewhere on a machine):
#   LCMS_DROPBOX         default: /mnt/d/Dropbox/lcmsworld
#   mirror folder        $LCMS_DROPBOX/lcmsworld-web
#   git remote (bare)    $LCMS_DROPBOX/lcmsworld-web.git

set -eu
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DROPBOX="${LCMS_DROPBOX:-/mnt/d/Dropbox/lcmsworld}"
MIRROR="$DROPBOX/lcmsworld-web"

case "$REPO" in
  /mnt/*) echo "This script must be run from the WSL working copy, not from a Windows drive."; exit 1 ;;
esac
if [ ! -d "$DROPBOX" ]; then
  echo "Dropbox folder not found: $DROPBOX (set LCMS_DROPBOX)"; exit 1
fi
if [ ! -f "$REPO/PLAN.md" ]; then
  echo "PLAN.md not found in $REPO - refusing to mirror from an unexpected folder."; exit 1
fi

# 1. git push ------------------------------------------------------------------
if git -C "$REPO" remote get-url dropbox >/dev/null 2>&1; then
  if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
    echo "Note: there are uncommitted changes. They go to the plain mirror, but other"
    echo "      computers only receive committed work."
  fi
  git -C "$REPO" push dropbox --all
  git -C "$REPO" push dropbox --tags
else
  echo "No git remote named 'dropbox' - skipping git push (see SETUP.md)."
fi

# 2. plain mirror --------------------------------------------------------------
# The mirror must either not exist yet, be empty, or already contain PLAN.md,
# so that --delete can never empty an unrelated folder.
if [ -d "$MIRROR" ] && [ -n "$(ls -A "$MIRROR")" ] && [ ! -f "$MIRROR/PLAN.md" ]; then
  echo "Mirror folder exists but does not look like this project: $MIRROR"; exit 1
fi
mkdir -p "$MIRROR"
rsync -rt --delete --modify-window=2 \
  --exclude '.git/' \
  --exclude 'target/' \
  --exclude 'node_modules/' \
  --exclude 'dist/' \
  --exclude 'viewer/src/wasm-pkg/' \
  --exclude 'viewer/test-results/' \
  --exclude 'viewer/playwright-report/' \
  --exclude 'testdata/synth/' \
  --exclude 'testdata/out/' \
  --exclude 'viewer/plugins-local/' \
  "$REPO/" "$MIRROR/"
echo "Mirrored source to: $MIRROR"
