require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { getStoredConfig, saveStoredConfig } = require('./aurasync/configStore');
const { UnifiedHealthService } = require('./aurasync/apiClients');
const { deduplicateSessions } = require('./aurasync/workoutDedup');
const {
  loadExerciseStore,
  saveExerciseStore,
  extractExercisesFromText,
  computeE1RM,
  buildExerciseAnalytics,
} = require('./aurasync/exerciseAI');
const {
  generateAIBriefing,
  generateAIPlan,
  analyzeSingleSession,
  chatWithAICoach,
} = require('./aurasync/aiCopilot');
const authStore = require('./aurasync/authStore');
const { isUsingFallbackDataDir } = require('./aurasync/dataDir');
const nutritionStore = require('./aurasync/nutritionStore');
const {
  getUserConfig,
  saveUserConfig,
  loadUserExerciseStore,
  saveUserExerciseStore,
} = require('./aurasync/userIntegrations');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
const loginOAuthStates = new Map(); // nonce -> { createdAt, returnTo }

// Public lightweight health check for Render / load balancers
app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true, storage: isUsingFallbackDataDir() ? 'ephemeral-fallback' : 'primary' });
});

function getStravaCreds(user = null) {
  const cfg = user ? getUserConfig(user) : getStoredConfig();
  return {
    clientId: (cfg.stravaClientId || '').trim(),
    clientSecret: (cfg.stravaClientSecret || '').trim(),
    redirectUri: (cfg.stravaRedirectUri || `http://localhost:${PORT}/auth/strava/callback`).trim(),
  };
}

function getStravaTokens(user) {
  if (!user || !user.id) return null;
  const cfg = getUserConfig(user);
  return cfg.stravaTokens || null;
}

app.use(cookieParser());
app.use(express.json());

// Attach authenticated user (from persistent HttpOnly apex_auth session cookie)
app.use((req, _res, next) => {
  const token = req.cookies && req.cookies[authStore.AUTH_COOKIE_NAME];
  req.user = token ? authStore.getUserBySessionToken(token) : null;
  next();
});

function requireAuthPage(req, res, next) {
  if (req.user) return next();
  const nextTarget = authStore.safeReturnTo(req.originalUrl || '/app');
  return res.redirect(`/login?next=${encodeURIComponent(nextTarget)}`);
}

function requireAuthApi(req, res, next) {
  if (req.user) return next();
  return res.status(401).json({ success: false, authenticated: false, error: 'Authentication required. Please sign in.' });
}

// Host-based entry routing:
//   - app.<domain> (or app.localhost) -> Login-protected Application Dashboard (index.html)
//   - <domain> (or localhost)         -> Public Welcome Landing Page (welcome.html)
//   - Explicit deep-links/OAuth callbacks (?view=..., ?strava=..., etc.) -> Dashboard (auth-protected)
app.get('/', (req, res) => {
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const hostName = rawHost.split(':')[0].toLowerCase();
  const isAppSubdomain = hostName.startsWith('app.');
  const q = req.query || {};
  const isAppCallbackOrView = Boolean(
    q.view || q.strava || q.strava_error ||
    q.google_connected || q.google_error ||
    q.fitbit_connected || q.fitbit_error
  );
  if (isAppSubdomain || isAppCallbackOrView) {
    if (!req.user) {
      const nextTarget = authStore.safeReturnTo(req.originalUrl || '/app');
      return res.redirect(`/login?next=${encodeURIComponent(nextTarget)}`);
    }
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  return res.sendFile(path.join(__dirname, 'public', 'welcome.html'));
});

// Explicit public routes for welcome & login pages
app.get(['/welcome', '/landing'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'welcome.html'));
});

app.get('/login', (req, res) => {
  if (req.user) return res.redirect(authStore.safeReturnTo(req.query.next));
  return res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/signup', (req, res) => {
  if (req.user) return res.redirect(authStore.safeReturnTo(req.query.next));
  return res.redirect('/login?mode=signup');
});

