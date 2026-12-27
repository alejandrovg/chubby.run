# Endurance Performance Dashboard (Oura + Strava)

## 1. Goal
Build a personal dashboard that combines Oura (sleep, HRV, resting HR, readiness, temperature) with Strava (activities, HR, pace, elevation) to quantify training load, recovery, and performance trends, and to flag over-reaching early.

## 2. Key Questions
- How much training stress am I carrying (fitness, fatigue, form)?
- How does last night's sleep/HRV/RHR affect next-day performance?
- Is aerobic efficiency improving at the same HR?
- Am I recovering enough between hard sessions?
- Am I peaking correctly for race day?

## 3. Data Sources
| Source | Access | Key fields |
|---|---|---|
| Oura API v2 | Personal access token / OAuth2 | daily_sleep, sleep (HRV, lowest HR, durations), daily_readiness, temperature deviation, daily_activity |
| Strava API v3 | OAuth2 (scope `activity:read_all`) | activity id, start time, type, moving time, distance, avg/max HR, elevation, HR/pace streams |
| Apple HealthKit (optional) | Export / connector | backup HR, workouts, HRV |

Notes: Strava rate limits (100 req/15 min, 1000/day by default) require caching. Respect Strava API terms on data display and storage. Oura and Strava data stay local and private.

## 4. Architecture
```
Oura API ─┐
Strava API ┼─> ingest.py -> SQLite/DuckDB -> metrics.py -> Streamlit dashboard
HealthKit ─┘                                  (TRIMP, ATL/CTL/TSB, z-scores, EF)
```
Suggested stack: Python 3.11, requests, pandas, DuckDB/SQLite, Plotly, Streamlit, scikit-learn/statsmodels.

## 5. Project Structure
```
perf-dashboard/
├─ README.md
├─ .env                # tokens (never commit)
├─ config.yaml         # HRmax, sex, baselines window, weights
├─ ingest/
│  ├─ oura.py
│  ├─ strava.py
├─ metrics/
│  ├─ load.py          # TRIMP, ATL, CTL, TSB
│  ├─ recovery.py      # z-scores, recovery index
│  ├─ efficiency.py    # EF, decoupling
├─ analysis/
│  └─ correlations.py  # lagged regressions
├─ app.py              # Streamlit
└─ data/perf.duckdb
```

## 6. Metrics and Formulas

### 6.1 Heart-rate reserve
`HRr = (HR_avg - HR_rest) / (HR_max - HR_rest)`
- HR_rest: 7-day mean of Oura lowest overnight HR.
- HR_max: highest observed sustained HR from recent maximal efforts (avoid 220 - age; error is about 10-12 bpm).

### 6.2 Banister TRIMP (men)
`TRIMP = minutes * HRr * 0.64 * exp(1.92 * HRr)`
Better accuracy: compute per-second from the HR stream and sum.

### 6.3 Fitness / Fatigue / Form
Daily load L = sum of TRIMP that day (0 on rest days).
```
ATL_t = ATL_{t-1} + (L_t - ATL_{t-1}) / 7
CTL_t = CTL_{t-1} + (L_t - CTL_{t-1}) / 42
TSB_t = CTL_{t-1} - ATL_{t-1}
Load ratio = ATL / CTL
```

### 6.4 Recovery index (personal, transparent)
Each signal is z-scored against a rolling 28-60 day baseline:
```
Recovery = 0.35*z(HRV) - 0.30*z(RHR) + 0.25*z(Sleep) - 0.10*z(LoadRatio)
```
Start with these weights, then tune against your own outcomes. Oura's native readiness score is a proprietary composite and is kept as a comparison series.

### 6.5 Aerobic efficiency
- Efficiency Factor (EF) = speed (m/min) / avg HR on easy/steady runs.
- Decoupling % = ((EF_first_half - EF_second_half) / EF_first_half) * 100. Under about 5% suggests good aerobic base.
- Adjust for elevation (grade-adjusted pace) when possible.

### 6.6 Monotony and strain (Foster)
```
Monotony = mean(weekly daily load) / sd(weekly daily load)
Strain = weekly load * Monotony
```

