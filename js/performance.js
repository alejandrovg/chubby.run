// Mission Control v2 (index2.html): renders the Oura × Strava sections —
// hero verdict, ticker, morning briefing, race readiness, performance lab,
// travel and signals. The kept v1 sections (telemetry, predictor, map,
// trends, log, countdown, refresh) are rendered by the reused v1 scripts.
(function () {
  'use strict';

  const M = window.ChubbyPerfModel;
  const C = ChubbyPerfCharts; // top-level const in js/perf-charts.js (global binding, not a window property)
  const $ = (id) => document.getElementById(id);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) document.body.classList.add('v2-reduced');
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const { fmtH, fmtSigned, fmtDay } = M;

  // ---------- chrome: nav, reveal, hero intro ----------
  const toggle = $('v2Toggle'), links = $('v2Links'), nav = $('v2Nav');
  toggle?.addEventListener('click', () => {
    const open = links.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  links?.addEventListener('click', (e) => {
    if (e.target.closest('a')) { links.classList.remove('is-open'); toggle?.setAttribute('aria-expanded', 'false'); }
  });
  let lastY = window.scrollY;
  window.addEventListener('scroll', () => {
    const y = window.scrollY;
    nav?.classList.toggle('is-hidden', y > lastY && y > 400 && !links.classList.contains('is-open'));
    lastY = y;
  }, { passive: true });

  const sectionLinks = [...document.querySelectorAll('.v2-links a')];
  const spy = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      sectionLinks.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === `#${en.target.id}`));
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  document.querySelectorAll('main section[id]').forEach((s) => spy.observe(s));

  const reveal = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); reveal.unobserve(en.target); } });
  }, { threshold: 0.08 });
  document.querySelectorAll('[data-reveal]').forEach((n) => (reduced ? n.classList.add('in') : reveal.observe(n)));

  if (!reduced && document.body.animate) {
    document.querySelectorAll('.v2-title .line > span').forEach((s, i) => {
      s.animate([{ transform: 'translateY(110%)' }, { transform: 'translateY(0)' }], { duration: 1100, delay: 120 + i * 90, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
    });
  }

  // ---------- helpers ----------
  const h = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); });
    kids.flat().forEach((k) => k != null && n.append(k));
    return n;
  };
  const ICONS = {
    good: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.6 8.2l2.2 2.2 4.6-4.8" stroke="#000" stroke-width="1.8" fill="none"/></svg>',
    warning: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l7 13H1z" fill="currentColor"/><path d="M8 6v4M8 11.6v1" stroke="#000" stroke-width="1.6"/></svg>',
    serious: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="13" rx="2" fill="currentColor"/><path d="M8 4.5v5M8 11v1.2" stroke="#000" stroke-width="1.8"/></svg>',
  };
  const LEVEL_LABEL = { good: 'All clear', warning: 'Watch', serious: 'Flag' };
  function badge(level) {
    const b = h('span', { class: 'v2-badge', 'data-level': level });
    b.innerHTML = ICONS[level]; // static markup only
    b.append(LEVEL_LABEL[level]);
    return b;
  }
  function since(iso) {
    if (!iso) return { text: 'never', hours: Infinity };
    const hours = (Date.now() - new Date(iso)) / 3.6e6;
    const text = new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return { text, hours };
  }
  const monthTick = (days) => (key, i) => {
    if (days.length <= 45) return new Date(`${key}T12:00:00Z`).getUTCDay() === 1 ? fmtDay(key) : null;
    return i === 0 || key.slice(5, 7) !== days[i - 1].slice(5, 7) ? fmtDay(key, { month: 'short' }) : null;
  };
  const dayTitle = (key) => fmtDay(key, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  function awaySpans(days) {
    const spans = [];
    days.forEach((d, i) => {
      if (d.loc?.status !== 'away') return;
      const last = spans[spans.length - 1];
      if (last && last[1] === i - 1) last[1] = i; else spans.push([i, i]);
    });
    return spans;
  }
  function locText(d) {
    if (!d.loc || d.loc.status !== 'away') return 'Home · Maple Valley';
    const tz = d.loc.tzShiftH ? ` · ${fmtSigned(d.loc.tzShiftH, 0)}h vs home` : '';
    return `Away · ${d.loc.region || 'travelling'}${tz}`;
  }
  function actText(d) {
    if (!d.acts.length) return '';
    return d.acts.map((a) => `${a.type} ${a.distanceKm.toFixed(1)} km · load ${Math.round(a.trimp)}${a.estimated ? ' (est.)' : ''}`).join(' | ');
  }

  // ---------- data ----------
  async function json(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${url} ${r.status}`);
    return r.json();
  }

  let model = null;
  let range = '90';

  async function init() {
    const [s, o] = await Promise.allSettled([json('data/activities.json'), json('data/oura.json')]);
    const strava = s.status === 'fulfilled' ? s.value : null;
    const oura = o.status === 'fulfilled' ? o.value : null;
    if (!oura) console.warn('[chubby.run] Oura data unavailable — see README → "Oura data".', o.reason);
    model = M.build(strava, oura);
    model.hasOura = !!(oura && oura.days && oura.days.length);

    renderHero(oura);
    renderTicker();
    renderBriefing();
    renderRace();
    renderLab();
    renderTravel();
    renderSignals();

    document.querySelectorAll('#rangeSeg button').forEach((b) => b.addEventListener('click', () => {
      range = b.dataset.range;
      document.querySelectorAll('#rangeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderLab();
    }));
  }

  // ---------- hero ----------
  function renderHero(oura) {
    const o = since(oura?.fetched_at);
    $('ouraSynced').textContent = model.hasOura ? o.text : 'not yet';
    if (oura?.synced_by === 'github') { // GitHub's workflow now fetches Oura too (README → Oura data)
      $('refreshStatus').textContent = 'Re-syncs Strava and Oura, then redeploys (1–2 minutes). Both also refresh on their own every 2 hours.';
      $('refreshBtn').lastChild.textContent = 'Refresh Strava + Oura';
    }
    $('ouraDot').classList.toggle('is-stale', o.hours > 36);
    if (!model.hasOura) $('ouraDot').classList.add('is-error');
    const st = since(model.stravaFetchedAt);
    $('statusDot').classList.toggle('is-stale', st.hours > 36);

    const v = model.verdict, n = model.latestNight;
    $('verdict').dataset.key = v.key;
    $('verdictLabel').textContent = v.label;
    const top = model.alerts[0];
    $('verdictAdvice').textContent = top ? `${v.advice} Top flag: ${top.text}` : v.advice;
    $('verdictDay').textContent = n ? fmtDay(n.day, { weekday: 'long', month: 'short', day: 'numeric' }) : '—';
  }

  function renderTicker() {
    const n = model.latestNight, l = model.latestLoad, r = model.race;
    const thisWeek = model.weeks[model.weeks.length - 1];
    const lastRun = [...model.acts].reverse().find((a) => a.run);
    const items = [
      `${r.daysLeft} days to London`,
      n?.readiness != null && `Readiness ${n.readiness}`,
      n?.hrv != null && `HRV ${n.hrv} ms`,
      n?.rhr != null && `Resting HR ${n.rhr}`,
      n?.sleepH != null && `Slept ${fmtH(n.sleepH)}`,
      l?.ctl != null && `Fitness ${Math.round(l.ctl)}`,
      l?.tsb != null && `Form ${fmtSigned(l.tsb, 0)}`,
      thisWeek && `${thisWeek.runKm.toFixed(1)} km run this week`,
      lastRun && `Last run ${lastRun.distanceKm.toFixed(1)} km · ${fmtDay(lastRun.day)}`,
      `${model.travel.awayDays} days on the road in 2026`,
    ].filter(Boolean);
    const track = $('ticker');
    const make = () => h('span', {}, items.flatMap((t) => [t, h('i', { text: '✳' })]).map((x) => (typeof x === 'string' ? ` ${x} ` : x)));
    track.replaceChildren(make(), make());
  }

  // ---------- 01 briefing ----------
  function tile({ k, value, unit, delta, deltaClass, note, spark, sparkColor }) {
    const t = h('div', { class: 'v2-tile' }, h('span', { class: 'v2-k', text: k }));
    if (spark) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'v2-spark');
      svg.setAttribute('aria-hidden', 'true');
      C.spark(svg, spark, sparkColor || 'var(--accent)');
      t.append(svg);
    }
    t.append(h('span', { class: 'v2-tile-v' }, String(value), unit ? h('small', { text: unit }) : null));
    const d = h('span', { class: 'v2-tile-d' });
    if (delta) d.append(h('span', { class: deltaClass || '', text: delta }));
    if (note) d.append(delta ? (note.startsWith('vs') ? ' ' : ' · ') : '', note);
    t.append(d);
    return t;
  }
  function deltaOf(cur, base, { upGood = true, unit = '', dp = 1, pct = false, scale = 1 } = {}) {
    if (!isNum(cur) || !base || !isNum(base.mean)) return { delta: null, cls: '', note: 'building baseline' };
    const raw = pct ? ((cur - base.mean) / base.mean) * 100 : (cur - base.mean) * scale;
    const arrow = raw > 0 ? '▲' : raw < 0 ? '▼' : '■';
    const good = raw === 0 ? null : (raw > 0) === upGood;
    return {
      delta: `${arrow} ${fmtSigned(raw, dp)}${pct ? '%' : unit}`,
      cls: good == null ? '' : good ? (raw > 0 ? 'up-good' : 'down-good') : (raw > 0 ? 'up-bad' : 'down-bad'),
      note: `vs ${pct || scale === 1 ? base.mean.toFixed(1) : fmtH(base.mean)} usual`,
    };
  }

  function renderBriefing() {
    const wrap = $('vitals');
    const n = model.latestNight;
    if (!model.hasOura || !n) {
      wrap.replaceChildren(h('div', { class: 'v2-tile' }, h('span', { class: 'v2-k', text: 'Oura' }), h('span', { class: 'v2-tile-v', text: 'No data yet' }), h('span', { class: 'v2-tile-d', text: 'Oura hasn’t synced yet — see README → Oura data.' })));
      $('alerts').replaceChildren();
      return;
    }
    const idx = model.days.indexOf(n);
    const last14 = (k) => model.days.slice(Math.max(0, idx - 13), idx + 1).map((d) => d[k]);
    const b = n.base;
    $('briefingLead').textContent = `Night of ${fmtDay(M.addDays(n.day, -1), { weekday: 'short', month: 'short', day: 'numeric' })} → ${fmtDay(n.day, { weekday: 'short', month: 'short', day: 'numeric' })}, against your own rolling 28-day baseline. ${locText(n)}.`;

    const tiles = [];
    const rec = n.recovery;
    tiles.push(tile({ k: 'Recovery index', value: isNum(rec) ? fmtSigned(rec, 2) : '—', unit: 'σ', delta: isNum(rec) ? (rec >= 0.5 ? '▲ primed' : rec <= -0.5 ? '▼ strained' : '■ steady') : null, deltaClass: isNum(rec) ? (rec >= 0 ? 'up-good' : 'down-bad') : '', note: 'from HRV, RHR, sleep and load', spark: last14('recovery'), sparkColor: 'var(--s-blue)' }));
    let d = deltaOf(n.readiness, b.readiness, { dp: 0 });
    tiles.push(tile({ k: 'Oura readiness', value: n.readiness ?? '—', delta: d.delta, deltaClass: d.cls, note: d.note, spark: last14('readiness'), sparkColor: 'var(--s-blue)' }));
    d = deltaOf(n.hrv, b.hrv, { pct: true, dp: 0 });
    tiles.push(tile({ k: 'HRV', value: n.hrv ?? '—', unit: 'ms', delta: d.delta, deltaClass: d.cls, note: d.note, spark: last14('hrv'), sparkColor: 'var(--s-blue)' }));
    d = deltaOf(n.rhr, b.rhr, { upGood: false, unit: ' bpm' });
    tiles.push(tile({ k: 'Resting HR (lowest)', value: n.rhr ?? '—', unit: 'bpm', delta: d.delta, deltaClass: d.cls, note: d.note, spark: last14('rhr'), sparkColor: 'var(--s-orange)' }));
    d = deltaOf(n.sleepH, b.sleepH, { unit: ' min', dp: 0, scale: 60 });
    tiles.push(tile({ k: 'Sleep', value: fmtH(n.sleepH), delta: d.delta, deltaClass: d.cls, note: n.o.bed_start ? `in bed ${n.o.bed_start}–${n.o.bed_end}` : d.note, spark: last14('sleepH'), sparkColor: 'var(--s-aqua)' }));
    d = deltaOf(n.sleepScore, b.sleepScore, { dp: 0 });
    tiles.push(tile({ k: 'Sleep score', value: n.sleepScore ?? '—', delta: d.delta, deltaClass: d.cls, note: n.eff != null ? `${n.eff}% efficiency` : d.note, spark: last14('sleepScore'), sparkColor: 'var(--s-aqua)' }));
    const td = n.tempDev;
    tiles.push(tile({ k: 'Body temperature', value: isNum(td) ? `${td > 0 ? '+' : ''}${td.toFixed(2)}` : '—', unit: '°C', delta: isNum(td) ? (Math.abs(td) > 0.5 ? '▲ outside ±0.5' : '■ normal') : null, deltaClass: isNum(td) && Math.abs(td) > 0.5 ? 'up-bad' : '', note: 'vs your normal', spark: last14('tempDev'), sparkColor: 'var(--s-gray)' }));
    d = deltaOf(n.breath, b.breath, { upGood: false, unit: '/min' });
    tiles.push(tile({ k: 'Breathing rate', value: n.breath ?? '—', unit: '/min', delta: d.delta, deltaClass: d.cls, note: d.note, spark: last14('breath'), sparkColor: 'var(--s-gray)' }));
    tiles.push(tile({ k: 'SpO₂', value: n.o.spo2 ?? '—', unit: '%', delta: isNum(n.o.spo2) ? (n.o.spo2 < 95 ? '▼ under 95%' : '■ normal') : null, deltaClass: isNum(n.o.spo2) && n.o.spo2 < 95 ? 'down-bad' : '', note: isNum(n.o.bdi) ? `breathing disturbance ${n.o.bdi}` : '' }));
    const stressDay = [...model.days].reverse().find((x) => x.o.stress);
    const resDay = [...model.days].reverse().find((x) => x.o.resilience);
    const stressVal = stressDay ? stressDay.o.stress[0].toUpperCase() + stressDay.o.stress.slice(1) : '—';
    tiles.push(tile({ k: `Stress · ${stressDay ? fmtDay(stressDay.day) : '—'}`, value: stressVal, delta: resDay ? `Resilience: ${resDay.o.resilience}` : null, deltaClass: resDay?.o.resilience === 'limited' ? 'down-bad' : '', note: stressDay && isNum(stressDay.o.stress_s) ? `${Math.round(stressDay.o.stress_s / 60)} min high stress` : '' }));
    wrap.replaceChildren(...tiles);

    const list = $('alerts');
    if (!model.alerts.length) {
      list.replaceChildren(h('li', {}, badge('good'), h('span', {}, h('strong', { text: 'Nothing off.' }), h('span', { class: 't', text: 'Every vital is inside your normal range.' }))));
    } else {
      list.replaceChildren(...model.alerts.map((a) => h('li', {}, badge(a.level), h('span', {}, h('strong', { text: a.metric }), h('span', { class: 't', text: a.text })))));
    }
    $('alertsMeta').textContent = `${model.alerts.length} flag${model.alerts.length === 1 ? '' : 's'} · ${fmtDay(n.day, { weekday: 'short', month: 'short', day: 'numeric' })}`;
  }

  // ---------- 03 race readiness ----------
  function renderRace() {
    const r = model.race;
    const growth = r.weeklyGrowthNeeded;
    const kpi = (label, value, note) => h('div', {}, h('span', { class: 'v2-k', text: label }), h('b', { text: value }), h('em', { text: note }));
    $('raceKpis').replaceChildren(
      kpi('Weeks to race day', `${r.weeksLeft} wks`, `${r.daysLeft} days · peak long run week of ${fmtDay(r.peakWeek)}`),
      kpi('Longest run · last 4 weeks', `${r.currentLong.toFixed(1)} km`, `target ${r.TARGET_LONG} km · longest in 2026 ${r.longestEver.toFixed(1)} km`),
      kpi('Weekly run volume · 4-wk avg', `${r.currentWeekly.toFixed(1)} km`, `reference peak ${r.TARGET_WEEKLY} km/week`),
      kpi('Growth needed per week', growth == null ? '—' : `${fmtSigned(growth * 100, 1)}%`, growth == null ? 'start logging runs' : growth > 0.1 ? 'above the usual 10%/week guideline' : 'within the 10%/week guideline'),
    );

    const loadStartWeek = M.weekStart(model.loadStart);
    const past = model.weeks.filter((w) => w.week >= loadStartWeek);
    const planMap = new Map(r.plan.map((p) => [p.week, p]));
    const pastMap = new Map(past.map((w) => [w.week, w]));
    const keys = [...past.map((w) => w.week), ...r.plan.map((p) => p.week).filter((w) => !pastMap.has(w))];
    const raceWeek = M.weekStart(model.raceDay);
    const tick = (key, i) => (key === raceWeek ? 'Race' : i === 0 || key.slice(5, 7) !== keys[i - 1].slice(5, 7) ? fmtDay(key, { month: 'short' }) : null);
    const title = (key) => (key === raceWeek ? 'Race week · 25 Apr 2027' : `Week of ${fmtDay(key, { month: 'short', day: 'numeric', year: 'numeric' })}`);
    const today = M.weekStart(model.today);
    C.plot($('raceLongMount'), $('raceLongTable'), {
      x: keys, tickLabel: tick, tipTitle: title, height: 230, caption: 'Longest run per week vs reference ramp',
      y: { fmt: (v) => `${Math.round(v)}` }, refs: [{ value: 42.195, label: 'Marathon · 42.2 km' }],
      series: [
        { label: 'Longest run (km)', type: 'bar', color: 'var(--s-orange)', values: keys.map((k) => (pastMap.has(k) && k <= today ? pastMap.get(k).longRunKm || null : null)), fmt: (v) => `${v.toFixed(1)} km` },
        { label: 'Reference ramp (km)', type: 'plan', color: 'var(--s-gray)', values: keys.map((k) => (k === raceWeek ? null : planMap.get(k)?.long ?? null)), fmt: (v) => `${v.toFixed(1)} km` },
      ],
    });
    C.plot($('raceWeeklyMount'), $('raceWeeklyTable'), {
      x: keys, tickLabel: tick, tipTitle: title, height: 230, caption: 'Weekly running km vs reference ramp',
      y: { fmt: (v) => `${Math.round(v)}` },
      series: [
        { label: 'Km run', type: 'bar', color: 'var(--s-blue)', values: keys.map((k) => (pastMap.has(k) && k <= today ? pastMap.get(k).runKm || null : null)), fmt: (v) => `${v.toFixed(1)} km` },
        { label: 'Reference ramp (km/wk)', type: 'plan', color: 'var(--s-gray)', values: keys.map((k) => planMap.get(k)?.weekly ?? null), fmt: (v) => `${v.toFixed(1)} km` },
      ],
      extra: (i) => { const w = pastMap.get(keys[i]); return w && keys[i] <= today ? `${w.runs} run${w.runs === 1 ? '' : 's'}${w.away ? ` · ${w.away} day${w.away === 1 ? '' : 's'} away` : ''}` : null; },
    });
  }

  // ---------- 04 lab ----------
  function renderLab() {
    const all = model.days;
    const n = range === 'all' ? all.length : Math.min(all.length, Number(range));
    const days = all.slice(-n);
    const keys = days.map((d) => d.day);
    const tick = monthTick(keys);
    const shade = awaySpans(days);
    const extra = (i) => [locText(days[i]), actText(days[i])].filter(Boolean).join(' — ');
    const l = model.latestLoad;

    const kpi = (label, value, note) => h('div', {}, h('span', { class: 'v2-k', text: label }), h('b', { text: String(value) }), h('em', { text: note }));
    const ratio = l?.loadRatio;
    $('loadKpis').replaceChildren(
      kpi('Fitness · CTL', l?.ctl != null ? Math.round(l.ctl) : '—', '42-day training load'),
      kpi('Fatigue · ATL', l?.atl != null ? Math.round(l.atl) : '—', '7-day training load'),
      kpi('Form · TSB', l?.tsb != null ? fmtSigned(l.tsb, 0) : '—', l?.tsb == null ? '' : l.tsb < -20 ? 'heavily loaded' : l.tsb < -5 ? 'building' : l.tsb > 15 ? 'very fresh — detraining risk' : 'fresh'),
      kpi('Fatigue ÷ fitness', ratio != null ? `${ratio.toFixed(2)}×` : '—', ratio == null ? 'needs more training history' : ratio > 1.5 ? 'spike — over 1.5' : ratio > 1.3 ? 'high — over 1.3' : ratio < 0.8 ? 'detraining — under 0.8' : 'sweet spot 0.8–1.3'),
    );

    const loadFmt = (v) => `${Math.round(v)}`;
    C.plot($('loadMount'), null, {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 250, padB: 8, shade, extra, caption: 'Fitness and fatigue',
      y: { fmt: loadFmt },
      series: [
        { label: 'Fitness (CTL)', color: 'var(--s-blue)', values: days.map((d) => d.ctl), fmt: loadFmt },
        { label: 'Fatigue (ATL)', color: 'var(--s-orange)', values: days.map((d) => d.atl), fmt: loadFmt },
      ],
    });
    C.plot($('formMount'), $('loadTable'), {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 140, shade, extra, caption: 'Form (TSB)',
      y: { fmt: loadFmt, ticks: 2 },
      series: [{ label: 'Form (TSB)', type: 'diverge', pos: 'var(--s-blue)', neg: 'var(--s-orange)', values: days.map((d) => d.tsb), fmt: (v) => fmtSigned(v, 0) }],
      table: {
        columns: ['Date', 'Load (TRIMP)', 'Fitness', 'Fatigue', 'Form', 'Where'],
        rows: [...days].reverse().filter((d) => d.ctl != null).map((d) => [dayTitle(d.day), d.load ? String(Math.round(d.load)) : '0', String(Math.round(d.ctl)), String(Math.round(d.atl)), fmtSigned(d.tsb, 0), locText(d)]),
      },
    });

    const band = (k) => ({
      lo: days.map((d) => (d.base[k] && d.base[k].sd != null ? d.base[k].mean - d.base[k].sd : null)),
      hi: days.map((d) => (d.base[k] && d.base[k].sd != null ? d.base[k].mean + d.base[k].sd : null)),
      label: 'Baseline ± 1 SD',
    });
    C.plot($('hrvMount'), null, {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 220, padB: 8, shade, extra, caption: 'Nightly HRV vs baseline', endLabel: true,
      y: { pad: 0.05, fmt: (v) => `${Math.round(v)}` }, band: band('hrv'),
      series: [{ label: 'HRV', color: 'var(--s-blue)', values: days.map((d) => d.hrv), fmt: (v) => `${v} ms` }],
    });
    C.plot($('rhrMount'), $('vitalsTable'), {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 200, shade, extra, caption: 'Lowest overnight heart rate vs baseline', endLabel: true,
      y: { pad: 0.05, fmt: (v) => `${Math.round(v)}` }, band: band('rhr'),
      series: [{ label: 'Resting HR', color: 'var(--s-orange)', values: days.map((d) => d.rhr), fmt: (v) => `${v} bpm` }],
      table: {
        columns: ['Date', 'HRV (ms)', 'HRV baseline', 'Resting HR', 'RHR baseline', 'Where'],
        rows: [...days].reverse().filter((d) => d.hrv != null || d.rhr != null).map((d) => [dayTitle(d.day), d.hrv ?? '—', d.base.hrv ? d.base.hrv.mean.toFixed(1) : '—', d.rhr ?? '—', d.base.rhr ? d.base.rhr.mean.toFixed(1) : '—', locText(d)].map(String)),
      },
    });
    C.strip($('vitalsStrip'), {
      x: keys, endLabel: true, label: 'Days away from home',
      cls: (i) => (days[i].loc?.status === 'away' ? (model.travel.jetlagDays.has(days[i].day) ? 'lag' : 'away') : 'home'),
      tip: (i) => [dayTitle(days[i].day), locText(days[i]) + (model.travel.jetlagDays.has(days[i].day) ? ' · jet-lag window' : '')],
    });

    C.plot($('sleepMount'), $('sleepTable'), {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 200, shade, caption: 'Hours asleep per night',
      extra: (i) => { const d = days[i]; return [d.o.bed_start ? `In bed ${d.o.bed_start}–${d.o.bed_end}` : null, d.sleepScore != null ? `score ${d.sleepScore}` : null, d.deepH != null ? `deep ${fmtH(d.deepH)} · REM ${fmtH(d.remH)}` : null, locText(d)].filter(Boolean).join(' · '); },
      y: { fmt: (v) => `${v}h`, min: 0 }, refs: [{ value: 7, label: '7h' }],
      series: [{ label: 'Asleep', type: 'bar', color: 'var(--s-aqua)', values: days.map((d) => d.sleepH), fmt: fmtH }],
      table: {
        columns: ['Night', 'Asleep', 'Score', 'Efficiency', 'Bedtime', 'Deep', 'REM'],
        rows: [...days].reverse().filter((d) => d.sleepH != null).map((d) => [dayTitle(d.day), fmtH(d.sleepH), d.sleepScore ?? '—', d.eff != null ? `${d.eff}%` : '—', d.o.bed_start || '—', fmtH(d.deepH), fmtH(d.remH)].map(String)),
      },
    });

    C.plot($('recoveryMount'), $('recoveryTable'), {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 200, shade, extra, caption: 'Recovery index (z-score composite)',
      y: { fmt: (v) => fmtSigned(v, 1) },
      series: [{ label: 'Recovery index', type: 'diverge', pos: 'var(--s-blue)', neg: 'var(--s-orange)', values: days.map((d) => d.recovery), fmt: (v) => `${fmtSigned(v, 2)} σ` }],
      table: {
        columns: ['Date', 'Recovery', 'z HRV', 'z RHR', 'z sleep', 'z load'],
        rows: [...days].reverse().filter((d) => d.recovery != null).map((d) => [dayTitle(d.day), fmtSigned(d.recovery, 2), fmtSigned(d.z.hrv, 2), fmtSigned(d.z.rhr, 2), fmtSigned(d.z.sleep, 2), fmtSigned(d.z.load, 2)]),
      },
    });

    C.plot($('readyMount'), $('readyTable'), {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 200, shade, extra, caption: 'Oura readiness score', endLabel: true,
      y: { pad: 0.05, fmt: (v) => `${Math.round(v)}` }, refs: [{ value: 70, label: '70' }],
      series: [{ label: 'Readiness', color: 'var(--s-blue)', values: days.map((d) => d.readiness), fmt: (v) => `${v}` }],
    });

    // aerobic efficiency: runs with HR in range + least-squares trend across them
    const runIdx = [];
    days.forEach((d, i) => d.acts.forEach((a) => { if (a.run && a.ef != null) runIdx.push([i, a]); }));
    const efVals = days.map(() => null), trend = days.map(() => null);
    runIdx.forEach(([i, a]) => { efVals[i] = a.ef; });
    if (runIdx.length >= 2) {
      const xs = runIdx.map(([i]) => i), ys = runIdx.map(([, a]) => a.ef);
      const mx = M.mean(xs), my = M.mean(ys);
      const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
      const b1 = sxx ? xs.reduce((s, x, k) => s + (x - mx) * (ys[k] - my), 0) / sxx : 0;
      for (let i = xs[0]; i <= xs[xs.length - 1]; i++) trend[i] = my + b1 * (i - mx);
    }
    C.plot($('effMount'), $('effTable'), {
      x: keys, tickLabel: tick, tipTitle: dayTitle, height: 200, shade, caption: 'Aerobic efficiency factor per run',
      emptyText: `Only ${runIdx.length} run${runIdx.length === 1 ? '' : 's'} with heart rate in this range — try a longer range.`,
      extra: (i) => runIdx.filter(([k]) => k === i).map(([, a]) => `${a.name} · ${a.distanceKm.toFixed(1)} km @ ${Math.floor(a.paceSPerKm / 60)}:${String(Math.round(a.paceSPerKm % 60)).padStart(2, '0')}/km · ${Math.round(a.avgHr)} bpm`).join(' | ') || null,
      y: { pad: 0.1, fmt: (v) => v.toFixed(2) },
      series: [
        { label: 'Efficiency', type: 'dot', color: 'var(--s-aqua)', values: efVals, fmt: (v) => v.toFixed(2) },
        { label: 'Trend', color: 'var(--s-gray)', width: 1.5, values: trend, fmt: (v) => v.toFixed(2) },
      ],
      table: {
        columns: ['Date', 'Run', 'Km', 'Avg HR', 'Efficiency'],
        rows: runIdx.slice().reverse().map(([i, a]) => [dayTitle(days[i].day), a.name, a.distanceKm.toFixed(1), String(Math.round(a.avgHr)), a.ef.toFixed(3)]),
      },
    });

    const est = model.acts.filter((a) => a.estimated).length;
    $('labNote').textContent = `Max HR ${model.hrMax} bpm is the highest recorded in Strava; resting HR is the 7-night mean of Oura's lowest overnight HR. ${est} of ${model.acts.length} activities have no heart rate, so their load is estimated from a typical intensity for the sport. Fitness starts from zero on ${fmtDay(model.loadStart, { month: 'short', day: 'numeric', year: 'numeric' })}, when the Strava history begins.`;
  }

  // ---------- 05 travel ----------
  function renderTravel() {
    const t = model.travel;
    const trips = t.trips.filter((x) => x.end >= '2026-01-01');
    const s = t.summary;
    const kpi = (label, value, note) => h('div', {}, h('span', { class: 'v2-k', text: label }), h('b', { text: String(value) }), h('em', { text: note }));
    const maxShift = trips.reduce((m, x) => (Math.abs(x.tzShiftH) > Math.abs(m) ? x.tzShiftH : m), 0);
    const rhrDelta = s.rhr.cmpAway.diff;
    $('travelKpis').replaceChildren(
      kpi('Days away · 2026', t.awayDays, `${Math.round((t.awayDays / Math.max(1, t.yearDays)) * 100)}% of the year so far`),
      kpi('Trips', trips.length, `${trips.filter((x) => Math.abs(x.tzShiftH) >= 2).length} crossed 2+ time zones`),
      kpi('Biggest time shift', maxShift ? `${fmtSigned(maxShift, 0)}h` : '0h', 'vs Pacific time at home'),
      kpi('Resting HR on the road', rhrDelta != null ? `${fmtSigned(rhrDelta, 1)} bpm` : '—', rhrDelta != null ? `vs home · n = ${s.rhr.cmpAway.n1}/${s.rhr.cmpAway.n2} nights` : 'not enough nights'),
    );

    const rows = [
      ['HRV', 'hrv', (v) => `${v.toFixed(1)} ms`, true, 1],
      ['Resting HR', 'rhr', (v) => `${v.toFixed(1)} bpm`, false, 1],
      ['Sleep', 'sleepH', fmtH, true, 60],
      ['Sleep score', 'sleepScore', (v) => v.toFixed(0), true, 1],
      ['Readiness', 'readiness', (v) => v.toFixed(0), true, 1],
    ];
    const deltaCell = (cur, base, upGood, scale, k) => {
      if (!isNum(cur) || !isNum(base)) return h('td', { text: '—' });
      const dlt = (cur - base) * scale;
      const good = dlt === 0 ? null : (dlt > 0) === upGood;
      return h('td', { class: good == null ? '' : good ? 'delta-good' : 'delta-bad', text: `${dlt > 0 ? '▲' : dlt < 0 ? '▼' : ''} ${fmtSigned(dlt, k === 'sleepH' ? 0 : 1)}${k === 'sleepH' ? ' min' : ''}` });
    };
    const head = h('thead', {}, h('tr', {}, ['', 'Home', 'Away', 'Δ away', 'Jet lag', 'Δ jet lag'].map((x) => h('th', { text: x }))));
    const body = h('tbody', {}, rows.map(([label, k, f, up, scale]) => {
      const r = s[k];
      return h('tr', {}, h('td', { text: label }), h('td', { text: isNum(r.home) ? f(r.home) : '—' }), h('td', { text: isNum(r.away) ? f(r.away) : '—' }), deltaCell(r.away, r.home, up, scale, k), h('td', { text: isNum(r.jetlag) ? f(r.jetlag) : '—' }), deltaCell(r.jetlag, r.home, up, scale, k));
    }), h('tr', {}, h('td', { text: 'Nights' }), h('td', { text: String(t.counts.home) }), h('td', { text: String(t.counts.away) }), h('td', { text: '' }), h('td', { text: String(t.counts.jetlag) }), h('td', { text: '' })));
    $('homeAway').replaceChildren(head, body);

    const card = (x) => {
      const v = x.vitals;
      const ringless = !v.hrv.n && !v.sleepH.n;
      const ringOnly = x.region.startsWith('UTC');
      const dd = (label, k, fmt, upGood, scale = 1) => {
        const o = v[k];
        const delta = isNum(o.delta) ? o.delta * scale : null;
        const good = delta == null || delta === 0 ? null : (delta > 0) === upGood;
        return [h('dt', { text: label }), h('dd', {}, isNum(o.mean) ? fmt(o.mean) : '—', delta != null ? h('small', { class: good == null ? '' : good ? 'delta-good' : 'delta-bad', text: `${fmtSigned(delta, k === 'sleepH' ? 0 : 1)}${k === 'sleepH' ? 'm' : ''}` }) : null)];
      };
      const span = x.start === x.end ? fmtDay(x.start) : `${fmtDay(x.start)} – ${fmtDay(x.end)}`;
      return h('article', { class: 'v2-trip' },
        h('span', { class: 'v2-trip-tz', 'aria-hidden': 'true', text: x.tzShiftH ? `${fmtSigned(x.tzShiftH, 0)}h` : '±0h' }),
        h('div', { class: 'v2-trip-meta' }, h('span', { text: `${span}${x.ongoing ? ' · now' : ''}` }), h('span', { text: `${x.nights} night${x.nights === 1 ? '' : 's'}` })),
        h('h4', { text: ringOnly ? `${x.region} zone` : x.region }),
        h('div', { class: 'v2-trip-meta' }, h('span', { text: x.maxKm ? `${Math.round(x.maxKm).toLocaleString()} km from home` : 'no GPS — ring time zone only' }), h('span', { text: x.runs.length ? `${x.runs.length} run${x.runs.length === 1 ? '' : 's'} · ${x.runKm.toFixed(1)} km` : `${x.activities} activit${x.activities === 1 ? 'y' : 'ies'} · no runs` })),
        ringless
          ? h('p', { class: 'v2-cap', style: 'margin:0', text: 'No ring data on this trip — the Oura ring was off or not synced.' })
          : h('dl', {}, dd('HRV', 'hrv', (m) => `${m.toFixed(1)} ms`, true), dd('Resting HR', 'rhr', (m) => `${m.toFixed(1)}`, false), dd('Sleep', 'sleepH', fmtH, true, 60), dd('Readiness', 'readiness', (m) => m.toFixed(0), true)),
      );
    };
    const grid = $('trips');
    const SHOW = 6;
    const draw = (all) => {
      const list = (all ? trips : trips.slice(0, SHOW)).map(card);
      if (!all && trips.length > SHOW) {
        const btn = h('button', { type: 'button', text: `Show all ${trips.length} trips` });
        btn.addEventListener('click', () => draw(true));
        list.push(h('div', { class: 'v2-trip-more' }, btn));
      }
      grid.replaceChildren(...list);
    };
    draw(false);
    $('tripsMeta').textContent = 'Δ = trip average vs your 28-day baseline when the trip began';
  }

  // ---------- 06 signals ----------
  function renderSignals() {
    const ins = model.insights;
    const fx = (o) => {
      if (o.unit === '%' && isNum(o.pct)) return `${fmtSigned(o.pct, 0)}%`;
      if (o.unit === 'min') return `${fmtSigned(o.cmp.diff * 60, 0)}m`;
      return fmtSigned(o.cmp.diff, 1);
    };
    const unitLabel = (o) => (o.unit === 'pts' ? 'pts · ' : o.unit === 'bpm' ? 'bpm · ' : '');
    const item = (o) => h('li', {},
      h('h4', { text: o.title }),
      h('p', { text: o.text }),
      h('span', { class: 'fx' }, fx(o), h('small', { text: `${unitLabel(o)}${o.confidence}` })),
      h('span', { class: 'meta', text: `n = ${o.cmp.n1} vs ${o.cmp.n2} · t = ${o.cmp.t != null ? o.cmp.t.toFixed(2) : '—'}` }),
    );
    const fill = (id, list, emptyText) => {
      $(id).replaceChildren(...(list.length ? list.map(item) : [h('li', {}, h('span', { class: 'empty', text: emptyText }))]));
    };
    fill('working', ins.working, 'Nothing stands out yet — more nights will sharpen this.');
    fill('hurting', ins.hurting, 'Nothing stands out as hurting right now.');
    $('unclearSummary').textContent = `${ins.unclear.length} more checks with no clear signal yet`;
    $('unclear').replaceChildren(...ins.unclear.map((o) => h('li', { text: `${o.title} — ${o.text} (n = ${o.cmp.n1}/${o.cmp.n2})` })));

    // matrix — diverging with a gray midpoint; blue = helps recovery, orange = hurts
    const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
    const GRAY = [42, 42, 42], BLUE = [51, 140, 237], ORANGE = [231, 102, 36];
    const outcomes = ins.matrix[0]?.cells.map((c) => c.outcome) || [];
    const head = h('thead', {}, h('tr', {}, h('th', { text: '' }), outcomes.map((o) => h('th', { scope: 'col', text: `Next-night ${o}` }))));
    let maxN = 0;
    const body = h('tbody', {}, ins.matrix.map((row) => h('tr', {}, h('th', { scope: 'row', text: row.driver }), row.cells.map((c) => {
      maxN = Math.max(maxN, c.n);
      if (c.r == null) return h('td', { text: '—' });
      const helps = c.r * c.goodSign;
      const t = Math.min(1, Math.abs(c.r) / 0.4);
      const rgb = mix(GRAY, helps >= 0 ? BLUE : ORANGE, t);
      const td = h('td', { title: `${row.driver} → ${c.outcome}: r = ${c.r.toFixed(2)}, n = ${c.n} (${helps >= 0 ? 'helps' : 'hurts'})`, text: fmtSigned(c.r, 2) });
      td.style.background = `rgb(${rgb.join(',')})`;
      return td;
    }))));
    $('matrix').replaceChildren(head, body);
    $('matrixMeta').textContent = `up to ${maxN} nights`;
  }

  init().catch((err) => {
    console.error('[chubby.run] performance lab failed:', err);
    $('verdictLabel').textContent = 'Data unavailable';
    $('verdictAdvice').textContent = 'Could not load the training or Oura data files.';
  });
})();