// Protected dashboard entry points
app.get(['/app', '/app/', '/dashboard', '/dashboard/'], requireAuthPage, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Redirect /aurasync directly to the native AuraSync view inside Apex Performance Lab
app.get(['/aurasync', '/aurasync/'], (req, res) => {
  res.redirect('/app?view=aurasync');
});

// Block direct unauthenticated access to index.html via static middleware
app.get('/index.html', requireAuthPage, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use(express.static(path.join(__dirname, 'public'), { redirect: false, index: false }));

// ============================================================
// USER AUTHENTICATION ENDPOINTS (Email/Password + Google OAuth)
// ============================================================
app.get('/api/auth/config', (req, res) => {
  const cfg = getStoredConfig();
  res.json({
    googleLoginEnabled: Boolean(cfg.googleHealthClientId && cfg.googleHealthClientSecret),
    hasUsers: authStore.hasAnyUsers(),
  });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.user) return res.json({ authenticated: false, user: null });
  return res.json({ authenticated: true, user: req.user });
});

app.post('/api/auth/register', (req, res) => {
  try {
    const result = authStore.registerUser(req.body || {});
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    const { token } = authStore.createSession(result.user.id, { userAgent: req.headers['user-agent'] });
    authStore.setAuthCookie(res, token, req);
    return res.status(201).json({ success: true, user: result.user });
  } catch (err) {
    console.error('Register error:', err.message);
    return res.status(500).json({ success: false, error: 'Unable to create account right now: ' + err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const result = authStore.authenticatePassword(req.body || {});
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    const { token } = authStore.createSession(result.user.id, { userAgent: req.headers['user-agent'] });
    authStore.setAuthCookie(res, token, req);
    return res.json({ success: true, user: result.user });
  } catch (err) {
    console.error('Login error:', err.message);
    return res.status(500).json({ success: false, error: 'Unable to sign in right now: ' + err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = req.cookies && req.cookies[authStore.AUTH_COOKIE_NAME];
  if (token) authStore.destroySession(token);
  authStore.clearAuthCookie(res);
  return res.json({ success: true });
});

app.post('/api/auth/change-password', requireAuthApi, (req, res) => {
  const result = authStore.changePassword(req.user.id, req.body || {});
  if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
  return res.json({ success: true, user: result.user });
});

// Google OAuth 2.0 Sign-In (separate OpenID scopes — does NOT touch Google Health v4 tokens!)
app.get('/api/auth/google-login', (req, res) => {
  const config = getStoredConfig();
  if (!config.googleHealthClientId || !config.googleHealthClientSecret) {
    return res.redirect('/login?error=google_not_configured');
  }
  const host = req.headers.host || `localhost:${PORT}`;
  const protocol = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
  const defaultRedirect = `${protocol}://${host}/api/auth/google/callback`;
  const redirectUri = config.googleHealthRedirectUri || defaultRedirect;

  const returnTo = authStore.safeReturnTo(req.query.next);
  const state = `login:${crypto.randomBytes(18).toString('hex')}`;
  // Prune stale states older than 10 minutes
  const now = Date.now();
  for (const [k, v] of loginOAuthStates.entries()) {
    if (now - v.createdAt > 10 * 60 * 1000) loginOAuthStates.delete(k);
  }
  loginOAuthStates.set(state, { createdAt: now, returnTo });
  res.cookie('apex_oauth_state', state, { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000, path: '/' });

  const authUrl = new URL('https://accounts.google.com/o/oauth2/auth');
  authUrl.searchParams.set('client_id', config.googleHealthClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('prompt', 'select_account');
  authUrl.searchParams.set('include_granted_scopes', 'false');

  return res.redirect(authUrl.toString());
});

// Protect all private health, workout, Strava, and AI API endpoints
[
  '/api/sync',
  '/api/analytics',
  '/api/garmin',
  '/api/google-health',
  '/api/fitbit',
  '/api/settings',
  '/api/workouts',
  '/api/exercises',
  '/api/nutrition',
  '/api/ai',
  '/api/strava',
  '/api/auth/google',
  '/api/auth/google/reconnect',
  '/api/auth/fitbit',
].forEach((prefix) => {
  app.use(prefix, (req, res, next) => {
    // Allow public OAuth callbacks to complete (Google login & Fitbit PKCE callback)
    if (req.baseUrl === '/api/auth/google' && req.path === '/callback') return next();
    if (req.baseUrl === '/api/auth/fitbit' && req.path === '/callback') return next();
    return requireAuthApi(req, res, next);
  });
});
app.use(['/auth/strava', '/auth/strava/disconnect'], requireAuthApi);

// In-memory session store (swap for Redis/DB in production)
const sessions = new Map();

function getSessionId(req, res) {
  let sid = req.cookies.apex_sid;
  if (!sid || !sessions.has(sid)) {
    sid = crypto.randomBytes(24).toString('hex');
    sessions.set(sid, {});
    res.cookie('apex_sid', sid, { httpOnly: true, sameSite: 'lax' });
  }
  return sid;
}

async function getValidAccessToken(user) {
  const tokens = getStravaTokens(user);
  if (!tokens) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (tokens.expires_at > nowSec + 300) {
    return tokens.access_token;
  }
  const { clientId, clientSecret } = getStravaCreds(user);
  if (!clientId || !clientSecret) {
    throw new Error('Missing Strava Client ID or Secret.');
  }
  // Automatically refresh expired Strava token (strictly for this user!)
  const res = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token
    })
  });
  if (!res.ok) throw new Error(`Token refresh failed (${res.status})`);
  const data = await res.json();
  const updated = {
    ...tokens,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at,
  };
  saveUserConfig(user, { stravaTokens: updated });
  return updated.access_token;
}

// ============================================================
// STRAVA OAUTH 2.0 ENDPOINTS (1:1 per logged-in user)
// ============================================================

// 0. Save Strava OAuth app credentials (owner only updates shared client credentials)
app.post('/api/strava/config', (req, res) => {
  try {
    const { clientId, clientSecret, redirectUri } = req.body || {};
    const update = {};
    if (typeof clientId === 'string' && clientId.trim()) update.stravaClientId = clientId.trim();
    if (typeof clientSecret === 'string' && clientSecret.trim()) update.stravaClientSecret = clientSecret.trim();
    if (typeof redirectUri === 'string' && redirectUri.trim()) update.stravaRedirectUri = redirectUri.trim();
    saveUserConfig(req.user, update);
    const creds = getStravaCreds(req.user);
    res.json({
      success: true,
      configured: Boolean(creds.clientId && creds.clientSecret),
      redirectUri: creds.redirectUri,
      clientIdHint: creds.clientId ? `${creds.clientId.slice(0, 4)}***` : null,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 1. Start Strava OAuth2 flow
app.get('/auth/strava', (req, res) => {
  const { clientId, clientSecret, redirectUri } = getStravaCreds(req.user);
  if (!clientId || !clientSecret) {
    return res.redirect('/?strava_error=missing_strava_credentials');
  }
  const sid = getSessionId(req, res);
  const state = crypto.randomBytes(16).toString('hex');
  sessions.get(sid).oauthState = state;
  sessions.get(sid).oauthUserId = req.user.id;

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    approval_prompt: 'auto',
    scope: 'read,activity:read_all',
    state
  });
  res.redirect(`https://www.strava.com/oauth/authorize?${params.toString()}`);
});

// 2. Strava OAuth2 callback — binds tokens strictly to req.user.id
app.get('/auth/strava/callback', async (req, res) => {
  const { code, state, error } = req.query;
  const sid = req.cookies.apex_sid;
  const session = sid ? sessions.get(sid) : null;

  if (error) return res.redirect(`/?strava_error=${encodeURIComponent(error)}`);
  if (!code || !session || state !== session.oauthState || (session.oauthUserId && session.oauthUserId !== req.user.id)) {
    return res.redirect('/?strava_error=invalid_oauth_state');
  }

  const { clientId, clientSecret } = getStravaCreds(req.user);
  try {
    const tokenRes = await fetch('https://www.strava.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code'
      })
    });
    if (!tokenRes.ok) {
      const errBody = await tokenRes.text().catch(() => '');
      console.error('Strava token exchange failed:', tokenRes.status, errBody.slice(0, 200));
      return res.redirect(`/?strava_error=token_exchange_${tokenRes.status}`);
    }
    const tokenData = await tokenRes.json();
    const stravaTokens = {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      expires_at: tokenData.expires_at,
      athlete: tokenData.athlete || null
    };
    saveUserConfig(req.user, { stravaTokens });
    delete session.oauthState;
    delete session.oauthUserId;
    res.redirect('/?strava=connected');
  } catch (err) {
    res.redirect(`/?strava_error=${encodeURIComponent(err.message)}`);
  }
});

// 3. Check Strava OAuth status (strictly for req.user)
app.get('/api/strava/status', (req, res) => {
  const creds = getStravaCreds(req.user);
  const tokens = getStravaTokens(req.user);
  const configured = Boolean(creds.clientId && creds.clientSecret);
  if (!tokens) {
    return res.json({
      connected: false,
      configured,
      redirectUri: creds.redirectUri,
      clientIdHint: creds.clientId ? `${creds.clientId.slice(0, 4)}***` : null,
    });
  }
  const a = tokens.athlete || {};
  res.json({
    connected: true,
    configured,
    redirectUri: creds.redirectUri,
    athlete: {
      id: a.id,
      name: [a.firstname, a.lastname].filter(Boolean).join(' ').trim() || 'Strava Athlete',
      city: a.city || ''
    }
  });
});

// 4. Fetch authenticated athlete's Strava activities (1:1 per user)
app.get('/api/strava/activities', async (req, res) => {
  const tokens = getStravaTokens(req.user);
  if (!tokens) {
    return res.status(401).json({ error: 'Not connected to Strava' });
  }
  try {
    const token = await getValidAccessToken(req.user);
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page) || 30));
    const actRes = await fetch(`https://www.strava.com/api/v3/athlete/activities?per_page=${perPage}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!actRes.ok) {
      const errJson = await actRes.json().catch(() => null);
      const missingScope = errJson && Array.isArray(errJson.errors) && errJson.errors.some(e => e.field === 'activity:read_permission');
      return res.status(actRes.status).json({
        error: missingScope
          ? 'Your current Strava token only has profile (read) scope and is missing activity:read_all. Add your numeric Strava Client ID above and click "Connect with Strava" to grant full activity access.'
          : `Strava API error (${actRes.status})`,
        missingScope: Boolean(missingScope),
      });
    }
    const activities = await actRes.json();
    // Attach cached Strava descriptions when available (per-user exercise store)
    const store = loadUserExerciseStore(req.user);
    if (!store.stravaDetailsCache) store.stravaDetailsCache = {};
    if (req.query.include_descriptions === '1') {
      let fetched = 0;
      for (const act of activities) {
        const key = String(act.id);
        if (store.stravaDetailsCache[key] && store.stravaDetailsCache[key].description !== undefined) {
          act.description = store.stravaDetailsCache[key].description;
          continue;
        }
        if (fetched >= 15) continue;
        try {
          const detRes = await fetch(`https://www.strava.com/api/v3/activities/${act.id}?include_all_efforts=false`, {
            signal: AbortSignal.timeout(8000),
            headers: { Authorization: `Bearer ${token}` },
          });
          if (detRes.ok) {
            const det = await detRes.json();
            const desc = det.description || '';
            store.stravaDetailsCache[key] = { description: desc, fetchedAt: new Date().toISOString() };
            act.description = desc;
            fetched++;
          }
        } catch (_) {}
      }
      if (fetched > 0) saveUserExerciseStore(req.user, store);
    } else {
      for (const act of activities) {
        const cached = store.stravaDetailsCache[String(act.id)];
        if (cached && cached.description) act.description = cached.description;
      }
    }
    res.json({ activities });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Disconnect & deauthorize Strava (strictly for req.user)