### 6.7 Lagged impact analysis
Regress next-day EF (or pace at fixed HR) on: prior-night sleep, HRV z, RHR z, prior-day TRIMP, TSB. Use mixed models or ridge regression; report effect sizes and confidence intervals. Beware small samples and confounders (heat, terrain, fueling).

## 7. Dashboard Pages
1. **Overview:** today's recovery, ATL/CTL/TSB, last 7-day load, alerts.
2. **Training load:** CTL/ATL/TSB curves, weekly TRIMP, monotony/strain, mileage.
3. **Recovery:** HRV and RHR vs baseline band, sleep stages/duration, temperature deviation.
4. **Performance:** EF trend, decoupling on long runs, pace at fixed HR, PRs.
5. **Insights:** correlation heatmap, lagged regression results, "what predicts my good days".
6. **Race planning:** taper simulator (target TSB), long-run progression.

## 8. Alert Rules (starting heuristics, tune personally)
- HRV below baseline by more than 1 SD for 2+ days.
- RHR elevated 3+ bpm above baseline for 2-3 days.
- Load ratio (ATL/CTL) above about 1.3-1.5.
- Sleep under 6.5 h for 3+ nights.
- Temperature deviation elevated plus HRV drop (possible illness).

## 9. Scientific References (to read and validate)
- Banister EW (1991). Modeling elite athletic performance. *Physiological Testing of Elite Athletes*. (Impulse-response model, TRIMP)
- Foster C et al. (2001). A new approach to monitoring exercise training. *J Strength Cond Res* (session RPE, monotony, strain)
- Plews DJ et al. (2013). Training adaptation and HRV in elite endurance athletes. *Int J Sports Physiol Perform*. 
- Kiviniemi AM et al. (2007). Endurance training guided by daily HRV measurements. *Eur J Appl Physiol*.
- Buchheit M (2014). Monitoring training status with HR measures. *Front Physiol*.
- Gabbett TJ (2016). The training-injury prevention paradox. *Br J Sports Med*. (Acute:chronic workload; note later critiques of ACWR as a predictor)
- Watson AM (2017). Sleep and athletic performance. *Curr Sports Med Rep*.
- Mah CD et al. (2011). Sleep extension and basketball performance. *Sleep*.
- Oura/validation: de Zambotti M et al. (2019) and Altini M, Kinnunen H (2021), Oura ring sleep and HRV validation studies.

Verify each citation and DOI before relying on it. ACWR in particular has methodological criticism, so treat it as a descriptive indicator only.

## 10. Roadmap
- [ ] Phase 1: OAuth setup, ingest 12+ months of history, store raw JSON.
- [ ] Phase 2: TRIMP, ATL/CTL/TSB, validate against Strava Fitness curve.
- [ ] Phase 3: Recovery index, baselines, Oura readiness comparison.
- [ ] Phase 4: EF/decoupling from streams, grade adjustment.
- [ ] Phase 5: Streamlit dashboard, alerts, scheduled daily refresh (cron/GitHub Actions).
- [ ] Phase 6: Lagged regression insights, race taper simulator.
- [ ] Phase 7: Optional LLM weekly summary of trends.

## 11. Setup Steps
1. Create a Strava API app at strava.com/settings/api; note client ID/secret; complete OAuth with `activity:read_all`.
2. Create an Oura personal access token or OAuth app in the Oura developer portal.
3. Put secrets in `.env`; add `.env` and `data/` to `.gitignore`.
4. `pip install pandas requests duckdb plotly streamlit python-dotenv statsmodels`
5. Run `python ingest/oura.py && python ingest/strava.py`, then `streamlit run app.py`.

## 12. Limitations
- Wrist/ring HR and HRV are estimates; compare within-person, not to others.
- Avg HR under-represents intervals; use streams.
- Correlation is not causation; n=1 data is noisy.
- Not medical advice.

## 13. Success Criteria
- Daily auto-refresh with no manual steps.
- CTL/ATL closely track Strava's Fitness & Freshness.
- At least one validated, personal predictor of next-day performance.
- Alerts that precede poor sessions or illness.
