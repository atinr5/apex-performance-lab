const fs = require('fs');
const path = require('path');

const { getDataDir } = require('./dataDir');

const DATA_DIR = getDataDir();
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

function getStoredConfig() {
  let fileConfig = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const content = fs.readFileSync(CONFIG_FILE, 'utf-8');
      fileConfig = JSON.parse(content);
    }
  } catch (err) {
    console.error('Error reading AuraSync config file:', err);
  }

  const port = process.env.PORT || 3000;

  return {
    garminApiKey: fileConfig.garminApiKey || process.env.GARMIN_API_KEY || '',
    garminConsumerKey: fileConfig.garminConsumerKey || process.env.GARMIN_CONSUMER_KEY || '',
    garminConsumerSecret: fileConfig.garminConsumerSecret || process.env.GARMIN_CONSUMER_SECRET || '',
    garminAccessToken: fileConfig.garminAccessToken || process.env.GARMIN_ACCESS_TOKEN || '',
    garminApiUrl: fileConfig.garminApiUrl || process.env.GARMIN_API_BASE_URL || 'https://apis.garmin.com',
    googleHealthApiKey: fileConfig.googleHealthApiKey || process.env.GOOGLE_HEALTH_API_KEY || '',
    googleHealthClientId: fileConfig.googleHealthClientId || process.env.GOOGLE_HEALTH_CLIENT_ID || '',
    googleHealthClientSecret: fileConfig.googleHealthClientSecret || process.env.GOOGLE_HEALTH_CLIENT_SECRET || '',
    googleHealthRefreshToken: fileConfig.googleHealthRefreshToken || process.env.GOOGLE_HEALTH_REFRESH_TOKEN || '',
    googleHealthAccessToken: fileConfig.googleHealthAccessToken || process.env.GOOGLE_HEALTH_ACCESS_TOKEN || '',
    googleHealthProjectId: fileConfig.googleHealthProjectId || process.env.GOOGLE_HEALTH_PROJECT_ID || 'poetic-airport-250713',
    googleHealthRedirectUri:
      fileConfig.googleHealthRedirectUri ||
      process.env.GOOGLE_HEALTH_REDIRECT_URI ||
      `http://localhost:${port}/api/auth/google/callback`,
    fitbitAccessToken: fileConfig.fitbitAccessToken || process.env.FITBIT_ACCESS_TOKEN || '',
    fitbitRefreshToken: fileConfig.fitbitRefreshToken || process.env.FITBIT_REFRESH_TOKEN || '',
    fitbitClientId: fileConfig.fitbitClientId || process.env.FITBIT_CLIENT_ID || '',
    fitbitClientSecret: fileConfig.fitbitClientSecret || process.env.FITBIT_CLIENT_SECRET || '',
    fitbitRedirectUri:
      fileConfig.fitbitRedirectUri ||
      process.env.FITBIT_REDIRECT_URI ||
      `http://localhost:${port}/api/auth/fitbit/callback`,
    fitbitUserId: fileConfig.fitbitUserId || '',
    fitbitExpiresAt: fileConfig.fitbitExpiresAt || null,
    geminiApiKey: process.env.GEMINI_API_KEY || fileConfig.geminiApiKey || '',
    openaiApiKey: process.env.OPENAI_API_KEY || fileConfig.openaiApiKey || '',
    stravaClientId: process.env.STRAVA_CLIENT_ID || fileConfig.stravaClientId || '',
    stravaClientSecret: process.env.STRAVA_CLIENT_SECRET || fileConfig.stravaClientSecret || '',
    stravaRedirectUri:
      process.env.STRAVA_REDIRECT_URI ||
      fileConfig.stravaRedirectUri ||
      `http://localhost:${port}/auth/strava/callback`,
    stravaTokens: fileConfig.stravaTokens || null,
    useMockDataFallback: false,
    lastSyncedAt: fileConfig.lastSyncedAt || new Date().toISOString(),
  };
}

function saveStoredConfig(newConfig) {
  const current = getStoredConfig();
  const merged = { ...current, ...newConfig, lastSyncedAt: new Date().toISOString() };
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error saving AuraSync config file:', err);
  }
  return merged;
}

module.exports = { getStoredConfig, saveStoredConfig };
