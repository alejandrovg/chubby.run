// Performance-lab analytics: joins Strava activities (data/activities.json)
// with Oura daily vitals (data/oura.json). Pure functions, no DOM — runs in
// the browser as window.ChubbyPerfModel and in Node for checks.
//
// Formulas follow PROJECT_Performance.md (§6) and the "looks off" thresholds
// in OURA_CONNECTOR.md (§5). Every number is computed here, in code, from the
// two data files — nothing is hand-entered.
(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.ChubbyPerfModel = model;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const HOME = { name: 'Maple Valley, WA', lat: 47.3923, lon: -122.0465, zone: 'America/Los_Angeles' };
  const RACE_DAY = '2027-04-25';
  const AWAY_KM = 80;          // an activity starting further than this from home = travelling
  const BASELINE_DAYS = 28;    // rolling personal baseline (previous days only)
  const BASELINE_MIN_N = 10;
  const TRIMP_K = 0.64, TRIMP_B = 1.92; // Banister (men)
  const WALK_PACE_S_PER_KM = 9 * 60;    // same walk rule as js/predictor.js
  // Typical heart-rate-reserve fraction by sport, used only when an activity
  // has no heart rate. Those loads are flagged as estimated.
  const EST_HRR = { Run: 0.65, TrailRun: 0.65, VirtualRun: 0.65, Ride: 0.55, VirtualRide: 0.55, MountainBikeRide: 0.6, GravelRide: 0.55, Swim: 0.55, Workout: 0.5, WeightTraining: 0.45, Hike: 0.4, Walk: 0.32, EBikeRide: 0.25 };

  // ---------- small math ----------
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  function sd(a) {
    if (a.length < 2) return null;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
  }
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  const quantile = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

  function pearson(xs, ys) {
    const pairs = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => num(x) != null && num(y) != null);
    if (pairs.length < 3) return { r: null, n: pairs.length };
    const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
    let sxy = 0, sxx = 0, syy = 0;
    pairs.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
    return { r: sxx && syy ? sxy / Math.sqrt(sxx * syy) : null, n: pairs.length };
  }

  // Welch's t for two independent groups — used to grade how much an effect
  // stands out from day-to-day noise. Reported with n; never as proof.
  function compare(a, b) {
    a = a.filter((v) => num(v) != null); b = b.filter((v) => num(v) != null);
    if (a.length < 3 || b.length < 3) return { n1: a.length, n2: b.length, diff: null, t: null };
    const ma = mean(a), mb = mean(b), va = sd(a) ** 2, vb = sd(b) ** 2;
    const se = Math.sqrt(va / a.length + vb / b.length);
    return { n1: a.length, n2: b.length, m1: ma, m2: mb, diff: ma - mb, t: se ? (ma - mb) / se : null };
  }
  function confidence(c) {
    if (c.t == null) return 'insufficient';
    const t = Math.abs(c.t), minN = Math.min(c.n1, c.n2);
    if (t >= 2 && minN >= 8) return 'clear';
    if (t >= 1.3 && minN >= 5) return 'suggestive';
    return 'noise';
  }

  // ---------- dates (YYYY-MM-DD strings, UTC arithmetic) ----------
  const toUTC = (day) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  const fromUTC = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (day, n) => fromUTC(toUTC(day) + n * 86400000);
  const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
  function pacificToday(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: HOME.zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
  const offsetCache = new Map();
  function zoneOffsetMin(zone, day) { // UTC offset of `zone` at local noon on `day`, minutes
    const key = zone + day;
    if (offsetCache.has(key)) return offsetCache.get(key);
    let off = null;
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date(`${day}T20:00:00Z`));
      const m = /GMT([+-])?(\d+)?(?::(\d+))?/.exec(parts.find((p) => p.type === 'timeZoneName')?.value || '');
      if (m) off = m[2] ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0;
    } catch (e) { off = null; }
    offsetCache.set(key, off);
    return off;
  }

  // ---------- geography ----------
  function haversineKm(a, b) {
    const R = 6371, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b[0] - a[0]), dLon = toRad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function stravaZone(a) { // "(GMT-04:00) America/Santiago" -> "America/Santiago"
    const m = /\)\s*(.+)$/.exec(a.timezone || '');
    return m ? m[1].trim() : null;
  }
  const ZONE_REGION = [
    [/^America\/Santiago|^Chile\//, 'Chile'],
    [/^America\/Argentina\//, 'Argentina'],
    [/^America\/(Mexico_City|Bahia_Banderas|Mazatlan|Cancun|Merida|Monterrey|Chihuahua|Hermosillo|Tijuana|Matamoros|Ojinaga)/, 'Mexico'],
    [/^Europe\/London/, 'United Kingdom'],
    [/^Europe\//, 'Europe'],
    [/^America\/(Vancouver|Creston|Edmonton|Calgary|Winnipeg|Toronto|Montreal|Halifax|Dawson_Creek|Fort_Nelson|Whitehorse)/, 'Canada'],
    [/^America\/(Chicago|Indiana\/Knox|Menominee)/, 'US · Central'],
    [/^America\/(New_York|Detroit|Indiana\/)/, 'US · Eastern'],
    [/^America\/(Denver|Phoenix|Boise)/, 'US · Mountain'],
    [/^(America\/Los_Angeles|US\/Pacific)/, 'US · Pacific'],
    [/^Pacific\/Honolulu/, 'Hawaii'],
    [/^Asia\//, 'Asia'],
  ];
  function zoneRegion(zone) {
    if (!zone) return null;
    const hit = ZONE_REGION.find(([re]) => re.test(zone));
    return hit ? hit[1] : zone.split('/').pop().replace(/_/g, ' ');
  }
  const zoneCity = (zone) => (zone ? zone.split('/').pop().replace(/_/g, ' ') : null);
  function utcLabel(min) {
    const h = min / 60;
    return `UTC${h >= 0 ? '+' : '−'}${Math.abs(h) % 1 ? Math.abs(h).toFixed(1) : Math.abs(h)}`;
  }

  // ---------- activities ----------
  const localDay = (a) => (a.start_date_local || a.start_date).slice(0, 10);
  const isRunType = (a) => ['Run', 'TrailRun', 'VirtualRun'].includes(a.sport_type || a.type);
  function isWalkLike(a) {
    if (!isRunType(a)) return ['Walk', 'Hike'].includes(a.sport_type || a.type);
    const pace = a.moving_time / Math.max(1, a.distance / 1000);
    return /walk/i.test(a.name || '') || pace > WALK_PACE_S_PER_KM;
  }
  const isTrueRun = (a) => isRunType(a) && !isWalkLike(a) && a.distance >= 1000;

  function trimp(minutes, hrr) {
    const x = Math.max(0, Math.min(1.05, hrr));
    return minutes * x * TRIMP_K * Math.exp(TRIMP_B * x);
  }

  // ---------- the model ----------
  function build(strava, oura, opts = {}) {
    const today = opts.today || pacificToday();
    const activities = (strava?.activities || []).slice().sort((a, b) => new Date(a.start_date) - new Date(b.start_date));
    const ouraDays = oura?.days || [];
    const ouraByDay = new Map(ouraDays.map((d) => [d.day, d]));
    const restModeDays = new Set();
    (oura?.rest_mode || []).forEach((p) => {
      for (let d = p.start; d && d <= (p.end || today); d = addDays(d, 1)) restModeDays.add(d);
    });

    const loadStart = (strava?.training_window_start || '2026-01-01').slice(0, 10);
    const first = [ouraDays[0]?.day, loadStart].filter(Boolean).sort()[0] || loadStart;
    const dayList = [];
    for (let d = first; d <= today; d = addDays(d, 1)) dayList.push(d);

    // Resting HR = Oura's lowest overnight HR, 7-night mean (PROJECT_Performance §6.1).
    const hrLowSeries = dayList.map((d) => num(ouraByDay.get(d)?.hr_low));
    const hrRestOn = (idx) => {
      const vals = hrLowSeries.slice(Math.max(0, idx - 7), idx + 1).filter((v) => v != null);
      return vals.length ? mean(vals) : median(hrLowSeries.filter((v) => v != null)) ?? 60;
    };
    const hrMaxObserved = Math.max(0, ...activities.map((a) => num(a.max_heartrate) ?? 0));
    const HR_MAX = hrMaxObserved >= 150 ? hrMaxObserved : 190;

    // ---- per-activity load ----
    const idxOf = new Map(dayList.map((d, i) => [d, i]));
    const acts = activities.map((a) => {
      const day = localDay(a);
      const i = idxOf.get(day) ?? dayList.length - 1;
      const restHr = hrRestOn(i);
      const minutes = (a.moving_time || 0) / 60;
      const type = a.sport_type || a.type;
      let hrr, estimated = false;
      if (num(a.average_heartrate)) hrr = (a.average_heartrate - restHr) / (HR_MAX - restHr);
      else { hrr = EST_HRR[type] ?? 0.4; estimated = true; }
      const zone = stravaZone(a);
      const km = a.start_latlng && a.start_latlng.length === 2 ? haversineKm([HOME.lat, HOME.lon], a.start_latlng) : null;
      return {
        id: a.id, name: a.name, type, day, minutes, distanceKm: (a.distance || 0) / 1000, elevation: a.total_elevation_gain || 0,
        avgHr: num(a.average_heartrate), maxHr: num(a.max_heartrate), hrr, estimated, trimp: trimp(minutes, hrr),
        run: isTrueRun(a), walkLike: isWalkLike(a), zone, kmFromHome: km,
        paceSPerKm: a.distance > 0 ? a.moving_time / (a.distance / 1000) : null,
        ef: num(a.average_heartrate) && a.moving_time ? (a.distance / (a.moving_time / 60)) / a.average_heartrate : null,
        startHour: Number((a.start_date_local || '').slice(11, 13)),
      };
    });

    // ---- per-day table ----
    const actsByDay = new Map();
    acts.forEach((a) => { if (!actsByDay.has(a.day)) actsByDay.set(a.day, []); actsByDay.get(a.day).push(a); });

    const days = dayList.map((day) => {
      const o = ouraByDay.get(day) || {};
      const list = actsByDay.get(day) || [];
      return {
        day, o, acts: list, rest: restModeDays.has(day),
        load: day >= loadStart ? list.reduce((s, a) => s + a.trimp, 0) : null,
        loadEstimated: list.some((a) => a.estimated),
        runKm: list.filter((a) => a.run).reduce((s, a) => s + a.distanceKm, 0),
        moveKm: list.reduce((s, a) => s + a.distanceKm, 0),
        sleepH: num(o.sleep_s) != null ? o.sleep_s / 3600 : null,
        hrv: num(o.hrv), rhr: num(o.hr_low), hrAvg: num(o.hr_avg), readiness: num(o.readiness), sleepScore: num(o.sleep_score),
        eff: num(o.eff), breath: num(o.breath), tempDev: num(o.temp_dev), steps: num(o.steps),
        deepH: num(o.deep_s) != null ? o.deep_s / 3600 : null, remH: num(o.rem_s) != null ? o.rem_s / 3600 : null,
        bedMin: bedtimeMinutes(o.bed_start),
      };
    });

    // ---- fitness / fatigue / form (§6.3) ----
    let atl = 0, ctl = 0;
    days.forEach((d) => {
      if (d.load == null) { d.atl = d.ctl = d.tsb = null; return; }
      d.tsb = ctl - atl; // yesterday's fitness minus yesterday's fatigue
      atl += (d.load - atl) / 7;
      ctl += (d.load - ctl) / 42;
      d.atl = atl; d.ctl = ctl;
      d.loadRatio = ctl > 5 ? atl / ctl : null;
    });

    // ---- rolling personal baselines (previous 28 days, rest-mode days excluded) ----
    const BASE_KEYS = ['hrv', 'rhr', 'sleepH', 'readiness', 'sleepScore', 'hrAvg', 'breath', 'eff', 'loadRatio'];
    days.forEach((d, i) => {
      d.base = {};
      const win = days.slice(Math.max(0, i - BASELINE_DAYS), i).filter((x) => !x.rest);
      BASE_KEYS.forEach((k) => {
        const vals = win.map((x) => x[k]).filter((v) => num(v) != null);
        d.base[k] = vals.length >= BASELINE_MIN_N ? { mean: mean(vals), sd: sd(vals), n: vals.length } : null;
      });
    });
    const z = (d, k) => (d.base[k] && d.base[k].sd && num(d[k]) != null ? (d[k] - d.base[k].mean) / d.base[k].sd : null);

    // ---- recovery index (§6.4): 0.35 z(HRV) − 0.30 z(RHR) + 0.25 z(Sleep) − 0.10 z(LoadRatio) ----
    days.forEach((d) => {
      const zh = z(d, 'hrv'), zr = z(d, 'rhr'), zs = z(d, 'sleepH'), zl = z(d, 'loadRatio');
      d.z = { hrv: zh, rhr: zr, sleep: zs, load: zl };
      d.recovery = zh != null && zr != null && zs != null ? 0.35 * zh - 0.30 * zr + 0.25 * zs - 0.10 * (zl ?? 0) : null;
    });

    const travel = buildTravel(days, today);
    const alerts = buildAlerts(days, today);
    const insights = buildInsights(days, acts, travel);
    const weeks = buildWeeks(days);
    const efficiency = buildEfficiency(acts);
    const race = buildRace(days, weeks, today);

    // A night counts once Oura has scored it: before the ring syncs, a fragment (e.g. 12 min, no HRV) can sit at the end.
    const latestNight = [...days].reverse().find((d) => d.hrv != null || d.readiness != null) || null;
    const latestLoad = [...days].reverse().find((d) => d.ctl != null) || null;

    return {
      today, home: HOME, raceDay: RACE_DAY, hrMax: HR_MAX, hrMaxObserved,
      days, acts, weeks, travel, alerts, insights, efficiency, race,
      latestNight, latestLoad, verdict: verdictFor(latestNight, alerts),
      ouraFetchedAt: oura?.fetched_at || null, stravaFetchedAt: strava?.fetched_at || null,
      loadStart,
    };
  }

  function bedtimeMinutes(hhmm) { // minutes after 18:00, so 23:30 -> 330 and 00:30 -> 390
    if (!hhmm) return null;
    const [h, m] = hhmm.split(':').map(Number);
    return ((h - 18 + 24) % 24) * 60 + m;
  }

  // ---------- travel ----------
  function buildTravel(days, today) {
    days.forEach((d) => {
      const laOff = zoneOffsetMin(HOME.zone, d.day);
      d.loc = { status: 'unknown', source: null, region: null, city: null, tzShiftH: 0, km: null };
      // 1) Oura: the timezone the ring woke up in that day.
      if (num(d.o.tz) != null && laOff != null) {
        const shift = (d.o.tz - laOff) / 60;
        d.loc = shift !== 0
          ? { status: 'away', source: 'oura', region: utcLabel(d.o.tz), city: null, tzShiftH: shift, km: null }
          : { status: 'home', source: 'oura', region: null, city: null, tzShiftH: 0, km: null };
      }
      // 2) Strava: GPS start points and the activity's own timezone win over the ring.
      const located = d.acts.filter((a) => a.kmFromHome != null || a.zone);
      if (located.length) {
        const far = located.reduce((best, a) => ((a.kmFromHome ?? -1) > (best?.kmFromHome ?? -1) ? a : best), null);
        const foreignZone = located.find((a) => a.zone && zoneOffsetMin(a.zone, d.day) !== laOff);
        const awayByGps = far && far.kmFromHome != null && far.kmFromHome > AWAY_KM;
        if (awayByGps || foreignZone) {
          const ref = foreignZone || far;
          const off = ref.zone ? zoneOffsetMin(ref.zone, d.day) : laOff;
          d.loc = {
            status: 'away', source: 'strava',
            region: ref.zone && zoneOffsetMin(ref.zone, d.day) !== laOff ? zoneRegion(ref.zone) : 'US · Pacific',
            city: zoneCity(ref.zone), tzShiftH: off != null && laOff != null ? (off - laOff) / 60 : d.loc.tzShiftH,
            km: far?.kmFromHome ?? null,
          };
        } else if (far && far.kmFromHome != null) {
          d.loc = { status: 'home', source: 'strava', region: null, city: null, tzShiftH: 0, km: far.kmFromHome };
        }
      }
    });

    // Fill short gaps (≤2 days) inside a trip, and treat unknown days as home.
    for (let i = 0; i < days.length; i++) {
      if (days[i].loc.status !== 'unknown') continue;
      let j = i; while (j < days.length && days[j].loc.status === 'unknown') j++;
      const prev = days[i - 1]?.loc, next = days[j]?.loc;
      const inTrip = prev?.status === 'away' && next?.status === 'away' && j - i <= 2;
      for (let k = i; k < j; k++) {
        days[k].loc = inTrip
          ? { ...prev, source: 'inferred' }
          : { status: 'home', source: 'assumed', region: null, city: null, tzShiftH: 0, km: null };
      }
      i = j - 1;
    }
    // Bridge up to 3 "home" days that only the ring vouches for, sandwiched
    // between away days in the same region — a same-timezone trip (e.g. a
    // California weekend) looks like home to the ring.
    for (let i = 1; i < days.length; i++) {
      if (!(days[i].loc.status === 'home' && days[i].loc.source !== 'strava' && days[i - 1].loc.status === 'away')) continue;
      let j = i;
      while (j < days.length && j - i < 3 && days[j].loc.status === 'home' && days[j].loc.source !== 'strava') j++;
      const p = days[i - 1].loc, n = days[j]?.loc;
      if (n && n.status === 'away' && n.region === p.region) {
        for (let k = i; k < j; k++) days[k].loc = { ...p, source: 'inferred' };
      }
      i = j - 1 >= i ? j - 1 : i;
    }

    // Group consecutive away days into trips.
    const trips = [];
    let cur = null;
    days.forEach((d) => {
      if (d.loc.status === 'away') {
        if (!cur) { cur = { start: d.day, end: d.day, days: [] }; trips.push(cur); }
        cur.end = d.day; cur.days.push(d);
      } else cur = null;
    });

    trips.forEach((t) => {
      const named = t.days.filter((d) => d.loc.source === 'strava');
      const regions = (named.length ? named : t.days).map((d) => d.loc.region).filter(Boolean);
      const counts = regions.reduce((m, r) => m.set(r, (m.get(r) || 0) + 1), new Map());
      t.region = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Away';
      const cities = [...new Set(named.map((d) => d.loc.city).filter((c) => c && zoneRegion(HOME.zone) !== c))];
      t.cities = cities;
      t.nights = t.days.length;
      t.tzShiftH = t.days.reduce((m, d) => (Math.abs(d.loc.tzShiftH) > Math.abs(m) ? d.loc.tzShiftH : m), 0);
      t.maxKm = Math.max(0, ...t.days.map((d) => d.loc.km ?? 0)) || null;
      t.runs = t.days.flatMap((d) => d.acts.filter((a) => a.run));
      t.runKm = t.runs.reduce((s, a) => s + a.distanceKm, 0);
      t.moveKm = t.days.reduce((s, d) => s + d.moveKm, 0);
      t.activities = t.days.reduce((s, d) => s + d.acts.length, 0);
      const pick = (k) => t.days.map((d) => d[k]).filter((v) => num(v) != null);
      // Compare with the 28-day baseline taken the day the trip started.
      const base = t.days[0].base;
      t.vitals = ['hrv', 'rhr', 'sleepH', 'readiness'].reduce((o, k) => {
        const vals = pick(k);
        o[k] = { mean: mean(vals), n: vals.length, base: base[k]?.mean ?? null };
        o[k].delta = o[k].mean != null && o[k].base != null ? o[k].mean - o[k].base : null;
        return o;
      }, {});
      t.ongoing = t.end === today || t.end === addDays(today, -1);
    });

    // Home vs away, and the first 3 nights after a ≥2h timezone jump (either direction).
    const nightly = days.filter((d) => d.hrv != null && !d.rest);
    const jetlag = new Set();
    for (let i = 1; i < days.length; i++) {
      const jump = Math.abs(days[i].loc.tzShiftH - days[i - 1].loc.tzShiftH);
      if (jump >= 2) for (let k = i; k < Math.min(days.length, i + 3); k++) jetlag.add(days[k].day);
    }
    const group = (pred) => nightly.filter(pred);
    const homeN = group((d) => d.loc.status === 'home' && !jetlag.has(d.day));
    const awayN = group((d) => d.loc.status === 'away' && !jetlag.has(d.day));
    const lagN = group((d) => jetlag.has(d.day));
    const summary = ['hrv', 'rhr', 'sleepH', 'readiness', 'sleepScore'].reduce((o, k) => {
      o[k] = {
        home: mean(homeN.map((d) => d[k]).filter((v) => num(v) != null)),
        away: mean(awayN.map((d) => d[k]).filter((v) => num(v) != null)),
        jetlag: mean(lagN.map((d) => d[k]).filter((v) => num(v) != null)),
        cmpAway: compare(awayN.map((d) => d[k]), homeN.map((d) => d[k])),
        cmpLag: compare(lagN.map((d) => d[k]), homeN.map((d) => d[k])),
      };
      return o;
    }, {});
    const awayDays = days.filter((d) => d.day >= '2026-01-01' && d.loc.status === 'away').length;
    const yearDays = days.filter((d) => d.day >= '2026-01-01').length;
    return { trips: trips.reverse(), summary, counts: { home: homeN.length, away: awayN.length, jetlag: lagN.length }, awayDays, yearDays, jetlagDays: jetlag };
  }

  // ---------- alerts (OURA_CONNECTOR.md §5 thresholds) ----------
  function buildAlerts(days, today) {
    const latest = [...days].reverse().find((d) => d.sleepH != null || d.hrv != null);
    if (!latest) return [];
    const out = [];
    const add = (level, metric, text) => out.push({ level, metric, text, day: latest.day });
    const b = latest.base;
    if (latest.sleepH != null) {
      if (latest.sleepH < 6) add('serious', 'Sleep', `Only ${fmtH(latest.sleepH)} of sleep (under 6h).`);
      else if (b.sleepH && latest.sleepH < b.sleepH.mean - 1) add('warning', 'Sleep', `${fmtH(latest.sleepH)} of sleep, over an hour below your ${fmtH(b.sleepH.mean)} baseline.`);
    }
    if (latest.eff != null && latest.eff < 80) add('warning', 'Sleep efficiency', `${latest.eff}% efficiency (under 80%).`);
    if (num(latest.o.latency_s) != null && latest.o.latency_s > 1800) add('warning', 'Sleep latency', `${Math.round(latest.o.latency_s / 60)} min to fall asleep (over 30).`);
    if (latest.sleepScore != null && latest.sleepScore < 70) add('warning', 'Sleep score', `Sleep score ${latest.sleepScore} (under 70).`);
    if (latest.hrv != null && b.hrv && latest.hrv < b.hrv.mean * 0.85) add('serious', 'HRV', `HRV ${latest.hrv} ms is ${Math.round((1 - latest.hrv / b.hrv.mean) * 100)}% below your ${b.hrv.mean.toFixed(1)} ms baseline.`);
    if (latest.rhr != null && b.rhr && latest.rhr >= b.rhr.mean + 3) add('warning', 'Resting HR', `Lowest HR ${latest.rhr} bpm, ${(latest.rhr - b.rhr.mean).toFixed(1)} above baseline.`);
    if (latest.hrAvg != null && b.hrAvg && latest.hrAvg >= b.hrAvg.mean + 4) add('warning', 'Overnight HR', `Average overnight HR ${latest.hrAvg.toFixed(0)} bpm, ${(latest.hrAvg - b.hrAvg.mean).toFixed(1)} above baseline.`);
    if (latest.breath != null && b.breath && latest.breath >= b.breath.mean + 1) add('warning', 'Breathing', `Breathing rate ${latest.breath} /min, ${(latest.breath - b.breath.mean).toFixed(1)} above baseline.`);
    if (latest.readiness != null) {
      if (latest.readiness < 70) add('warning', 'Readiness', `Readiness ${latest.readiness} (under 70).`);
      else if (b.readiness && latest.readiness <= b.readiness.mean - 10) add('warning', 'Readiness', `Readiness ${latest.readiness}, 10+ below baseline.`);
      const low = Object.entries(latest.o.rc || {}).filter(([, v]) => num(v) != null && v < 60);
      if (low.length) add('warning', 'Readiness contributors', `Low: ${low.map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ')}.`);
    }
    if (latest.tempDev != null && Math.abs(latest.tempDev) > 0.5) add('serious', 'Temperature', `Body temperature ${latest.tempDev > 0 ? '+' : ''}${latest.tempDev.toFixed(2)} °C from normal.`);
    const lastStress = [...days].reverse().find((d) => d.o.stress);
    if (lastStress && lastStress.o.stress === 'stressful') add('warning', 'Stress', `${fmtDay(lastStress.day)} was a stressful day.`);
    const res = days.filter((d) => d.o.resilience);
    if (res.length) {
      const rank = { limited: 1, adequate: 2, solid: 3, strong: 4, exceptional: 5 };
      const lr = res[res.length - 1], pr = res[res.length - 2];
      if (lr.o.resilience === 'limited') add('warning', 'Resilience', 'Resilience is Limited.');
      else if (pr && rank[lr.o.resilience] < rank[pr.o.resilience]) add('warning', 'Resilience', `Resilience dropped to ${lr.o.resilience}.`);
    }
    if (num(latest.o.spo2) != null && latest.o.spo2 < 95) add('warning', 'SpO₂', `SpO₂ ${latest.o.spo2}% (under 95%).`);
    if (num(latest.o.bdi) != null && latest.o.bdi >= 5) add('warning', 'Breathing disturbance', `Breathing disturbance index ${latest.o.bdi}.`);
    if (latest.loadRatio != null && latest.loadRatio > 1.5) add('serious', 'Load', `Fatigue is ${latest.loadRatio.toFixed(2)}× fitness — a spike (over 1.5).`);
    else if (latest.loadRatio != null && latest.loadRatio > 1.3) add('warning', 'Load', `Fatigue is ${latest.loadRatio.toFixed(2)}× fitness (over 1.3).`);
    // Pattern: worse than baseline 3+ nights in a row.
    const tail = days.filter((d) => d.day <= latest.day).slice(-3);
    const streak = (k, worse) => tail.length === 3 && tail.every((d) => num(d[k]) != null && d.base[k] && worse(d[k], d.base[k].mean));
    if (streak('hrv', (v, m) => v < m)) add('warning', 'Pattern', 'HRV below baseline 3 nights running.');
    if (streak('rhr', (v, m) => v > m)) add('warning', 'Pattern', 'Resting HR above baseline 3 nights running.');
    if (streak('hrv', (v, m) => v < m) && streak('rhr', (v, m) => v > m)) add('serious', 'Fatigue flag', 'Rising resting HR plus falling HRV for 3+ days.');
    const order = { serious: 0, warning: 1 };
    return out.sort((a, b2) => order[a.level] - order[b2.level]);
  }

  function verdictFor(latest, alerts) {
    if (!latest) return { key: 'unknown', label: 'No data', advice: 'Waiting for the ring to sync.' };
    const serious = alerts.filter((a) => a.level === 'serious').length;
    const warn = alerts.filter((a) => a.level === 'warning').length;
    const r = latest.recovery;
    if (serious >= 2 || (r != null && r <= -1)) return { key: 'rest', label: 'Back off', advice: 'Recovery is compromised. Rest or keep it very easy today.' };
    if (serious === 1 || (r != null && r <= -0.5) || warn >= 3) return { key: 'easy', label: 'Easy day', advice: 'Some signals are off. Keep intensity low and prioritise sleep.' };
    if (r != null && r >= 0.5 && warn === 0) return { key: 'go', label: 'Green light', advice: 'Vitals are above baseline — a good day for quality work.' };
    return { key: 'steady', label: 'Train as planned', advice: 'Vitals are close to baseline. Normal training is fine.' };
  }

  // ---------- weekly roll-up (Monday weeks) ----------
  function weekStart(day) {
    const dow = (new Date(toUTC(day)).getUTCDay() + 6) % 7;
    return addDays(day, -dow);
  }
  function buildWeeks(days) {
    const map = new Map();
    days.forEach((d) => {
      const w = weekStart(d.day);
      if (!map.has(w)) map.set(w, { week: w, days: [] });
      map.get(w).days.push(d);
    });
    return [...map.values()].map((w) => {
      const loads = w.days.map((d) => d.load ?? 0);
      const m = mean(loads), s = sd(loads);
      const runs = w.days.flatMap((d) => d.acts.filter((a) => a.run));
      const pick = (k) => w.days.map((d) => d[k]).filter((v) => num(v) != null);
      return {
        week: w.week, load: loads.reduce((a, b) => a + b, 0),
        monotony: s ? m / s : null, strain: s ? loads.reduce((a, b) => a + b, 0) * (m / s) : null,
        runKm: runs.reduce((a, r) => a + r.distanceKm, 0), runs: runs.length,
        longRunKm: runs.reduce((mx, r) => Math.max(mx, r.distanceKm), 0),
        hrv: mean(pick('hrv')), rhr: mean(pick('rhr')), sleepH: mean(pick('sleepH')), readiness: mean(pick('readiness')),
        steps: mean(pick('steps')), away: w.days.filter((d) => d.loc?.status === 'away').length,
      };
    });
  }

  // ---------- aerobic efficiency (§6.5) ----------
  function buildEfficiency(acts) {
    const runs = acts.filter((a) => a.run && a.ef != null);
    if (runs.length < 2) return { runs, slopePer30d: null, n: runs.length };
    const t0 = toUTC(runs[0].day);
    const xs = runs.map((r) => (toUTC(r.day) - t0) / 86400000), ys = runs.map((r) => r.ef);
    const mx = mean(xs), my = mean(ys);
    const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    const slope = sxx ? xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / sxx : null;
    const recent = runs.slice(-5), early = runs.slice(0, Math.min(5, runs.length - 1));
    return { runs, n: runs.length, slopePer30d: slope != null ? slope * 30 : null, recentMean: mean(recent.map((r) => r.ef)), earlyMean: mean(early.map((r) => r.ef)) };
  }

  // ---------- race readiness: long-run ladder to London ----------
  function buildRace(days, weeks, today) {
    const daysLeft = daysBetween(today, RACE_DAY);
    const peakWeek = weekStart(addDays(RACE_DAY, -21)); // longest run ~3 weeks out
    const recentWeeks = weeks.filter((w) => w.week <= today).slice(-4);
    const currentLong = Math.max(0, ...recentWeeks.map((w) => w.longRunKm));
    const currentWeekly = mean(recentWeeks.map((w) => w.runKm)) || 0;
    const TARGET_LONG = 32, TARGET_WEEKLY = 50;
    const thisWeek = weekStart(today);
    const weeksToPeak = Math.max(1, Math.round(daysBetween(thisWeek, peakWeek) / 7));
    // Reference ramp: straight line from today's level to the peak, then a 3-week taper.
    const plan = [];
    for (let w = thisWeek; w <= weekStart(RACE_DAY); w = addDays(w, 7)) {
      const k = Math.round(daysBetween(thisWeek, w) / 7);
      let long, weekly;
      if (w <= peakWeek) {
        long = currentLong + ((TARGET_LONG - currentLong) * k) / weeksToPeak;
        weekly = currentWeekly + ((TARGET_WEEKLY - currentWeekly) * k) / weeksToPeak;
      } else {
        const after = Math.round(daysBetween(peakWeek, w) / 7);
        long = w === weekStart(RACE_DAY) ? 42.2 : TARGET_LONG * [1, 0.65, 0.45][Math.min(2, after)];
        weekly = TARGET_WEEKLY * [1, 0.75, 0.55, 0.4][Math.min(3, after)];
      }
      plan.push({ week: w, long, weekly });
    }
    const weeklyGrowthNeeded = currentWeekly > 0 ? Math.pow(TARGET_WEEKLY / currentWeekly, 1 / weeksToPeak) - 1 : null;
    const longestEver = Math.max(0, ...weeks.map((w) => w.longRunKm));
    return { daysLeft, weeksLeft: Math.floor(daysLeft / 7), peakWeek, currentLong, currentWeekly, longestEver, TARGET_LONG, TARGET_WEEKLY, weeksToPeak, weeklyGrowthNeeded, plan };
  }

  // ---------- what's working / what's hurting ----------
  // Effects are measured on the NEXT night (Oura files a night under the wake day),
  // as % or units vs the comparison group, with n and a noise grade.
  function buildInsights(days, acts, travel) {
    const next = (i) => days[i + 1];
    const out = [];
    const push = (o) => { o.confidence = confidence(o.cmp); out.push(o); };
    const pct = (c) => (c.m2 ? (c.diff / c.m2) * 100 : null);

    // 1. Hard training day → next-night HRV
    const loads = days.filter((d) => d.load > 0).map((d) => d.load);
    const hardCut = quantile(loads, 0.66) ?? Infinity;
    const after = (pred, key) => days.map((d, i) => (pred(d) && next(i) ? next(i)[key] : null)).filter((v) => num(v) != null);
    const trainedDays = (d) => d.load != null && d.day >= '2026-01-01';
    let c = compare(after((d) => trainedDays(d) && d.load >= hardCut, 'hrv'), after((d) => trainedDays(d) && d.load === 0, 'hrv'));
    push({ id: 'hard-hrv', kind: 'load', title: 'Hard sessions vs next-night HRV', cmp: c, pct: pct(c), unit: '%',
      good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough hard days yet.' : `The night after a hard session (top third of training load) your HRV averages ${c.m1.toFixed(1)} ms vs ${c.m2.toFixed(1)} ms after rest days (${fmtSigned(pct(c), 0)}%).` });

    c = compare(after((d) => trainedDays(d) && d.load >= hardCut, 'rhr'), after((d) => trainedDays(d) && d.load === 0, 'rhr'));
    push({ id: 'hard-rhr', kind: 'load', title: 'Hard sessions vs next-night resting HR', cmp: c, unit: 'bpm', good: c.diff != null && c.diff <= 0,
      text: c.diff == null ? 'Not enough hard days yet.' : `Lowest overnight HR is ${fmtSigned(c.diff, 1)} bpm after hard sessions (${c.m1.toFixed(1)} vs ${c.m2.toFixed(1)} after rest days).` });

    // 2. Any training vs rest → next-night sleep score
    c = compare(after((d) => trainedDays(d) && d.load > 0, 'sleepScore'), after((d) => trainedDays(d) && d.load === 0, 'sleepScore'));
    push({ id: 'train-sleep', kind: 'load', title: 'Training days vs next-night sleep score', cmp: c, unit: 'pts', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough data.' : `Sleep score is ${fmtSigned(c.diff, 1)} pts on nights after you train (${c.m1.toFixed(0)} vs ${c.m2.toFixed(0)} after rest days).` });

    // 3. Travel
    const s = travel.summary;
    if (s.hrv.cmpAway.diff != null) {
      c = s.hrv.cmpAway;
      push({ id: 'away-hrv', kind: 'travel', title: 'Travelling vs home — HRV', cmp: c, pct: pct(c), unit: '%', good: c.diff >= 0,
        text: `Away from Maple Valley your HRV averages ${c.m1.toFixed(1)} ms vs ${c.m2.toFixed(1)} ms at home (${fmtSigned(pct(c), 0)}%).` });
    }
    if (s.sleepH.cmpAway.diff != null) {
      c = s.sleepH.cmpAway;
      push({ id: 'away-sleep', kind: 'travel', title: 'Travelling vs home — sleep', cmp: c, unit: 'min', good: c.diff >= 0,
        text: `You sleep ${fmtSigned(c.diff * 60, 0)} min a night on the road (${fmtH(c.m1)} vs ${fmtH(c.m2)} at home).` });
    }
    if (s.rhr.cmpAway.diff != null) {
      c = s.rhr.cmpAway;
      push({ id: 'away-rhr', kind: 'travel', title: 'Travelling vs home — resting HR', cmp: c, unit: 'bpm', good: c.diff <= 0,
        text: `Resting HR runs ${fmtSigned(c.diff, 1)} bpm away from home (${c.m1.toFixed(1)} vs ${c.m2.toFixed(1)}).` });
    }
    if (s.hrv.cmpLag.diff != null) {
      c = s.hrv.cmpLag;
      push({ id: 'jetlag-hrv', kind: 'travel', title: 'First 3 nights after a time-zone jump', cmp: c, pct: pct(c), unit: '%', good: c.diff >= 0,
        text: `In the first three nights after a 2h+ time-zone change, HRV averages ${c.m1.toFixed(1)} ms vs ${c.m2.toFixed(1)} ms settled at home (${fmtSigned(pct(c), 0)}%).` });
    }

    // 4. Bedtime
    const early = days.filter((d) => d.bedMin != null && d.bedMin <= 5 * 60); // asleep by 23:00
    const late = days.filter((d) => d.bedMin != null && d.bedMin >= 6 * 60);  // after midnight
    c = compare(early.map((d) => d.hrv), late.map((d) => d.hrv));
    push({ id: 'bedtime-hrv', kind: 'sleep', title: 'In bed by 11pm vs after midnight — HRV', cmp: c, pct: pct(c), unit: '%', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough nights in both groups.' : `Nights in bed by 11pm average ${c.m1.toFixed(1)} ms HRV vs ${c.m2.toFixed(1)} ms when you go to bed after midnight (${fmtSigned(pct(c), 0)}%).` });
    c = compare(early.map((d) => d.sleepScore), late.map((d) => d.sleepScore));
    push({ id: 'bedtime-score', kind: 'sleep', title: 'In bed by 11pm vs after midnight — sleep score', cmp: c, unit: 'pts', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough nights in both groups.' : `Sleep score ${c.m1.toFixed(0)} when in bed by 11pm vs ${c.m2.toFixed(0)} after midnight (${fmtSigned(c.diff, 0)} pts).` });

    // 5. Sleep length → next-night HRV (recovery carry-over)
    const longS = days.map((d, i) => (d.sleepH != null && d.sleepH >= 7 && next(i) ? next(i).hrv : null));
    const shortS = days.map((d, i) => (d.sleepH != null && d.sleepH < 6.5 && next(i) ? next(i).hrv : null));
    c = compare(longS, shortS);
    push({ id: 'sleep-carry', kind: 'sleep', title: '7h+ nights vs under 6.5h — next-night HRV', cmp: c, pct: pct(c), unit: '%', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough nights in both groups.' : `After a 7h+ night, the following night's HRV is ${c.m1.toFixed(1)} ms vs ${c.m2.toFixed(1)} ms after a short night (${fmtSigned(pct(c), 0)}%).` });

    // 6. Stressful days → that night's HRV
    const stressful = days.map((d, i) => (d.o.stress === 'stressful' && next(i) ? next(i).hrv : null));
    const calm = days.map((d, i) => ((d.o.stress === 'restored' || d.o.stress === 'normal') && next(i) ? next(i).hrv : null));
    c = compare(stressful, calm);
    push({ id: 'stress-hrv', kind: 'life', title: 'Stressful days vs calm days — next-night HRV', cmp: c, pct: pct(c), unit: '%', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough data.' : `After a day Oura rates "stressful", HRV averages ${c.m1.toFixed(1)} ms vs ${c.m2.toFixed(1)} ms after normal/restored days (${fmtSigned(pct(c), 0)}%).` });

    // 7. Big step days
    const bigSteps = days.map((d, i) => (d.steps != null && d.steps >= 12000 && next(i) ? next(i).sleepScore : null));
    const smallSteps = days.map((d, i) => (d.steps != null && d.steps < 6000 && d.steps > 0 && next(i) ? next(i).sleepScore : null));
    c = compare(bigSteps, smallSteps);
    push({ id: 'steps-sleep', kind: 'life', title: '12k+ step days vs under 6k — next-night sleep', cmp: c, unit: 'pts', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough data.' : `Sleep score after 12k+ step days is ${c.m1.toFixed(0)} vs ${c.m2.toFixed(0)} after quiet days under 6k (${fmtSigned(c.diff, 0)} pts).` });

    // 8. Readiness before a run → run quality (pace at a given HR = EF)
    const runPairs = acts.filter((a) => a.run && a.ef != null).map((a) => {
      const d = days.find((x) => x.day === a.day);
      return { ef: a.ef, readiness: d?.readiness, hrv: d?.hrv, sleepH: d?.sleepH };
    });
    const hi = runPairs.filter((p) => p.readiness != null && p.readiness >= 75).map((p) => p.ef);
    const lo = runPairs.filter((p) => p.readiness != null && p.readiness < 75).map((p) => p.ef);
    c = compare(hi, lo);
    push({ id: 'ready-ef', kind: 'run', title: 'Readiness 75+ vs under 75 — run efficiency', cmp: c, pct: pct(c), unit: '%', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? `Only ${hi.length + lo.length} runs have both heart rate and a readiness score — needs more runs with HR.` : `Runs on 75+ readiness mornings cover ${fmtSigned(pct(c), 0)}% more ground per heartbeat (efficiency ${c.m1.toFixed(2)} vs ${c.m2.toFixed(2)}).` });

    // 9. Long-term trend: last 30 nights vs the 30 before
    const nightly = days.filter((d) => d.hrv != null);
    const last30 = nightly.slice(-30), prev30 = nightly.slice(-60, -30);
    c = compare(last30.map((d) => d.hrv), prev30.map((d) => d.hrv));
    push({ id: 'trend-hrv', kind: 'trend', title: 'HRV — last 30 nights vs the 30 before', cmp: c, pct: pct(c), unit: '%', good: c.diff != null && c.diff >= 0,
      text: c.diff == null ? 'Not enough nights.' : `HRV is ${fmtSigned(pct(c), 0)}% vs the previous 30 nights (${c.m1.toFixed(1)} vs ${c.m2.toFixed(1)} ms).` });
    c = compare(last30.map((d) => d.rhr), prev30.map((d) => d.rhr));
    push({ id: 'trend-rhr', kind: 'trend', title: 'Resting HR — last 30 nights vs the 30 before', cmp: c, unit: 'bpm', good: c.diff != null && c.diff <= 0,
      text: c.diff == null ? 'Not enough nights.' : `Resting HR moved ${fmtSigned(c.diff, 1)} bpm (${c.m1.toFixed(1)} vs ${c.m2.toFixed(1)}). Falling is the aerobic-fitness signal.` });

    // Correlations for the matrix: today's driver vs next night's vitals.
    const drivers = [
      ['Training load', (d) => d.load], ['Steps', (d) => d.steps], ['Sleep length', (d) => d.sleepH],
      ['Bedtime (later →)', (d) => d.bedMin], ['Stress time', (d) => (num(d.o.stress_s) != null ? d.o.stress_s / 3600 : null)],
      ['Time-zone shift', (d) => Math.abs(d.loc?.tzShiftH ?? 0)],
    ];
    const outcomes = [['HRV', 'hrv', 1], ['Resting HR', 'rhr', -1], ['Sleep score', 'sleepScore', 1], ['Readiness', 'readiness', 1]];
    const matrix = drivers.map(([name, f]) => ({
      driver: name,
      cells: outcomes.map(([oname, key, goodSign]) => {
        const xs = [], ys = [];
        days.forEach((d, i) => { if (next(i)) { xs.push(f(d)); ys.push(next(i)[key]); } });
        const { r, n } = pearson(xs, ys);
        return { outcome: oname, r, n, goodSign };
      }),
    }));

    const ranked = out.filter((o) => o.cmp.diff != null).sort((a, b) => Math.abs(b.cmp.t ?? 0) - Math.abs(a.cmp.t ?? 0));
    return {
      all: out, matrix,
      working: ranked.filter((o) => o.good && o.confidence !== 'noise'),
      hurting: ranked.filter((o) => !o.good && o.confidence !== 'noise'),
      unclear: out.filter((o) => o.cmp.diff == null || o.confidence === 'noise'),
    };
  }

  // ---------- formatting helpers shared with the view ----------
  function fmtH(h) { if (h == null) return '—'; const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; }
  function fmtSigned(v, dp = 1) { if (v == null || !isFinite(v)) return '—'; const s = v.toFixed(dp); return v > 0 ? `+${s}` : s.replace('-', '−'); }
  function fmtDay(day, opts = { month: 'short', day: 'numeric' }) { return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' }); }

  return { build, HOME, RACE_DAY, addDays, daysBetween, weekStart, fmtH, fmtSigned, fmtDay, mean, pearson, compare, zoneOffsetMin, pacificToday };
});
