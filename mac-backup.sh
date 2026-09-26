#!/bin/bash
# Zips up your database + uploaded photos/videos and copies the zip into a
# Google Drive folder, so a dead/lost/stolen laptop doesn't mean lost data.
# Run this by hand whenever you like (e.g. `./mac-backup.sh`), or schedule it
# to run automatically — see the note at the bottom.

set -e
cd "$(dirname "$0")"

# EDIT THIS to your actual Google Drive folder. With the Google Drive desktop
# app on a Mac, your Drive usually shows up under a path like:
#   ~/Library/CloudStorage/GoogleDrive-youremail@gmail.com/My Drive/
# Open Finder, find your Drive folder there, and update the path below.
DEST_DIR="$HOME/Library/CloudStorage/GoogleDrive-youremail@gmail.com/My Drive/NovaBackups"

mkdir -p "$DEST_DIR"

STAMP=$(date +"%Y-%m-%d_%H%M")
OUT="$DEST_DIR/nova-backup-$STAMP.zip"

zip -q -r "$OUT" data.sqlite public/uploads 2>/dev/null || true

if [ -f "$OUT" ]; then
  echo "Backed up to: $OUT"
else
  echo "Nothing to back up yet (no data.sqlite / uploads found)."
fi

# To run this automatically instead of by hand, e.g. every night at 11pm:
#   1. Run: crontab -e
#   2. Add this line (adjust the path to where this file actually lives):
#      0 23 * * * /Users/yourname/social-app/mac-backup.sh
