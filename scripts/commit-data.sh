#!/bin/bash
# Used by the refresh workflow after the Strava/Oura fetches.
#  - Commits a data file only when its content really changed (fetched_at ignored),
#    so a refresh every two hours doesn't add a commit every two hours.
#  - Always commits a rotated GitHub Oura token (.github/oura-token.enc): Oura
#    refresh tokens are single-use, so losing the new one would break the next run.
#  - Leaves the freshly fetched files in the working tree, so the deploy still
#    ships the latest "synced" time even when nothing is committed.
set -euo pipefail
git config user.name "chubby-run-bot"
git config user.email "actions@users.noreply.github.com"

KEEP="${RUNNER_TEMP:-/tmp}/fresh-data"
rm -rf "$KEEP" && mkdir -p "$KEEP"
labels=()

for f in data/activities.json data/oura.json; do
  [ -f "$f" ] || continue
  if git cat-file -e "HEAD:$f" 2>/dev/null && node -e '
    const fs = require("fs"), { execFileSync } = require("child_process"), f = process.argv[1];
    const strip = (s) => { const j = JSON.parse(s); delete j.fetched_at; return JSON.stringify(j); };
    const before = strip(execFileSync("git", ["show", `HEAD:${f}`], { encoding: "utf8", maxBuffer: 1 << 30 }));
    process.exit(before === strip(fs.readFileSync(f, "utf8")) ? 0 : 1);' "$f"; then
    cp "$f" "$KEEP/"            # same data, newer fetched_at: deploy it, don't commit it
    git checkout -- "$f"
  else
    git add "$f"
    case "$f" in *activities*) labels+=("Strava");; *oura*) labels+=("Oura");; esac
  fi
done

if [ -f .github/oura-token.enc ] && [ -n "$(git status --porcelain -- .github/oura-token.enc)" ]; then
  git add .github/oura-token.enc
  [ ${#labels[@]} -eq 0 ] && labels+=("Oura token")
fi

if git diff --cached --quiet; then
  echo "[commit-data] no data changes to commit"
else
  msg="chore: data refresh ($(IFS=,; echo "${labels[*]}" | sed 's/,/, /g'))"
  git commit -q -m "$msg"
  for attempt in 1 2 3; do
    if git pull -q --rebase --autostash origin main && git push -q origin HEAD:main; then
      echo "[commit-data] pushed: $msg"; break
    fi
    [ "$attempt" = 3 ] && { echo "[commit-data] push failed after 3 attempts"; exit 1; }
    sleep 5
  done
fi

cp "$KEEP"/*.json data/ 2>/dev/null || true
