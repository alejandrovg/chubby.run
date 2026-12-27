// Pulls daily Oura Ring data (sleep, HRV, resting HR, readiness, stress,
// resilience, SpO2, temperature, activity) into a slim data/oura.json that
// index2.html joins with the Strava data. Zero dependencies.
//
// Two sign-ins, never mixed (Oura refresh tokens are single-use):
//  - GitHub Actions (OURA_TOKEN_KEY set): GitHub's own Oura app. The token pair
//    lives encrypted in .github/oura-token.enc (scripts/oura-token-store.js);
//    client ID/secret come from the OURA_CLIENT_ID / OURA_CLIENT_SECRET secrets.
//  - On the Mac: SHARED with the local `oura` MCP server (OURA_CONNECTOR.md).
//    Both read ~/.oura-mcp/credentials.json before every use, refresh only when
//    the access token has expired, and write the new pair straight back. Client
//    ID/secret come from the environment or Claude's desktop config.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { loadEncrypted, saveEncrypted, TOKEN_FILE } from './oura-token-store.js';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_PATH = process.env.OURA_OUT || join(ROOT, 'data', 'oura.json'); // sync-oura.sh points this at its own clone
const CREDENTIALS_FILE = join(homedir(), '.oura-mcp', 'credentials.json');
const CLAUDE_CONFIG = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
const API = 'https://api.ouraring.com/v2/usercollection/';
const TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const TZ = 'America/Los_Angeles';
// A few weeks before the Strava training window so baselines are warm on day one.
const START_DAY = process.env.OURA_START || '2025-11-01';

// ---------- dates (always explicit, always Pacific — never Oura's UTC default) ----------
function pacificDay(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// ---------- credentials ----------
const CI_KEY = process.env.OURA_TOKEN_KEY; // set only in GitHub Actions

function loadCredentials() {
  if (CI_KEY) return loadEncrypted(CI_KEY);
  if (!existsSync(CREDENTIALS_FILE)) {
    throw new Error(`No Oura sign-in at ${CREDENTIALS_FILE}. Run the oura-ring-mcp "auth" command first (OURA_CONNECTOR.md §6).`);
  }
  const c = JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8'));
  if (!c.access_token || !c.refresh_token) throw new Error('Oura credentials file is incomplete — re-run the auth command.');
  return c;
}

function saveCredentials(c) {
  if (CI_KEY) return saveEncrypted(c, CI_KEY); // the workflow commits the rotated file
  const tmp = `${CREDENTIALS_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
  renameSync(tmp, CREDENTIALS_FILE); // atomic: the MCP server never reads a half-written file
}

function oauthClient() {
  let id = process.env.OURA_CLIENT_ID;
  let secret = process.env.OURA_CLIENT_SECRET;
  if ((!id || !secret) && !CI_KEY && existsSync(CLAUDE_CONFIG)) {
    try {
      const env = JSON.parse(readFileSync(CLAUDE_CONFIG, 'utf8'))?.mcpServers?.oura?.env ?? {};
      id = id || env.OURA_CLIENT_ID;
      secret = secret || env.OURA_CLIENT_SECRET;
    } catch { /* fall through to the error below */ }
  }
  if (!id || !secret) throw new Error('Oura token expired and no OURA_CLIENT_ID / OURA_CLIENT_SECRET found (env or Claude desktop config).');
  return { id, secret };
}

const isExpired = (c) => Date.now() + 60_000 >= c.expires_at;

async function refresh(stale) {
  const { id, secret } = oauthClient();
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: stale.refresh_token, client_id: id, client_secret: secret }),
  });
  if (!res.ok) {
    // The MCP server may have used the (single-use) refresh token a moment ago:
    // if the file changed under us, its new token is the one to use.
    const now = loadCredentials();
    if (now.refresh_token !== stale.refresh_token && !isExpired(now)) return now.access_token;
    throw new Error(`Oura token refresh failed (${res.status}). ${CI_KEY ? 'Re-run npm run oura-authorize (GitHub sign-in).' : 'Re-run the oura-ring-mcp auth command.'}`);
  }
  const data = await res.json();
  const fresh = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: data.token_type,
    expires_at: Date.now() + data.expires_in * 1000,
  };
  saveCredentials(fresh);
  console.log(`[oura] access token refreshed (${CI_KEY ? `GitHub sign-in, saved to ${TOKEN_FILE.replace(ROOT + '/', '')}` : 'shared with the MCP server'})`);
  return fresh.access_token;
}

async function accessToken(force = false) {
  const c = loadCredentials();
  return force || isExpired(c) ? refresh(c) : c.access_token;
}

// ---------- API ----------
let token = null;
async function getAll(endpoint, start, end) {
  const out = [];
  let next = null;
  for (let page = 0; page < 50; page++) {
    const url = new URL(API + endpoint);
    url.searchParams.set('start_date', start);
    url.searchParams.set('end_date', end);
    if (next) url.searchParams.set('next_token', next);
    let res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      token = await accessToken(true);
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    }
    if (!res.ok) throw new Error(`${endpoint}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    out.push(...(json.data ?? []));
    next = json.next_token;
    if (!next) break;
  }
  return out;
}

// Secondary metrics: a missing scope or a hiccup drops that metric, not the whole sync.
const optional = (endpoint, start, end) => getAll(endpoint, start, end).catch((err) => {
  console.warn(`[oura] skipped ${endpoint}: ${err.message.slice(0, 120)}`);
  return [];
});

// ---------- slimming ----------
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);

