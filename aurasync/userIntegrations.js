/**
 * Strict 1:1 Per-User Integration & Data Isolation Store
 *
 * Isolates per authenticated login account (user.id):
 *   - Garmin tokens & API credentials
 *   - Google Health API v4 (Fitbit Air Wearable) OAuth tokens
 *   - Direct Fitbit Web API OAuth tokens
 *   - Strava OAuth tokens
 *   - Extracted AI Exercise logs (data/exercises_users/<userId>.json)
 *
 * Keeps app-level OAuth Client IDs/Secrets & Redirect URIs shared in data/config.json
 * (editable only by the server owner).
 *
 * One-time safe migration: existing live tokens in data/config.json and legacy
 * data/exercises_store.json are migrated ONCE to the first 'owner' account.
 * Every subsequent login account starts completely blank and connects its own devices.
 */
const fs = require('fs');
const path = require('path');
const { getStoredConfig, saveStoredConfig } = require('./configStore');

const { getDataDir } = require('./dataDir');

const DATA_DIR = getDataDir();
const INTEGRATIONS_FILE = path.join(DATA_DIR, 'user_integrations.json');
const EXERCISES_USERS_DIR = path.join(DATA_DIR, 'exercises_users');
const LEGACY_EXERCISES_FILE = path.join(DATA_DIR, 'exercises_store.json');

const USER_KEYS = [
  'garminApiKey',
  'garminConsumerKey',
  'garminConsumerSecret',
  'garminAccessToken',
  'garminApiUrl',
  'googleHealthApiKey',
  'googleHealthAccessToken',
  'googleHealthRefreshToken',
  'fitbitAccessToken',
  'fitbitRefreshToken',
  'fitbitUserId',
  'fitbitExpiresAt',
  'stravaTokens',
  'lastSyncedAt',
];

const APP_KEYS = [
  'googleHealthClientId',
  'googleHealthClientSecret',
  'googleHealthProjectId',
  'googleHealthRedirectUri',
  'fitbitClientId',
  'fitbitClientSecret',
  'fitbitRedirectUri',
  'stravaClientId',
  'stravaClientSecret',
  'stravaRedirectUri',
  'geminiApiKey',
  'openaiApiKey',
];

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function loadStore() {
  try {
    if (!fs.existsSync(INTEGRATIONS_FILE)) return { migratedOwnerId: null, users: {} };
    const parsed = JSON.parse(fs.readFileSync(INTEGRATIONS_FILE, 'utf-8'));
    if (!parsed || typeof parsed !== 'object') return { migratedOwnerId: null, users: {} };
    if (!parsed.users || typeof parsed.users !== 'object') parsed.users = {};
    return parsed;
  } catch (err) {
    console.error('userIntegrations read error:', err.message);
    return { migratedOwnerId: null, users: {} };
  }
}