app.post('/auth/strava/disconnect', async (req, res) => {
  const tokens = getStravaTokens(req.user);
  if (tokens && tokens.access_token) {
    try {
      await fetch('https://www.strava.com/oauth/deauthorize', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokens.access_token}` }
      });
    } catch (_) { }
  }
  saveUserConfig(req.user, { stravaTokens: null });
  res.json({ ok: true });
});

// ============================================================
// AURASYNC HEALTH (GARMIN + GOOGLE HEALTH / FITBIT WEARABLE)
// ============================================================

function attachFuelMetrics(data, userId) {
  if (!data || !userId) return data;
  try {
    const nut = nutritionStore.getNutritionDay(userId, data.date);
    const burned = (data.fitbit && data.fitbit.activity && Number(data.fitbit.activity.caloriesBurned))
      || (data.strain && Number(data.strain.totalCalories))
      || null;
    const t = nut.totals || { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
    const g = nut.goals || { calories: 2300, protein: 135, carbs: 260, fat: 72, waterLiters: 3 };
    const hasMeals = Array.isArray(nut.logs) && nut.logs.length > 0;
    const energyBalance = hasMeals && burned ? Math.round(t.calories - burned) : null;
    const proteinPct = g.protein > 0 ? Math.round((t.protein / g.protein) * 100) : 0;
    const carbPct = g.carbs > 0 ? Math.round((t.carbs / g.carbs) * 100) : 0;
    const hydrationTargetMl = Math.round((g.waterLiters || 3) * 1000);
    const hydrationPct = hydrationTargetMl > 0 ? Math.round(((nut.waterMl || 0) / hydrationTargetMl) * 100) : 0;
    let fuelingStatus = 'No Meal Logs';
    if (hasMeals) {
      if (energyBalance !== null && energyBalance < -700) fuelingStatus = 'High Deficit';
      else if (energyBalance !== null && energyBalance < -250) fuelingStatus = 'Moderate Deficit';
      else if (energyBalance !== null && energyBalance > 350) fuelingStatus = 'Surplus';
      else if (proteinPct >= 80) fuelingStatus = 'Well Fueled';
      else fuelingStatus = 'Needs Protein';
    }
    data.nutrition = nut;
    data.fuelMetrics = {
      hasMeals,
      mealCount: nut.logs ? nut.logs.length : 0,
      burnedCalories: burned,
      energyBalance,
      proteinPct,
      carbPct,
      hydrationPct,
      hydrationTargetMl,
      fuelingStatus,
    };
  } catch (_) {}
  return data;
}

// Unified AuraSync telemetry fetch (strictly 1:1 per logged-in user)
app.get('/api/sync', async (req, res) => {
  try {
    const dateKey = req.query.date || 'today';
    const config = getUserConfig(req.user);
    const service = new UnifiedHealthService(config);
    const data = attachFuelMetrics(await service.getUnifiedDayData(dateKey), req.user && req.user.id);
    res.json({
      success: true,
      data,
      lastSyncedAt: config.lastSyncedAt || null,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Force refresh telemetry & connectivity checks
app.post('/api/sync', async (req, res) => {
  try {
    const config = getUserConfig(req.user);
    const service = new UnifiedHealthService(config);
    const [garminStatus, googleStatus, fitbitStatus] = await Promise.all([
      service.testGarminConnection(),
      service.testGoogleHealthConnection(),
      service.testFitbitConnection(),
    ]);
    const nowIso = new Date().toISOString();
    saveUserConfig(req.user, { lastSyncedAt: nowIso });
    const data = attachFuelMetrics(await service.getUnifiedDayData('today'), req.user && req.user.id);

    res.json({
      success: true,
      message: 'Sync completed successfully across Garmin, Google Health & Fitbit Wearable',
      garminStatus,
      googleStatus,
      fitbitStatus,
      data,
      lastSyncedAt: nowIso,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Dedicated dual-device tally & advanced physiological analytics endpoint
app.get('/api/analytics/dual', async (req, res) => {
  try {
    const dateKey = req.query.date || 'today';
    const config = getUserConfig(req.user);
    const service = new UnifiedHealthService(config);
    const data = await service.getUnifiedDayData(dateKey);
    res.json({
      success: true,
      date: data.date,
      dualAnalytics: data.dualAnalytics,
      recovery: data.recovery,
      sleep: data.sleep,
      garmin: {
        deviceName: data.garmin.deviceName,
        vo2Max: data.garmin.vo2Max,
        steps: data.garmin.steps,
        bodyBattery: data.garmin.bodyBattery,
        avgStress: data.garmin.avgStress,
      },
      fitbit: {
        deviceName: data.fitbit.deviceName,
        sleep: data.fitbit.sleep,
        activity: data.fitbit.activity,
        biometrics: data.fitbit.biometrics,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Garmin connection test & webhook receiver (1:1 per user)
app.get('/api/garmin', async (req, res) => {
  try {
    const config = getUserConfig(req.user);
    const service = new UnifiedHealthService(config);
    const result = await service.testGarminConnection();
    res.json({
      provider: 'Garmin Connect / Garmin Health API',
      device: (result.diagnostic && result.diagnostic.detectedModel) || 'Garmin Smartwatch',
      ...result,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/garmin', (req, res) => {
  console.log('[Garmin Webhook Received]:', req.body);
  res.json({ received: true, timestamp: new Date().toISOString() });
});

// Google Health / Fitbit Wearable connection test (1:1 per user)
app.get('/api/google-health', async (req, res) => {
  try {
    const config = getUserConfig(req.user);
    const service = new UnifiedHealthService(config);
    const result = await service.testGoogleHealthConnection();
    res.json({
      provider: 'Google Health API / Fitbit Web API',
      device: 'Fitbit Air Wearable',
      ...result,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Direct Fitbit Web API connection test (1:1 per user)
app.get('/api/fitbit', async (req, res) => {
  try {
    const config = getUserConfig(req.user);
    const service = new UnifiedHealthService(config);
    const result = await service.testFitbitConnection();
    res.json({
      provider: 'Fitbit Web API (Direct)',
      device: (result.diagnostic && result.diagnostic.deviceName) || 'Fitbit Air Wearable',
      ...result,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Direct Fitbit Web API disconnect (strictly for req.user)
app.post('/api/fitbit/disconnect', (req, res) => {
  saveUserConfig(req.user, {
    fitbitAccessToken: '',
    fitbitRefreshToken: '',
    fitbitUserId: '',
    fitbitExpiresAt: null,
  });
  res.json({ success: true });
});

// API Credentials & Settings (1:1 per user; omits all secrets, client IDs & persisted tokens)
app.get('/api/settings', (req, res) => {
  const config = getUserConfig(req.user);
  res.json({
    success: true,
    config: {
      garminApiUrl: config.garminApiUrl || 'https://apis.garmin.com',
      garminKeySaved: Boolean(config.garminApiKey),
      garminTokenSaved: Boolean(config.garminAccessToken),
      googleHealthOAuthConfigured: Boolean(config.googleHealthClientId && config.googleHealthClientSecret),
      googleHealthConnected: Boolean(config.googleHealthAccessToken || config.googleHealthRefreshToken),
      fitbitOAuthConfigured: Boolean(config.fitbitClientId && config.fitbitClientSecret),
      fitbitTokenSaved: Boolean(config.fitbitAccessToken || config.fitbitRefreshToken),
      stravaOAuthConfigured: Boolean(config.stravaClientId && config.stravaClientSecret),
      stravaConnected: Boolean(config.stravaTokens),
      aiConfigured: Boolean(config.geminiApiKey || config.openaiApiKey),
      aiProvider: config.geminiApiKey ? 'Gemini AI' : config.openaiApiKey ? 'OpenAI' : 'Local NLP AI Engine',
    },
  });
});

// ============================================================
// CROSS-SOURCE WORKOUT DEDUPLICATION (GARMIN <-> STRAVA)
// ============================================================
app.post('/api/workouts/dedup', (req, res) => {
  try {
    const sessions = (req.body && req.body.sessions) || [];
    const result = deduplicateSessions(sessions);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================
// AI EXERCISE EXTRACTION, TRENDS & LOGS
// ============================================================
app.get('/api/exercises', (req, res) => {
  const cfg = getUserConfig(req.user);
  const store = loadUserExerciseStore(req.user);
  const recoveryScore = req.query.recovery !== undefined ? Number(req.query.recovery) : null;
  const analytics = buildExerciseAnalytics(store, Number.isFinite(recoveryScore) ? recoveryScore : null);
  const aiProvider = cfg.geminiApiKey ? 'Gemini AI' : cfg.openaiApiKey ? 'OpenAI' : 'Local NLP AI Engine';
  res.json({
    success: true,
    ...analytics,
    aiProvider,
    aiConfigured: Boolean(cfg.geminiApiKey || cfg.openaiApiKey),
    stravaConnected: Boolean(getStravaTokens(req.user)),
  });
});

app.post('/api/exercises/ai-config', (req, res) => {
  try {
    const { geminiApiKey, openaiApiKey } = req.body || {};
    const update = {};
    if (typeof geminiApiKey === 'string') update.geminiApiKey = geminiApiKey.trim();
    if (typeof openaiApiKey === 'string') update.openaiApiKey = openaiApiKey.trim();
    const saved = saveUserConfig(req.user, update);
    const aiProvider = saved.geminiApiKey ? 'Gemini AI' : saved.openaiApiKey ? 'OpenAI' : 'Local NLP AI Engine';
    res.json({ success: true, aiProvider, aiConfigured: Boolean(saved.geminiApiKey || saved.openaiApiKey) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/exercises/extract', async (req, res) => {
  const cfg = getUserConfig(req.user);
  const store = loadUserExerciseStore(req.user);
  const perPage = Math.min(50, Math.max(5, Number((req.body && req.body.perPage) || 30)));
  const recoveryScore = req.body && typeof req.body.recoveryScore === 'number' ? req.body.recoveryScore : null;

  const warnings = [];
  let scannedActivities = 0;
  let descriptionsFound = 0;
  let addedLogs = 0;
  let usedEngine = cfg.geminiApiKey ? 'Gemini AI' : cfg.openaiApiKey ? 'OpenAI' : 'Local NLP AI Engine';
  let missingStravaScope = false;

  const existingKeys = new Set(
    store.logs.map((l) => `${l.workoutId || ''}|${l.exerciseName}|${l.date}|${l.rawLine || ''}`)
  );

  // 1. Fetch Strava activity descriptions strictly for req.user
  const stravaTokens = getStravaTokens(req.user);
  if (stravaTokens) {
    try {
      const token = await getValidAccessToken(req.user);
      const actRes = await fetch(`https://www.strava.com/api/v3/athlete/activities?per_page=${perPage}`, {
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!actRes.ok) {
        const errJson = await actRes.json().catch(() => null);
        const missingScope =
          errJson && Array.isArray(errJson.errors) && errJson.errors.some((e) => e.field === 'activity:read_permission');
        if (missingScope) {
          missingStravaScope = true;
          warnings.push(
            'Strava token is missing activity:read_all scope. Add your numeric Strava Client ID in Strava Sync and click "Connect with Strava" to read workout descriptions.'
          );
        } else {
          warnings.push(`Strava API returned HTTP ${actRes.status}.`);
        }
      } else {
        const activities = await actRes.json();
        scannedActivities += activities.length;

        let detailFetches = 0;
        for (const act of activities) {
          const actId = String(act.id);
          let desc = null;
          if (store.stravaDetailsCache[actId] && store.stravaDetailsCache[actId].description !== undefined) {
            desc = store.stravaDetailsCache[actId].description;
          } else if (detailFetches < 25) {
            try {
              const detRes = await fetch(
                `https://www.strava.com/api/v3/activities/${actId}?include_all_efforts=false`,
                {
                  signal: AbortSignal.timeout(8000),
                  headers: { Authorization: `Bearer ${token}` },
                }
              );
              if (detRes.ok) {
                const det = await detRes.json();
                desc = det.description || '';
                store.stravaDetailsCache[actId] = {
                  description: desc,
                  title: det.name || act.name,
                  fetchedAt: new Date().toISOString(),
                };
                detailFetches++;
              }
            } catch (_) {}
          }

          if (desc && desc.trim()) {
            descriptionsFound++;
            const { exercises, engine } = await extractExercisesFromText(desc, cfg);
            usedEngine = engine;
            const dateStr = String(act.start_date_local || act.start_date || '').slice(0, 10);
            for (const ex of exercises) {
              const key = `${actId}|${ex.exerciseName}|${dateStr}|${ex.rawLine || ''}`;
              if (existingKeys.has(key)) continue;
              existingKeys.add(key);
              store.logs.push({
                id: `ex-${actId}-${store.logs.length + 1}-${Date.now()}`,
                workoutId: actId,
                source: 'Strava',
                date: dateStr,
                workoutTitle: act.name || 'Strava Workout',
                ...ex,
                e1rm: computeE1RM(ex.weight, ex.reps),
                engine,
              });
              addedLogs++;
            }
          }
        }
      }
    } catch (err) {
      warnings.push(`Strava fetch error: ${err.message}`);
    }
  } else {
    warnings.push('Strava is not connected yet.');
  }

  store.lastExtractedAt = new Date().toISOString();
  store.lastEngine = usedEngine;
  saveUserExerciseStore(req.user, store);

  const analytics = buildExerciseAnalytics(store, recoveryScore);
  res.json({
    success: true,
    scannedActivities,
    descriptionsFound,
    addedLogs,
    missingStravaScope,
    warnings,
    aiProvider: usedEngine,
    ...analytics,
  });
});

