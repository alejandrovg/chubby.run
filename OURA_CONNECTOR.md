# Oura Ring connector: reference for Claude

Use this file as project context (for example from `CLAUDE.md`) in any project that analyzes Alex's training, recovery and sleep. It explains where the Oura data comes from, which tools exist, what their answers look like, and the details that make numbers go wrong if they're missed.

---

## 1. What it is and where it runs

| | |
|---|---|
| Server | `oura-ring-mcp` (github.com/mitchhankins01/oura-ring-mcp), patched locally so it refreshes its Oura sign-in on its own (see §6) |
| Runs on | Alex's **Mac mini**, as a local MCP server inside the **Claude desktop app** |
| Server name in Claude config | `oura` |
| Program | `/Users/avg/ClaudeCode/oura-ring-mcp/dist/oura-mcp.mjs` (one bundled file, run with Node) |
| Saved Oura sign-in | `~/.oura-mcp/credentials.json` (OAuth access + refresh token; never print or copy it) |
| Cost | Free. Oura's API needs an active Oura Membership on Gen3/Gen4 rings |
| Access | Read-only. No tool writes anything to Oura |

**Tool names by surface**

| Where Claude runs | Tool names |
|---|---|
| Claude desktop app / Claude Code on the Mac mini | `mcp__oura__<tool>` |
| Cloud session linked to the Mac (claude.ai, scheduled tasks) | `mcp__remote-devices__oura__<tool>` (load with ToolSearch first) |
| Artifact page (`mcp` capability) | server `host:oura`, and only inside the Claude desktop app on that Mac |

If the tools are missing, the Mac is asleep, Claude isn't open, or the server failed to start. Check Claude → Settings → Developer → "oura".

### Config entry (`claude_desktop_config.json`, inside `"mcpServers"`)

```json
"oura": {
  "command": "/full/path/to/node",
  "args": ["/Users/avg/ClaudeCode/oura-ring-mcp/dist/oura-mcp.mjs"],
  "env": { "OURA_CLIENT_ID": "<client id>", "OURA_CLIENT_SECRET": "<client secret>" }
}
```

To add it to **Claude Code** on the same Mac:

```bash
claude mcp add oura --env OURA_CLIENT_ID=<id> --env OURA_CLIENT_SECRET=<secret> \
  -- node /Users/avg/ClaudeCode/oura-ring-mcp/dist/oura-mcp.mjs
```

Keep the client ID and secret out of any file that goes into a repository.

---

## 2. Tool reference

All date arguments are `YYYY-MM-DD`. **Always pass explicit dates computed in America/Los_Angeles time.** When a date is left out, the server uses *UTC* "today", which is already tomorrow after 4 PM Pacific.

### Raw data (dates: `start_date`, `end_date`)

| Tool | Returns | Notes for training analysis |
|---|---|---|
| `get_sleep` | Every sleep session: score, bedtime → wake time, total sleep / time in bed, efficiency, deep/REM/light/awake, restless periods, **avg + lowest HR, avg HRV, avg breathing rate**, latency | Main source for overnight recovery. **Several sessions per day possible (naps)**: keep the longest per day |
| `get_daily_sleep` | Daily sleep score + contributors (efficiency, deep, REM, latency, timing…) | Score breakdown only, no durations |
| `get_readiness` | Readiness score; contributors (HRV balance, resting HR, recovery index, sleep balance, sleep regularity, previous night, previous day activity, activity balance, body temperature); temperature deviation + trend | Best single "ready to train?" signal |
| `get_stress` | Day summary (restored / normal / stressful), time in high stress, time in high recovery | **Today is partial** (no summary, shows `0m`): use the latest day that has a "Day Summary" |
| `get_resilience` | Level (limited / adequate / solid / strong / exceptional) + sleep recovery, daytime recovery, stress contributors | Slow-moving; watch for level drops |
| `get_spo2` | Average overnight SpO2 %, breathing disturbance index (BDI) | BDI < 5 normal |
| `get_heart_rate` | All HR readings in the range, summarized (by source: awake, rest, sleep, workout…) | Large; keep ranges short. Not a daily trend tool |
| `get_activity` | Steps, calories, high/medium/low activity time, activity score | Oura's own movement estimate, not GPS |
| `get_workouts` | Workouts Oura detected or that were imported: type, duration, intensity, calories, distance (km), source | Overlaps with Strava, so match before counting twice (§5) |
| `get_vo2_max` | VO2 max (ml/kg/min) when Oura estimates it | Sparse |
| `get_cardiovascular_age` | Estimated vascular age | Sparse |
| `get_sessions` | Meditation / breathing / relaxation sessions with HR and HRV | |
| `get_tags`, `get_enhanced_tags` | Tags Alex logged (alcohol, caffeine, late meal, custom) | Useful as confounders |
| `get_sleep_time` | Oura's recommended bedtime window | |
| `get_rest_mode` | Rest-mode periods (illness / recovery) | Defaults: last 30 days → today. Exclude these days from fitness baselines |
| `get_ring_info`, `get_personal_info` | Ring hardware; profile (age, weight, height, sex) | No dates |

