# chubby.run

A static, responsive site tracking one runner's training progress toward the
**2027 TCS London Marathon** (24–25 April 2027) — countdown, mileage/elevation/pace
charts, an interactive route map, a photo grid, and a medal gallery. Training data
is pulled from the Strava API and refreshed daily.

## Structure

```
index.html            Page markup
css/styles.css         Design system + responsive layout
js/main.js              Nav, countdown, lightbox, wires data into charts/map
js/charts.js            Dependency-free SVG bar/line charts
js/map.js                Leaflet route map (decodes Strava's polylines)
js/polyline.js           Google/Strava encoded-polyline decoder
scripts/fetch-strava.js  Pulls activities from Strava, writes data/activities.json
scripts/serve.js         Local static file server (blocks .env/scripts/etc.)
data/activities.json     Generated data file the front-end reads (content changes daily)
assets/                  Web-optimized copies of logos/gallery/medals + favicon set
.github/workflows/       Daily GitHub Actions cron to refresh Strava data
```

## Local setup

```bash
npm install
npm run fetch-strava   # pulls fresh data into data/activities.json
npm run serve          # http://localhost:8080
```

## Strava credentials

Stored in `.env` (git-ignored, never committed, never sent to the browser):

```
STRAVA_CLIENT_ID=...
STRAVA_CLIENT_SECRET=...
STRAVA_ACCESS_TOKEN=...
STRAVA_REFRESH_TOKEN=...
```

`fetch-strava.js` refreshes the access token on every run and rewrites `.env`
with whatever Strava returns (Strava has not been rotating the refresh token in
testing, but the script handles it either way).

**Required OAuth scope:** the token must include `activity:read_all` (the
default `read` scope Strava grants on first authorization is not enough — the
activities endpoint will 401 with `activity:read_permission missing`). If you
ever need to re-authorize, visit:

```
https://www.strava.com/oauth/authorize?client_id=YOUR_CLIENT_ID&redirect_uri=http://localhost&response_type=code&approval_prompt=force&scope=read,activity:read_all
```

then exchange the returned `code` for tokens via `POST https://www.strava.com/oauth/token`.

## Daily refresh

`.github/workflows/refresh-strava.yml` runs every 2 hours: it fetches Strava (and
Oura, once set up — see below), commits data that really changed, and deploys. To enable it once this
repo is pushed to GitHub:

1. Push this repo to GitHub.
2. In repo Settings → Secrets and variables → Actions, add:
   `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_ACCESS_TOKEN`, `STRAVA_REFRESH_TOKEN`
   (copy the current values from your local `.env`).
3. The workflow also supports manual runs via the "Run workflow" button.

If you'd rather refresh from your own machine instead of GitHub Actions, add a
local cron entry:

```
0 7 * * * cd /path/to/chubby.run && npm run fetch-strava
```

## Mission Control v2 (`index2.html`) and Oura data

`index2.html` keeps Mission Control's countdown, telemetry, marathon projection,
map, trends and activity log, and adds a performance lab that reads
`data/oura.json` next to the Strava data:

```
js/perf-model.js     Training load (TRIMP, fitness/fatigue/form), 28-day baselines,
                     recovery index, travel detection, insights. Pure functions; also
                     loads in Node for checks.
js/perf-charts.js    SVG charts with crosshair tooltips and table views
js/performance.js    Renders the new sections
css/index2.css       v2 design layer on top of css/styles.css
scripts/fetch-oura.js  Pulls Oura API v2 data, writes data/oura.json
scripts/sync-oura.sh   Mac fallback: fetch + commit + push from a private clone (~/.chubby-run-sync)
scripts/oura-authorize.js   One-time GitHub sign-in for Oura (see below)
scripts/oura-token-store.js Encrypted token file used by GitHub (.github/oura-token.enc)
scripts/commit-data.sh      Workflow commit step (skips fetched_at-only changes)
```

### Oura from GitHub (no Mac needed)

The refresh workflow fetches Oura itself once three repository secrets exist.
It uses its **own** Oura app, because refresh tokens are single-use and sharing one
with the Mac's MCP server would break both. The rotating token pair lives in
`.github/oura-token.enc`, encrypted (AES-256-GCM) with the `OURA_TOKEN_KEY` secret;
each run commits the rotated file. Old copies in git history are spent tokens.

One-time setup, on the Mac:

1. At https://cloud.ouraring.com/oauth/applications create a new app with redirect
   URI `http://localhost:3001/callback`.
2. `npm run oura-authorize` — paste the app's client ID and secret, approve in the
   browser, then add the three secrets it copies to your clipboard one at a time:
   `OURA_CLIENT_ID`, `OURA_CLIENT_SECRET`, `OURA_TOKEN_KEY`.
3. Commit and push `.github/oura-token.enc`. The push starts a run that fetches Oura.
4. Once a run shows "Fetch latest Oura data" passing, stop the Mac job so only one
   copy writes `data/oura.json`: `bash scripts/sync-oura.sh --uninstall`.

If a run's Oura step fails with "token refresh failed" (e.g. the Oura app access was
revoked), run `OURA_TOKEN_KEY=… npm run oura-authorize` again with the same key, or
without it to make a new key (then update the secret), and push the new file.

### Oura from the Mac (fallback)

The Mac sync shares the MCP server's sign-in (`~/.oura-mcp/credentials.json`):

```bash
npm run fetch-oura                    # refresh data/oura.json in this working copy
npm run sync-oura                     # fetch, commit and push from ~/.chubby-run-sync
bash scripts/sync-oura.sh --install   # run the sync at 09:15 and 21:15 daily (launchd)
bash scripts/sync-oura.sh --uninstall
```

A push that changes `data/oura.json` triggers the refresh workflow, which deploys.
Log: `~/Library/Logs/chubby-run-oura-sync.log`.
Note that `data/oura.json` is served publicly, like `data/activities.json`.

## Deploying

The site is fully static (`index.html` + `css/` + `js/` + `assets/` + `data/`)
— any static host works (Netlify, Vercel, GitHub Pages, S3, etc.). Do **not**
deploy the `.env` file, `scripts/`, `logos/`, or `gallery/` (raw) directories —
only what `scripts/serve.js` allow-lists is meant to be public; configure your
host's publish directory / ignore rules the same way.

## Editing content

Replace the two `[Editable placeholder]` paragraphs and the `about-facts` list
in `index.html`'s About section with the athlete's real bio, goal time, and
story. Everything else (stats, charts, map, gallery, medals) is either data-driven
or reads directly from the `assets/` folders.