function localClock(iso) { // "2026-11-18T23:43:00.000-08:00" -> "23:43"
  return iso ? iso.slice(11, 16) : null;
}
function tzOffsetMin(iso) { // "...-07:00" -> -420
  const m = /([+-])(\d{2}):(\d{2})$/.exec(iso || '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}

function byDay(rows) {
  const m = new Map();
  rows.forEach((r) => m.set(r.day, r));
  return m;
}

async function main() {
  const start = START_DAY;
  const end = pacificDay(1); // one day past today so last night is never cut off
  token = await accessToken();
  console.log(`[oura] fetching ${start} → ${end} (${TZ})…`);

  const [sleep, dailySleep, readiness, activity, stress, resilience, spo2, cvAge, vo2, tags, restMode] = await Promise.all([
    getAll('sleep', start, end),
    getAll('daily_sleep', start, end),
    getAll('daily_readiness', start, end),
    getAll('daily_activity', start, end),
    optional('daily_stress', start, end),
    optional('daily_resilience', start, end),
    optional('daily_spo2', start, end),
    optional('daily_cardiovascular_age', start, end),
    optional('vO2_max', start, end),
    getAll('enhanced_tag', start, end).catch(() => []),
    getAll('rest_mode_period', start, end).catch(() => []),
  ]);

  // Several sleep sessions per day are possible (naps). The night = the
  // "long_sleep" session, else the longest one; the rest count as naps.
  const nights = new Map();
  const naps = new Map();
  for (const s of sleep) {
    if (!s.day || !s.total_sleep_duration) continue;
    const cur = nights.get(s.day);
    const better = !cur
      || (s.type === 'long_sleep' && cur.type !== 'long_sleep')
      || (s.type === cur.type && s.total_sleep_duration > cur.total_sleep_duration);
    if (better) {
      if (cur) naps.set(s.day, (naps.get(s.day) ?? 0) + cur.total_sleep_duration);
      nights.set(s.day, s);
    } else {
      naps.set(s.day, (naps.get(s.day) ?? 0) + s.total_sleep_duration);
    }
  }

  const maps = {
    dailySleep: byDay(dailySleep), readiness: byDay(readiness), activity: byDay(activity), stress: byDay(stress),
    resilience: byDay(resilience), spo2: byDay(spo2), cvAge: byDay(cvAge), vo2: byDay(vo2),
  };
  const allDays = new Set([...nights.keys(), ...Object.values(maps).flatMap((m) => [...m.keys()])]);

  const days = [...allDays].filter((d) => d >= start && d <= end).sort().map((day) => {
    const n = nights.get(day);
    const ds = maps.dailySleep.get(day);
    const rd = maps.readiness.get(day);
    const ac = maps.activity.get(day);
    const st = maps.stress.get(day);
    const rs = maps.resilience.get(day);
    const sp = maps.spo2.get(day);
    const row = { day };
    if (n) {
      Object.assign(row, {
        sleep_s: n.total_sleep_duration, bed_s: n.time_in_bed, eff: n.efficiency,
        deep_s: n.deep_sleep_duration, rem_s: n.rem_sleep_duration, light_s: n.light_sleep_duration,
        awake_s: n.awake_time, latency_s: n.latency, restless: n.restless_periods,
        hr_avg: r1(n.average_heart_rate || null), hr_low: n.lowest_heart_rate ?? null,
        hrv: n.average_hrv ?? null, breath: r1(n.average_breath),
        bed_start: localClock(n.bedtime_start), bed_end: localClock(n.bedtime_end), tz: tzOffsetMin(n.bedtime_end),
      });
    }
    if (naps.get(day)) row.nap_s = naps.get(day);
    if (ds) row.sleep_score = ds.score ?? null;
    if (rd) {
      row.readiness = rd.score ?? null;
      row.temp_dev = r3(rd.temperature_deviation);
      row.temp_trend = r3(rd.temperature_trend_deviation);
      row.rc = rd.contributors ?? null;
    }
    if (ac) {
      Object.assign(row, {
        activity_score: ac.score ?? null, steps: ac.steps, active_cal: ac.active_calories,
        high_s: ac.high_activity_time, med_s: ac.medium_activity_time, low_s: ac.low_activity_time, sedentary_s: ac.sedentary_time,
      });
    }
    if (st) Object.assign(row, { stress: st.day_summary ?? null, stress_s: st.stress_high ?? null, recovery_s: st.recovery_high ?? null });
    if (rs) row.resilience = rs.level ?? null;
    if (sp) Object.assign(row, { spo2: r1(sp.spo2_percentage?.average), bdi: sp.breathing_disturbance_index ?? null });
    if (maps.cvAge.get(day)) row.vascular_age = maps.cvAge.get(day).vascular_age ?? null;
    if (maps.vo2.get(day)) row.vo2max = r1(maps.vo2.get(day).vo2_max);
    return row;
  });

  const payload = {
    fetched_at: new Date().toISOString(),
    source: 'Oura API v2',
    synced_by: CI_KEY ? 'github' : 'mac', // the dashboard words its sync note from this
    timezone: TZ,
    start,
    end,
    // Tag codes only (e.g. "tag_generic_alcohol") — custom tag names and comments stay private.
    tags: tags.map((t) => ({ day: t.start_day, code: t.tag_type_code ?? 'custom' })),
    rest_mode: restMode.map((p) => ({ start: p.start_day, end: p.end_day ?? null })),
    days,
  };

  // One day per line: small diffs in git, still valid JSON.
  const body = JSON.stringify({ ...payload, days: [] }, null, 2)
    .replace('"days": []', `"days": [\n${days.map((d) => '    ' + JSON.stringify(d)).join(',\n')}\n  ]`);
  writeFileSync(OUT_PATH, body + '\n');
  const nightsCount = days.filter((d) => d.sleep_s).length;
  console.log(`[oura] wrote ${days.length} days (${nightsCount} nights) to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error('[oura] FAILED:', err.message);
  process.exit(1);
});