### Built-in analysis

| Tool | Inputs |
|---|---|
| `analyze_hrv_trend` | `days` (default 30) |
| `analyze_sleep_quality` | `days` (default 30) |
| `analyze_temperature` | `days` (default 30) |
| `analyze_adherence` | `days` (default 30): how consistently the ring was worn. Check this before trusting trends |
| `detect_anomalies` | `days` (default 30), optional `metrics`: any of `sleep_score, hrv, heart_rate, deep_sleep, efficiency, readiness, activity` |
| `correlate_metrics` | `metric1`, `metric2` from `sleep_duration, deep_sleep, rem_sleep, hrv, heart_rate, efficiency, readiness, activity, steps`; `days` (default 30) |
| `compare_periods` | `period1_start`, `period1_end`, `period2_start`, `period2_end`; optional `metrics` from `sleep_duration, sleep_score, deep_sleep, rem_sleep, hrv, heart_rate, efficiency, readiness, activity, steps` |
| `compare_conditions` | `tag`: manual `alcohol`, `caffeine`, `late_meal` or auto-tracked `workout` (workout vs rest days), `high_activity`, `meditation`; `metric` from `sleep_duration, sleep_score, deep_sleep, rem_sleep, hrv, heart_rate, efficiency, readiness`; `days` (default 90) |
| `best_sleep_conditions` | `days` (default 60) |

These are handy for a quick answer. For a real training review, pull the raw data and compute in code (§5) so every number can be traced.

---

## 3. What the answers look like

Answers are **Markdown text, not JSON**. Each day or session is a block starting with `## <Kind>: YYYY-MM-DD`, and blocks are separated by `\n\n---\n\n`. An empty range returns a sentence starting with `No ` (e.g. "No sleep data found…"). An error returns plain text that doesn't start with `##`.

`get_sleep` (one block):

```
## Sleep: 2026-11-18
**Score:** 74 (Good)
**Bedtime:** 11:43 PM → 7:36 AM
**Total Sleep:** 6h 16m (of 7h 53m in bed)
**Efficiency:** 79.6%

**Sleep Stages:**
- Deep: 1h 6m (17.5%)
- REM: 1h 49m (29.1%)
- Light: 3h 21m (53.4%)
- Awake: 1h 36m
- Restless Periods: 105

**Biometrics:**
- Avg Heart Rate: 71.375 bpm (lowest: 66)
- Avg HRV: 13 ms
- Avg Breathing Rate: 14.75 breaths/min

**Sleep Latency:** 39m to fall asleep
```

Other blocks:

```
## Readiness: 2026-11-18
**Score:** 76 (Good)
**Contributors:**
- HRV Balance: 78
- Resting Heart Rate: 75
- Recovery Index: 76
...
**Temperature Deviation:** -0.05°C

## Stress: 2026-11-17
**Day Summary:** Restored
**Time Breakdown:**
- High Stress: 1h
- High Recovery: 3h

## Resilience: 2026-11-18
**Level:** Adequate
**Contributors:**
- Sleep Recovery: 49
- Daytime Recovery: 45.6
- Stress: 52.3

## SpO2: 2026-11-18
**Average SpO2:** 96.3%
**Breathing Disturbance Index:** 0.0

## Workout: <day>   (type, duration, intensity, **Calories:** N kcal, **Distance:** N.NN km, **Source:** …)
## VO2 Max: <day>   (**VO2 Max:** N.N ml/kg/min)
```

### Parsing patterns (JavaScript regex; tested against real answers)