function saveStore(store) {
  ensureDir(DATA_DIR);
  fs.writeFileSync(INTEGRATIONS_FILE, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

function emptyUserTokens() {
  return {
    garminApiKey: '',
    garminConsumerKey: '',
    garminConsumerSecret: '',
    garminAccessToken: '',
    garminApiUrl: 'https://apis.garmin.com',
    googleHealthApiKey: '',
    googleHealthAccessToken: '',
    googleHealthRefreshToken: '',
    fitbitAccessToken: '',
    fitbitRefreshToken: '',
    fitbitUserId: '',
    fitbitExpiresAt: null,
    stravaTokens: null,
    lastSyncedAt: null,
  };
}

function ensureUserBucket(userId, userRole) {
  const store = loadStore();
  let dirty = false;

  // One-time migration of legacy single-tenant live tokens -> FIRST owner account ONLY
  if (!store.migratedOwnerId && userRole === 'owner' && userId) {
    const legacy = getStoredConfig();
    const migrated = emptyUserTokens();
    for (const k of USER_KEYS) {
      if (legacy[k] !== undefined && legacy[k] !== null && legacy[k] !== '') {
        migrated[k] = legacy[k];
      }
    }
    store.users[userId] = migrated;
    store.migratedOwnerId = userId;
    dirty = true;
  }

  if (!store.users[userId]) {
    store.users[userId] = emptyUserTokens();
    dirty = true;
  }
  if (dirty) saveStore(store);
  return { store, bucket: store.users[userId] };
}

/**
 * Returns merged config for a specific authenticated user:
 *   - Shared app-level OAuth client credentials & AI keys (from data/config.json / env)
 *   - Strictly isolated 1:1 device tokens for `user.id` (from data/user_integrations.json)
 */
function getUserConfig(user) {
  const base = getStoredConfig();
  const appConfig = {
    googleHealthClientId: base.googleHealthClientId,
    googleHealthClientSecret: base.googleHealthClientSecret,
    googleHealthProjectId: base.googleHealthProjectId,
    googleHealthRedirectUri: base.googleHealthRedirectUri,
    fitbitClientId: base.fitbitClientId,
    fitbitClientSecret: base.fitbitClientSecret,
    fitbitRedirectUri: base.fitbitRedirectUri,
    stravaClientId: base.stravaClientId,
    stravaClientSecret: base.stravaClientSecret,
    stravaRedirectUri: base.stravaRedirectUri,
    geminiApiKey: base.geminiApiKey,
    openaiApiKey: base.openaiApiKey,
    useMockDataFallback: false,
  };

  if (!user || !user.id) {
    return { ...appConfig, ...emptyUserTokens() };
  }
  const { bucket } = ensureUserBucket(user.id, user.role);
  return { ...appConfig, ...emptyUserTokens(), ...bucket };
}

/**
 * Saves updates strictly scoped to `user.id`.
 * Shared app-level credentials (OAuth Client ID/Secret, AI keys) are only updated by 'owner'.
 */
function saveUserConfig(user, incoming = {}) {
  if (!user || !user.id) return getUserConfig(null);
  const { store, bucket } = ensureUserBucket(user.id, user.role);
  const userPatch = {};
  const appPatch = {};

  for (const [k, v] of Object.entries(incoming || {})) {
    if (USER_KEYS.includes(k)) {
      userPatch[k] = v;
    } else if (APP_KEYS.includes(k) && user.role === 'owner') {
      appPatch[k] = v;
    }
  }

  store.users[user.id] = {
    ...bucket,
    ...userPatch,
    lastSyncedAt: userPatch.lastSyncedAt || new Date().toISOString(),
  };
  saveStore(store);

  if (Object.keys(appPatch).length > 0) {
    saveStoredConfig(appPatch);
  }
  return getUserConfig(user);
}

function safeUserFilePart(userId) {
  return String(userId || 'anon').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getExerciseFilePath(userId) {
  return path.join(EXERCISES_USERS_DIR, `${safeUserFilePart(userId)}.json`);
}

function emptyExerciseStore() {
  return {
    stravaDetailsCache: {},
    logs: [],
    lastExtractedAt: null,
    lastEngine: 'Local NLP AI Engine',
  };
}

function loadUserExerciseStore(user) {
  if (!user || !user.id) {
    return emptyExerciseStore();
  }
  ensureDir(EXERCISES_USERS_DIR);
  const filePath = getExerciseFilePath(user.id);

  // One-time migration of legacy exercises_store.json -> owner account ONLY
  if (!fs.existsSync(filePath) && user.role === 'owner' && fs.existsSync(LEGACY_EXERCISES_FILE)) {
    try {
      const legacyRaw = fs.readFileSync(LEGACY_EXERCISES_FILE, 'utf-8');
      fs.writeFileSync(filePath, legacyRaw, { encoding: 'utf-8', mode: 0o600 });
    } catch (_) {}
  }

  if (!fs.existsSync(filePath)) {
    return emptyExerciseStore();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return {
      stravaDetailsCache: parsed.stravaDetailsCache && typeof parsed.stravaDetailsCache === 'object' ? parsed.stravaDetailsCache : {},
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      lastExtractedAt: parsed.lastExtractedAt || null,
      lastEngine: parsed.lastEngine || 'Local NLP AI Engine',
    };
  } catch (err) {
    console.error('userExerciseStore read error:', err.message);
    return emptyExerciseStore();
  }
}

function saveUserExerciseStore(user, storeObj) {
  if (!user || !user.id) return;
  ensureDir(EXERCISES_USERS_DIR);
  const filePath = getExerciseFilePath(user.id);
  fs.writeFileSync(filePath, JSON.stringify(storeObj, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

module.exports = {
  getUserConfig,
  saveUserConfig,
  loadUserExerciseStore,
  saveUserExerciseStore,
  USER_KEYS,
  APP_KEYS,
};
