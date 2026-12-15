#!/bin/bash
# Pulls fresh Oura data and publishes it to the site.
#
# Runs on the Mac that holds the Oura MCP credentials (~/.oura-mcp/credentials.json).
# Oura refresh tokens are single-use, so this can't run in GitHub Actions — it
# would fight the local MCP server for the token. Instead it:
#   1. keeps a private clone in ~/.chubby-run-sync (your working copy is never touched),
#   2. resets it to origin/main and writes data/oura.json into it,
#   3. commits and pushes only if the data changed — the push triggers the
#      "Refresh Strava data" workflow, which also refreshes Strava and deploys.
#
#   npm run sync-oura                    run once now
#   bash scripts/sync-oura.sh --install  run at 09:15 and 21:15 every day (launchd)
#   bash scripts/sync-oura.sh --uninstall
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SYNC_DIR="${CHUBBY_SYNC_DIR:-$HOME/.chubby-run-sync}"
LABEL="run.chubby.oura-sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/chubby-run-oura-sync.log"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

if [[ "${1:-}" == "--install" ]]; then
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$SCRIPT_DIR/sync-oura.sh</string></array>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>15</integer></dict>
    <dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>15</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  log "installed $LABEL (09:15 and 21:15 daily) — log: $LOG"
  exit 0
fi

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  log "removed $LABEL"
  exit 0
fi

REPO_URL="$(git -C "$SCRIPT_DIR/.." remote get-url origin)"
if [[ ! -d "$SYNC_DIR/.git" ]]; then
  log "cloning $REPO_URL into $SYNC_DIR"
  git clone --quiet "$REPO_URL" "$SYNC_DIR"
fi

cd "$SYNC_DIR"
git fetch --quiet origin main
git checkout --quiet main
git reset --quiet --hard origin/main

OURA_OUT="$SYNC_DIR/data/oura.json" node "$SCRIPT_DIR/fetch-oura.js"

git add data/oura.json
if git diff --cached --quiet; then
  log "no change in Oura data"
  exit 0
fi

git -c user.name="chubby-run-bot" -c user.email="actions@users.noreply.github.com" \
  commit --quiet -m "chore: Oura data refresh"
for attempt in 1 2 3; do
  if git push --quiet origin main; then
    log "pushed Oura data — GitHub Actions will deploy it"
    exit 0
  fi
  log "push rejected (attempt $attempt), rebasing on origin/main"
  git pull --quiet --rebase origin main
done
log "could not push after 3 attempts"
exit 1