```js
const blocks = text.split(/\n\n---\n\n/);
const day    = /^## (?:Sleep|Daily Sleep Score): (\d{4}-\d{2}-\d{2})/m;      // also Readiness|Stress|Resilience|SpO2
const mins   = s => { if (!s || /N\/A/.test(s)) return null;
                      const h=/(\d+)h/.exec(s), m=/(\d+)m/.exec(s);
                      return (h?+h[1]*60:0) + (m?+m[1]:0); };               // "6h 16m" → 376, "6h" → 360, "45m" → 45
const total  = /\*\*Total Sleep:\*\* (.+?) \(of (.+?) in bed\)/;
const hr     = /- Avg Heart Rate: ([\d.]+) bpm \(lowest: ([\d.]+)\)/;       // avg HR HAS DECIMALS (71.375)
const hrv    = /- Avg HRV: ([\d.]+) ms/;
const breath = /- Avg Breathing Rate: ([\d.]+)/;
const eff    = /\*\*Efficiency:\*\* ([\d.]+)%/;
const score  = /\*\*Score:\*\* (\d+)/;
const stage  = name => new RegExp(`- ${name}: (.+?) \\(`);                   // Deep | REM | Light
const stressSummary = /\*\*Day Summary:\*\* (.+)/;
const highStress    = /- High Stress: (.+)/;   const highRecovery = /- High Recovery: (.+)/;
const resLevel = /\*\*Level:\*\* (.+)/;         // rank: limited 1 … exceptional 5
const spo2 = /\*\*Average SpO2:\*\* ([\d.]+)%/; const bdi = /\*\*Breathing Disturbance Index:\*\* ([\d.]+)/;
const tempDev = /\*\*Temperature Deviation:\*\* (-?[\d.]+)/;
```

Rules: if the text starts with `No ` → zero rows; if it doesn't start with `##` → treat it as an error and show the text. A short session can lack a breathing rate.

---

## 4. Details that change the numbers

1. **Wake-day dating.** Oura files a night under the day Alex **woke up**. "Last night" is *today's* record; the night of Mon → Tue is dated Tuesday.
2. **Naps.** `get_sleep` can return two sessions for one day (e.g. a 24-minute 5 PM nap). Use the **longest** session as the night; count naps separately if needed.
3. **Today's stress is partial.** It has no "Day Summary" and shows `0m`. Use the latest complete day.
4. **UTC default dates.** Never omit dates. Compute them in America/Los_Angeles.
5. **End date.** Ask for one day past the range you want (`end = tomorrow`) so the latest night isn't cut off.
6. **Wear gaps.** A missing day means the ring wasn't worn or synced, not zero. Run `analyze_adherence` before long-range claims.
7. **Baselines.** Compare against Alex's *own* recent average (e.g. the previous 14 days excluding the latest), not population norms. Leave out rest-mode days.
8. **Do math in code.** Averages, deltas and correlations go in a script, not mental arithmetic.

---

## 5. Combining with Strava and other sources

- **Join key: date.** Match Oura records by wake day to Strava activities by `start_date_local`. An evening workout on day D affects the Oura night dated **D+1**. That pairing is what "how did training affect recovery?" needs.
- **Count workouts once.** `get_workouts` can include sessions that are also in Strava. Match on start time ± a few minutes and duration, and prefer Strava for distance, pace and power.
- **Useful questions:**
  - Training load (Strava suffer score / time in zones) on day D vs HRV, lowest HR and readiness on D+1 and D+2.
  - Hard-session days vs easy days: `compare_conditions` with `tag: "workout"`, or compute it from both sources.
  - Weekly volume vs average HRV / resting HR trend: rising resting HR plus falling HRV over 3+ days is a fatigue flag.
  - Sleep duration and efficiency before key sessions vs that session's pace or power.
  - Temperature deviation beyond ±0.5 °C or a readiness drop of 10+ points before an illness or a bad session.
- **"Looks off" thresholds already used in the daily summary** (keep the projects consistent):
  - **Sleep:** under 6h, or more than 1h below baseline; efficiency under 80%; latency over 30m; sleep score under 70.
  - **HRV:** more than 15% below baseline.
  - **Heart rate:** lowest HR 3+ bpm above baseline, or average overnight HR 4+ bpm above baseline.
  - **Breathing:** rate 1+ breath/min above baseline.
  - **Readiness:** score under 70, or 10+ below baseline; any contributor under 60.
  - **Temperature:** deviation beyond ±0.5 °C.
  - **Resilience:** dropped a level, or is Limited.
  - **Stress:** latest full day was "Stressful".
  - **SpO2:** under 95%, or BDI 5 or higher.
  - **Pattern:** the same metric worse than baseline 3+ days in a row.

---

## 6. Sign-in and the local patch

- Oura **personal access tokens were deprecated in Dec 2025**; this setup uses Oura OAuth (a free developer app at cloud.ouraring.com/oauth/applications, redirect URI `http://localhost:3000/callback`).
- One-time sign-in: `OURA_CLIENT_ID=… OURA_CLIENT_SECRET=… node ~/ClaudeCode/oura-ring-mcp/dist/oura-mcp.mjs auth`
- The upstream server only refreshed the token at startup, so it would stop working about a day into a long run. The local build (`src/client.ts`) refreshes before each request when the token has expired, retries once after a 401, and makes simultaneous requests share **one** refresh (Oura refresh tokens are single-use).
- If you see 401 / "token" / "re-authenticate" errors, re-run the sign-in command and restart Claude.
- Upstream has 3 failing day-of-week tests that fail without this patch too.

---

## 7. Existing pieces in this setup

- **Dashboard artifact:** https://claude.ai/artifact/XE1dHsup1HrZQYLjxBQN1k. Use it on the Mac mini, inside the Claude desktop app. It calls `host:oura` only after a click ("Load my Oura data"), because Claude only lets a page reach a local server right after the person clicks something on it.
- **Scheduled task "Daily Oura summary":** 8:43 AM Pacific, runs on the Mac mini, push notification + email, with a "⚠️ What looks off" section using the thresholds in §5.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| No `oura` tools | Mac asleep, Claude closed, or the config didn't load: fully quit Claude (⌘Q) and reopen; use the full path to `node` |
| `server_not_connected` | Same as above |
| `cancelled — only runs right after you act` (artifact) | Expected: start the call from a click |
| "turned off for this dashboard" in a Claude "Data" dashboard | That dashboard type can't use local servers; use a regular page with `host:oura` declared |
| 401 / token errors | Re-run the `auth` command (§6) |
| Latest night missing | Ring not synced: open the Oura app, then ask again with `end_date` = tomorrow |
| Numbers off by a day | Wake-day dating or UTC default dates (§4) |
