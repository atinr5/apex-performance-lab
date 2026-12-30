# Apex Performance Lab — Unified Strava + AuraSync Edition

Single, fully merged full-stack athletic telemetry & physiological recovery platform. **Apex Lab** is the main application, with **AuraSync** built natively into the sidebar menu (zero iframes, single Express server, shared dark UI and Chart.js visualizations).

## What's Inside One Unified App (`http://localhost:3000`)

- **Overview** — KPI cards (Readiness, Total Load, VO2 Max, ACWR), Training Load & Readiness chart, HR Zone doughnut, Recent Sessions, plus a live **AuraSync Physio OS** summary strip with one-click **Sync to Athlete**.
- **AuraSync** (Native menu view) — Whoop-style Recovery Ring, Day Strain Meter, Sleep Performance Ring, 5-Vitals Health Monitor, dynamic **Garmin** watch card & workouts (FIT model auto-detection), **Fitbit Air Wearable** sleep architecture & daytime activity card (no scale/body-comp metrics), Biometric Trend charts, interactive Metric Detail modal, and API Credentials modal.
- **Workout Log** — Searchable, filterable, sortable training log with both `Strava` and `Garmin` source badges.
- **Biomechanics & Tests** — Radar benchmark profile, lab diagnostics, and test history.
- **Training Plan** — Weekly microcycle planner with completion toggles.
- **Athletes Roster** — Multi-athlete switching and profile creation.
- **Strava Sync** — Live Strava OAuth 2.0 authorization, token auto-refresh, and activity sync.

## Quick Setup

```bash
npm install
cp .env.example .env   # optional if configuring AuraSync via UI API Keys modal
npm start
```

Open `http://localhost:3000` (or `http://localhost:3000/?view=aurasync` / `/aurasync` to jump directly to the AuraSync tab).

## Backend Endpoints

### Strava OAuth 2.0
- `GET /auth/strava` — Start Strava OAuth2 (`read,activity:read_all`)
- `GET /auth/strava/callback` — Exchange code for tokens
- `GET /api/strava/status` — Connection state & athlete profile
- `GET /api/strava/activities` — Auto-refresh token & fetch activities
- `POST /auth/strava/disconnect` — Deauthorize & clear session

### AuraSync (Garmin + Google Health / Fitbit Air Wearable)
- `GET /api/sync?date=today|yesterday` — Unified physiological day record
- `POST /api/sync` — Force refresh live telemetry & connectivity checks
- `GET /api/garmin` & `POST /api/garmin` — Garmin test (FIT device detection) & webhook receiver
- `GET /api/google-health` — Google Health / Fitbit Air Wearable connectivity test
- `GET /api/settings` & `POST /api/settings` — Read/update credentials in `data/config.json`
- `GET /api/auth/google` & `GET /api/auth/google/callback` — Google Health OAuth 2.0 flow