app.post('/api/exercises/analyze-text', async (req, res) => {
  try {
    const { text, date, title, source, save = true, recoveryScore = null } = req.body || {};
    if (!text || !String(text).trim()) {
      return res.status(400).json({ success: false, error: 'Please paste a workout description to analyze.' });
    }
    const cfg = getUserConfig(req.user);
    const { exercises, engine } = await extractExercisesFromText(text, cfg);
    const store = loadUserExerciseStore(req.user);
    const dateStr = (date && String(date).slice(0, 10)) || new Date().toISOString().slice(0, 10);
    const wTitle = (title && String(title).trim()) || 'Workout Description';
    const wSource = (source && String(source).trim()) || 'Manual';
    const wId = `manual-${Date.now()}`;

    let addedLogs = 0;
    if (save && exercises.length > 0) {
      for (const ex of exercises) {
        store.logs.push({
          id: `ex-${wId}-${store.logs.length + 1}`,
          workoutId: wId,
          source: wSource,
          date: dateStr,
          workoutTitle: wTitle,
          ...ex,
          e1rm: computeE1RM(ex.weight, ex.reps),
          engine,
        });
        addedLogs++;
      }
      store.lastExtractedAt = new Date().toISOString();
      store.lastEngine = engine;
      saveUserExerciseStore(req.user, store);
    }

    const analytics = buildExerciseAnalytics(store, typeof recoveryScore === 'number' ? recoveryScore : null);
    res.json({
      success: true,
      extracted: exercises,
      addedLogs,
      aiProvider: engine,
      ...analytics,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/exercises/logs/:id', (req, res) => {
  const store = loadUserExerciseStore(req.user);
  const before = store.logs.length;
  store.logs = store.logs.filter((l) => l.id !== req.params.id);
  saveUserExerciseStore(req.user, store);
  res.json({ success: true, deleted: before - store.logs.length, ...buildExerciseAnalytics(store) });
});

// ============================================================
// UNIFIED AI COACHING & COPILOT (1:1 per user)
// ============================================================
function enrichAIContext(body, user) {
  const store = loadUserExerciseStore(user);
  const aura = (body && body.auraSync) || null;
  const recScore = aura && aura.recovery && typeof aura.recovery.score === 'number' ? aura.recovery.score : null;
  return {
    athlete: (body && body.athlete) || {},
    auraSync: aura,
    exercises: buildExerciseAnalytics(store, recScore),
  };
}

app.post('/api/ai/briefing', async (req, res) => {
  try {
    const cfg = getUserConfig(req.user);
    const feature = (req.body && req.body.feature) || 'overview';
    const ctx = enrichAIContext(req.body, req.user);
    const briefing = await generateAIBriefing(feature, ctx, cfg);
    res.json({ success: true, ...briefing });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ai/chat', async (req, res) => {
  try {
    const cfg = getUserConfig(req.user);
    const message = (req.body && req.body.message) || '';
    if (!String(message).trim()) {
      return res.status(400).json({ success: false, error: 'Message is required' });
    }
    const ctx = enrichAIContext(req.body, req.user);
    const result = await chatWithAICoach(message, ctx, cfg);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ai/generate-plan', async (req, res) => {
  try {
    const cfg = getUserConfig(req.user);
    const ctx = enrichAIContext(req.body, req.user);
    const result = await generateAIPlan(ctx, cfg);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/ai/analyze-session', async (req, res) => {
  try {
    const cfg = getUserConfig(req.user);
    const session = req.body && req.body.session;
    if (!session) {
      return res.status(400).json({ success: false, error: 'Session is required' });
    }
    const ctx = enrichAIContext(req.body, req.user);
    const result = await analyzeSingleSession(session, ctx, cfg);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Only update non-empty secret fields on POST /api/settings so blank inputs don't wipe saved tokens
app.post('/api/settings', (req, res) => {
  try {
    const incoming = { ...(req.body || {}) };
    ['fitbitClientSecret', 'fitbitAccessToken', 'googleHealthClientSecret', 'garminApiKey', 'garminAccessToken'].forEach((k) => {
      if (incoming[k] === '' || incoming[k] === undefined || incoming[k] === null) delete incoming[k];
    });
    const updated = saveUserConfig(req.user, incoming);
    res.json({
      success: true,
      message: 'Garmin settings saved successfully',
      config: {
        garminApiUrl: updated.garminApiUrl || 'https://apis.garmin.com',
        garminKeySaved: Boolean(updated.garminApiKey),
        garminTokenSaved: Boolean(updated.garminAccessToken),
        googleHealthOAuthConfigured: Boolean(updated.googleHealthClientId && updated.googleHealthClientSecret),
        googleHealthConnected: Boolean(updated.googleHealthAccessToken || updated.googleHealthRefreshToken),
        fitbitOAuthConfigured: Boolean(updated.fitbitClientId && updated.fitbitClientSecret),
        fitbitTokenSaved: Boolean(updated.fitbitAccessToken || updated.fitbitRefreshToken),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Direct Fitbit Web API OAuth 2.0 + PKCE S256 (excludes weight/scale scope)
app.get('/api/auth/fitbit', (req, res) => {
  const config = getUserConfig(req.user);
  const clientId = (config.fitbitClientId || '').trim();
  if (!clientId || !(config.fitbitClientSecret || '').trim()) {
    return res.redirect('/?view=aurasync&fitbit_error=missing_fitbit_credentials');
  }

  const host = req.headers.host || `localhost:${PORT}`;
  const protocol = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
  const defaultRedirect = `${protocol}://${host}/api/auth/fitbit/callback`;
  const redirectUri = (config.fitbitRedirectUri || defaultRedirect).trim();

  const sid = getSessionId(req, res);
  const state = crypto.randomBytes(16).toString('hex');
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  sessions.get(sid).fitbitOAuth = { state, codeVerifier, redirectUri };

  const authUrl = new URL('https://www.fitbit.com/oauth2/authorize');
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  // Strictly wearable + sleep scopes — NO weight / scale scope
  authUrl.searchParams.set('scope', 'activity heartrate oxygen_saturation respiratory_rate sleep settings profile');
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  res.redirect(authUrl.toString());
});

app.get('/api/auth/fitbit/callback', async (req, res) => {
  const { code, state, error } = req.query;
  const sid = req.cookies.apex_sid;
  const session = sid ? sessions.get(sid) : null;
  const pending = session && session.fitbitOAuth;

  if (error) return res.redirect(`/?view=aurasync&fitbit_error=${encodeURIComponent(error)}`);
  if (!code || !pending || state !== pending.state) {
    return res.redirect('/?view=aurasync&fitbit_error=invalid_oauth_state');
  }

  const config = getUserConfig(req.user);
  const basicAuth = Buffer.from(`${config.fitbitClientId}:${config.fitbitClientSecret}`).toString('base64');

  try {
    const tokenResp = await fetch('https://api.fitbit.com/oauth2/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: config.fitbitClientId,
        grant_type: 'authorization_code',
        redirect_uri: pending.redirectUri,
        code,
        code_verifier: pending.codeVerifier,
      }),
    });

    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok) {
      const msg = (tokenData.errors && tokenData.errors[0] && tokenData.errors[0].message) || `token_exchange_${tokenResp.status}`;
      console.error('Fitbit Token Exchange Error:', tokenResp.status, msg);
      return res.redirect(`/?view=aurasync&fitbit_error=${encodeURIComponent(msg)}`);
    }

    const expiresAt = Date.now() + (Number(tokenData.expires_in) || 28800) * 1000;
    if (!req.user) return res.redirect('/login?error=Please+sign+in+before+linking+Fitbit');
    saveUserConfig(req.user, {
      fitbitAccessToken: tokenData.access_token,
      fitbitRefreshToken: tokenData.refresh_token || config.fitbitRefreshToken,
      fitbitUserId: tokenData.user_id || '',
      fitbitExpiresAt: expiresAt,
      lastSyncedAt: new Date().toISOString(),
    });
    delete session.fitbitOAuth;
    res.redirect('/?view=aurasync&fitbit_connected=true');
  } catch (err) {
    console.error('Fitbit OAuth Callback Exception:', err);
    res.redirect(`/?view=aurasync&fitbit_error=${encodeURIComponent(err.message)}`);
  }
});

// Google Health OAuth2 start
app.get('/api/auth/google', (req, res) => {
  const config = getUserConfig(req.user);
  const clientId = config.googleHealthClientId;
  if (!clientId) {
    return res.status(400).json({ error: 'Google Health Client ID is not configured.' });
  }

  const host = req.headers.host || `localhost:${PORT}`;
  const protocol = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
  const defaultRedirect = `${protocol}://${host}/api/auth/google/callback`;
  const redirectUri = config.googleHealthRedirectUri || defaultRedirect;

  const scopes = [
    'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
    'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
    'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
    'https://www.googleapis.com/auth/userinfo.profile',
  ].join(' ');

  const authUrl = new URL('https://accounts.google.com/o/oauth2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', scopes);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  // CRITICAL: Must be false — Google Health API v4 rejects tokens that also carry legacy fitness.* scopes (DISALLOWED_OAUTH_SCOPES)
  authUrl.searchParams.set('include_granted_scopes', 'false');

  res.redirect(authUrl.toString());
});

// Google Health OAuth2 clean reset (revokes ONLY this user's token before v4 re-auth)
app.get('/api/auth/google/reconnect', async (req, res) => {
  const config = getUserConfig(req.user);
  const tokenToRevoke = config.googleHealthRefreshToken || config.googleHealthAccessToken;
  if (tokenToRevoke) {
    try {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tokenToRevoke)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
    } catch (_) {}
  }
  saveUserConfig(req.user, { googleHealthAccessToken: '', googleHealthRefreshToken: '' });
  res.redirect('/api/auth/google');
});

// Google OAuth2 callback — handles BOTH:
//   1. Sign in with Google (state starts with "login:", OpenID profile only)
//   2. Google Health API v4 (Fitbit Air wearable data tokens)
app.get('/api/auth/google/callback', async (req, res) => {
  const { code, error, state } = req.query;
  const config = getStoredConfig();

  const host = req.headers.host || `localhost:${PORT}`;
  const protocol = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
  const defaultRedirect = `${protocol}://${host}/api/auth/google/callback`;
  const redirectUri = config.googleHealthRedirectUri || defaultRedirect;

  const isLoginFlow = typeof state === 'string' && state.startsWith('login:');
  if (isLoginFlow) {
    const cookieState = req.cookies && req.cookies.apex_oauth_state;
    const savedState = loginOAuthStates.get(state);
    loginOAuthStates.delete(state);
    res.clearCookie('apex_oauth_state', { path: '/' });

    if (error) return res.redirect(`/login?error=${encodeURIComponent(error)}`);
    if (!code) return res.redirect('/login?error=missing_code');
    if (!savedState || cookieState !== state) {
      return res.redirect('/login?error=invalid_state');
    }
    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: config.googleHealthClientId,
          client_secret: config.googleHealthClientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok || !tokenData.access_token) {
        const msg = tokenData.error_description || tokenData.error || 'Google sign-in failed.';
        return res.redirect(`/login?error=${encodeURIComponent(msg)}`);
      }
      const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      const profile = await userRes.json();
      if (!userRes.ok || !profile || !profile.email) {
        return res.redirect('/login?error=Unable+to+fetch+Google+account+profile');
      }
      const upserted = authStore.upsertGoogleUser({
        googleSub: profile.sub,
        email: profile.email,
        name: profile.name || profile.given_name,
        picture: profile.picture,
      });
      if (!upserted.ok) {
        return res.redirect(`/login?error=${encodeURIComponent(upserted.error)}`);
      }
      const { token } = authStore.createSession(upserted.user.id, { userAgent: req.headers['user-agent'] });
      authStore.setAuthCookie(res, token, req);
      return res.redirect(savedState.returnTo || '/app');
    } catch (err) {
      console.error('Google Login Callback Exception:', err.message);
      return res.redirect(`/login?error=${encodeURIComponent(err.message)}`);
    }
  }

  // Existing Google Health API v4 (Fitbit Air) connection flow — requires signed-in session
  if (!req.user) {
    return res.redirect('/login?error=Please+sign+in+before+linking+Google+Health');
  }
  if (error) {
    return res.redirect(`/?google_error=${encodeURIComponent(error)}`);
  }
  if (!code) {
    return res.redirect('/?google_error=missing_code');
  }

  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: config.googleHealthClientId,
        client_secret: config.googleHealthClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok) {
      console.error('Google Token Exchange Error:', tokenData);
      const errMsg = tokenData.error_description || tokenData.error || 'Failed to exchange token';
      return res.redirect(`/?google_error=${encodeURIComponent(errMsg)}`);
    }

    saveUserConfig(req.user, {
      googleHealthAccessToken: tokenData.access_token,
      googleHealthRefreshToken: tokenData.refresh_token || getUserConfig(req.user).googleHealthRefreshToken,
      lastSyncedAt: new Date().toISOString(),
    });

    res.redirect('/?google_connected=true');
  } catch (err) {
    console.error('Google OAuth Callback Exception:', err);
    res.redirect(`/?google_error=${encodeURIComponent(err.message)}`);
  }
});

// ============================================================
// NUTRITION & INDIAN FOOD LOGGING API (Per-user persistent)
// ============================================================
app.get('/api/nutrition', (req, res) => {
  res.json({ success: true, ...nutritionStore.getNutritionDay(req.user.id, req.query.date) });
});

app.get('/api/nutrition/catalog', (req, res) => {
  const items = nutritionStore.getCatalog(req.user.id, req.query.q, req.query.category, req.query.diet, req.query.region);
  res.json({ success: true, count: items.length, items });
});

app.post('/api/nutrition/parse', async (req, res) => {
  try {
    const { text, mealType, date, autoSave } = req.body || {};
    const cfg = getStoredConfig();
    const parsed = await nutritionStore.parseFreeTextMeal(text, req.user.id, cfg, mealType);
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
    let day = null;
    if (autoSave) {
      const saved = nutritionStore.logFoodItems(req.user.id, {
        items: parsed.items,
        date,
        mealType: parsed.mealType,
        source: parsed.provider,
      });
      if (saved.ok) day = saved.day;
    }
    return res.json({ success: true, ...parsed, ...(day ? { day } : {}) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Scan / capture food image with AI Vision (in-memory only — image is never saved to disk)
app.post('/api/nutrition/scan-image', express.json({ limit: '12mb' }), async (req, res) => {
  try {
    const { imageBase64, mimeType, note, mealType, date, autoSave } = req.body || {};
    const cfg = getStoredConfig();
    const parsed = await nutritionStore.parseMealImage({
      imageBase64,
      mimeType,
      note,
      apiConfig: cfg,
      explicitMealType: mealType,
    });
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
    let day = null;
    if (autoSave) {
      const saved = nutritionStore.logFoodItems(req.user.id, {
        items: parsed.items,
        date,
        mealType: parsed.mealType,
        source: parsed.provider,
      });
      if (saved.ok) day = saved.day;
    }
    return res.json({ success: true, ...parsed, ...(day ? { day } : {}) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Scan / capture food image with AI Vision (in-memory only — image is never saved to disk)
app.post('/api/nutrition/scan-image', express.json({ limit: '12mb' }), async (req, res) => {
  try {
    const { imageBase64, mimeType, note, mealType, date, autoSave } = req.body || {};
    const cfg = getStoredConfig();
    const parsed = await nutritionStore.parseMealImage({
      imageBase64,
      mimeType,
      note,
      apiConfig: cfg,
      explicitMealType: mealType,
    });
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
    let day = null;
    if (autoSave) {
      const saved = nutritionStore.logFoodItems(req.user.id, {
        items: parsed.items,
        date,
        mealType: parsed.mealType,
        source: parsed.provider,
      });
      if (saved.ok) day = saved.day;
    }
    return res.json({ success: true, ...parsed, ...(day ? { day } : {}) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/nutrition/log', (req, res) => {
  const result = nutritionStore.logFoodItems(req.user.id, req.body || {});
  if (!result.ok) return res.status(400).json({ success: false, error: result.error });
  return res.status(201).json({ success: true, added: result.added, day: result.day });
});

app.delete('/api/nutrition/log/:id', (req, res) => {
  const result = nutritionStore.deleteFoodLog(req.user.id, req.params.id);
  if (!result.ok) return res.status(404).json({ success: false, error: result.error });
  return res.json({ success: true });
});

app.post('/api/nutrition/custom-food', (req, res) => {
  const result = nutritionStore.addCustomFood(req.user.id, req.body || {});
  if (!result.ok) return res.status(400).json({ success: false, error: result.error });
  return res.status(201).json({ success: true, food: result.food });
});

app.post('/api/nutrition/goals', (req, res) => {
  const result = nutritionStore.updateGoals(req.user.id, req.body || {});
  return res.json({ success: true, goals: result.goals });
});

app.post('/api/nutrition/water', (req, res) => {
  const result = nutritionStore.updateWater(req.user.id, req.body || {});
  return res.json({ success: true, ...result });
});

// Serve AuraSync compiled dashboard cleanly at /aurasync
app.get(['/aurasync', '/aurasync/'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'aurasync', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Apex Performance Lab + AuraSync Health running at http://localhost:${PORT}`);
});
