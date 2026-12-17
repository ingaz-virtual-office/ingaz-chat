#!/usr/bin/env bash
# Fetches the newest encrypted backup from the private backups repo into /downloads/backups.
# Used by the daily Drive step: fetch here, then upload with the Drive integration.
# Needs a GitHub token with repo read on ingaz-virtual-office/ingaz-chat-backups:
#   GH_TOKEN=... scripts/fetch_latest_backup.sh
set -euo pipefail
REPO="${BACKUP_REPO:-ingaz-virtual-office/ingaz-chat-backups}"
OUT="${OUT_DIR:-/downloads/backups}"
: "${GH_TOKEN:?set GH_TOKEN (repo read on $REPO)}"
mkdir -p "$OUT"
LATEST=$(curl -s -H "Authorization: token $GH_TOKEN" "https://api.github.com/repos/$REPO/contents/daily" \
  | python3 -c 'import json,sys; names=[f["name"] for f in json.load(sys.stdin) if f["name"].endswith(".enc")]; print(sorted(names)[-1] if names else "")')
[ -n "$LATEST" ] || { echo "no .enc backup found in $REPO/daily" >&2; exit 1; }
curl -sL -H "Authorization: token $GH_TOKEN" -H "Accept: application/vnd.github.raw" \
  "https://api.github.com/repos/$REPO/contents/daily/$LATEST" -o "$OUT/$LATEST"
echo "$OUT/$LATEST"
