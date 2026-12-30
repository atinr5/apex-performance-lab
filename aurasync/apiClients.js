const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const {
  calculateRecoveryScore,
  calculateDayStrain,
  calculateOptimalStrainTarget,
} = require('./whoopCalculators');
const { saveStoredConfig } = require('./configStore');
const { getDataDir } = require('./dataDir');
const { GARMIN_PRODUCT_MAP } = require('./garminProducts');
const { buildDualAnalytics } = require('./dualAnalytics');
const { buildBiomechanicsAnalytics } = require('./biomechanicsAnalytics');

// Per-API-key Garmin JWT cache (persisted to disk + in-flight dedup + 429 cooldown)
// Garmin Personal API strictly limits token exchanges to 5 per rolling window (~24h).
const GARMIN_TOKEN_CACHE_FILE = path.join(getDataDir(), 'garmin_token_cache.json');
const garminTokenInFlight = new Map(); // keyHash -> Promise<string>
const garminModelByKey = new Map(); // keyHash -> model string
let garminTokenCacheLoaded = false;
let garminTokenCache = {}; // keyHash -> { token?, expiresAt?, retryUntil? }

function hashGarminKey(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 16);
}

function cleanGarminApiKey(raw) {
  return String(raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

function parseJwtExpMs(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    return payload && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch (_) {
    return null;
  }
}

function loadGarminTokenCache() {
  if (garminTokenCacheLoaded) return garminTokenCache;
  garminTokenCacheLoaded = true;
  try {
    if (fs.existsSync(GARMIN_TOKEN_CACHE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(GARMIN_TOKEN_CACHE_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') garminTokenCache = parsed;
    }
  } catch (_) {
    garminTokenCache = {};
  }
  return garminTokenCache;
}

function saveGarminTokenCache() {
  try {
    const dir = path.dirname(GARMIN_TOKEN_CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(GARMIN_TOKEN_CACHE_FILE, JSON.stringify(garminTokenCache, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch (err) {
    console.warn('Could not persist Garmin token cache:', err.message);
  }
}

function formatCooldown(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

class UnifiedHealthService {
  constructor(config) {
    this.config = config;
  }

  updateConfig(newConfig) {
    this.config = { ...this.config, ...newConfig };
  }

  async getGarminAccessToken() {
    const now = Date.now();

    // 1. Honor a directly supplied unexpired JWT (e.g. GARMIN_ACCESS_TOKEN / GARMIN_JWT_TOKEN)
    const directJwt = cleanGarminApiKey(process.env.GARMIN_JWT_TOKEN || this.config.garminAccessToken);
    if (directJwt) {
      const expMs = parseJwtExpMs(directJwt);
      if (expMs && expMs > now + 60000) {
        return directJwt;
      }
    }

    const apiKey = cleanGarminApiKey(this.config.garminApiKey);
    if (!apiKey) {
      throw new Error('Garmin API Key is missing.');
    }

    const keyHash = hashGarminKey(apiKey);
    const cache = loadGarminTokenCache();
    const entry = cache[keyHash];

    // 2. Reuse valid cached JWT (persists across restarts when DATA_DIR is durable)
    if (entry && entry.token && entry.expiresAt > now + 60000) {
      return entry.token;
    }

    // 3. Respect Garmin 429 cooldown instead of hammering the token endpoint
    if (entry && entry.retryUntil && entry.retryUntil > now) {
      throw new Error(
        `Garmin Personal API token limit reached (5/day). Cooldown expires in ${formatCooldown(entry.retryUntil - now)}.`
      );
    }

    // 4. Coalesce concurrent requests so simultaneous /api/sync calls burn only 1 token
    if (garminTokenInFlight.has(keyHash)) {
      return garminTokenInFlight.get(keyHash);
    }

    const promise = (async () => {
      const tokenUrl =
        'https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token';
      const resp = await fetch(tokenUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `ApiKey ${apiKey}`,
          Accept: 'text/plain, application/json',
        },
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        if (resp.status === 429) {
          let retrySec = 3600;
          try {
            const j = JSON.parse(errText);
            if (j && Number.isFinite(Number(j.retryInSeconds)) && Number(j.retryInSeconds) > 0) {
              retrySec = Number(j.retryInSeconds);
            }
          } catch (_) {}
          cache[keyHash] = { ...(cache[keyHash] || {}), retryUntil: Date.now() + retrySec * 1000 };
          saveGarminTokenCache();
          throw new Error(
            `Garmin Personal API token limit reached (HTTP 429, 5 tokens/day). Retry in ${formatCooldown(retrySec * 1000)}.`
          );
        }
        if (resp.status === 401) {
          throw new Error(
            'Garmin Personal API Key rejected (HTTP 401). Verify GARMIN_API_KEY matches your Garmin Personal API Key (not an Access Token) with no extra quotes or spaces.'
          );
        }
        throw new Error(`Garmin Personal API Token Error (HTTP ${resp.status}): ${errText.slice(0, 300)}`);
      }

      const jwtToken = (await resp.text()).trim();
      const expiresAt = parseJwtExpMs(jwtToken) || (Date.now() + 23 * 3600 * 1000);
      cache[keyHash] = { token: jwtToken, expiresAt, retryUntil: 0 };
      saveGarminTokenCache();
      return jwtToken;
    })();

    garminTokenInFlight.set(keyHash, promise);
    try {
      return await promise;
    } finally {
      garminTokenInFlight.delete(keyHash);
    }
  }

  async detectGarminModel(token, activityId) {
    const modelKey = hashGarminKey(cleanGarminApiKey(this.config.garminApiKey) || token);
    if (garminModelByKey.has(modelKey)) return garminModelByKey.get(modelKey);
    if (!activityId) return null;

    try {
      const fitUrl = `https://personal.connectapi.garmin.com/download-service/files/activity/${activityId}`;
      const resp = await fetch(fitUrl, {
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}` },
      });

      if (resp.ok) {
        const buf = Buffer.from(await resp.arrayBuffer());
        let fitBuf = buf;

        if (buf.length > 30 && buf.readUInt32LE(0) === 0x04034b50) {
          try {
            const method = buf.readUInt16LE(8);
            const fnLen = buf.readUInt16LE(26);
            const extraLen = buf.readUInt16LE(28);
            const compData = buf.subarray(30 + fnLen + extraLen);
            fitBuf = method === 8 ? zlib.inflateRawSync(compData) : compData;
          } catch (zipErr) {
            console.error('Error decompressing Garmin FIT zip:', zipErr);
          }
        }

        for (let i = 0; i < Math.min(fitBuf.length - 4, 4000); i++) {
          if (fitBuf[i] === 0x01 && fitBuf[i + 1] === 0x00) {
            const pid = fitBuf.readUInt16LE(i + 2);
            if (GARMIN_PRODUCT_MAP[pid]) {
              garminModelByKey.set(modelKey, GARMIN_PRODUCT_MAP[pid]);
              return GARMIN_PRODUCT_MAP[pid];
            }
          }
        }
      }
    } catch (e) {
      console.error('Error detecting Garmin device model:', e);
    }

    return null;
  }

  async getGoogleAccessToken() {
    if (this.config.googleHealthAccessToken) {
      return this.config.googleHealthAccessToken;
    }
    return this.refreshGoogleAccessToken();
  }

  async refreshGoogleAccessToken() {
    if (
      !this.config.googleHealthRefreshToken ||
      !this.config.googleHealthClientId ||
      !this.config.googleHealthClientSecret
    ) {
      return null;
    }
    try {
      const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.config.googleHealthClientId,
          client_secret: this.config.googleHealthClientSecret,
          refresh_token: this.config.googleHealthRefreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (resp.ok) {
        const json = await resp.json();
        this.config.googleHealthAccessToken = json.access_token;
        saveStoredConfig({ googleHealthAccessToken: json.access_token });
        return json.access_token;
      }
    } catch (e) {
      console.error('Error refreshing Google token:', e);
    }
    return null;
  }

  async fetchGoogleWithAutoRefresh(url, options = {}) {
    let token = await this.getGoogleAccessToken();
    if (!token) return null;

    let resp = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(8000),
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
    });

    if (resp.status === 401 && this.config.googleHealthRefreshToken) {
      token = await this.refreshGoogleAccessToken();
      if (token) {
        resp = await fetch(url, {
          ...options,
          signal: AbortSignal.timeout(8000),
          headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
        });
      }
    }
    return resp;
  }

  async testGarminConnection() {
    try {
      const token = await this.getGarminAccessToken();
      let guid = null;
      let scopes = [];
      try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf-8'));
        guid = payload.garmin_guid || null;
        scopes = payload.scope || [];
      } catch (_) {}

      const actResp = await fetch(
        'https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?limit=1',
        { signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
      );

      let recentActivity = null;
      let detectedModel = null;
      let athleteName = null;

      if (actResp.ok) {
        const acts = await actResp.json();
        if (Array.isArray(acts) && acts.length > 0) {
          recentActivity = `${acts[0].activityName} (${acts[0].startTimeLocal})`;
          athleteName = acts[0].ownerFullName || null;
          detectedModel = await this.detectGarminModel(token, acts[0].activityId);
        }
      }

      return {
        success: true,
        reachable: true,
        httpStatus: 200,
        message: `Garmin Personal API connected${detectedModel ? ` (${detectedModel})` : ''}.`,
        diagnostic: {
          gatewayReachable: true,
          tokenLength: token.length,
          garminGuid: guid,
          detectedModel: detectedModel || 'Garmin Device',
          athleteName,
          recentActivity,
          scopes,
        },
      };
    } catch (err) {
      return {
        success: false,
        reachable: false,
        message: `Garmin Connection Error: ${err.message}`,
        diagnostic: { gatewayReachable: false, tokenLength: 0 },
      };
    }
  }

  async testGoogleHealthConnection() {
    const projectId = this.config.googleHealthProjectId || 'poetic-airport-250713';
    const enableApiUrl = `https://console.cloud.google.com/apis/library/health.googleapis.com?project=${projectId}`;
    const googleToken = await this.getGoogleAccessToken();
    if (googleToken) {
      try {
        const resp = await this.fetchGoogleWithAutoRefresh(
          'https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints?pageSize=1'
        );

        if (resp && resp.ok) {
          const json = await resp.json().catch(() => ({}));
          const count = Array.isArray(json.dataPoints) ? json.dataPoints.length : 0;
          return {
            success: true,
            reachable: true,
            httpStatus: 200,
            message: `Connected to Google Health API v4 (Fitbit Air live cloud${count > 0 ? ' · sleep synced' : ''}).`,
            diagnostic: {
              apiVersion: 'v4',
              endpoint: 'health.googleapis.com/v4',
              sleepPointsSampled: count,
            },
          };
        } else if (resp && resp.status === 401) {
          return {
            success: false,
            reachable: true,
            httpStatus: 401,
            message: 'Google Health token expired or revoked. Click "Sign in Google" to reconnect.',
          };
        } else if (resp && resp.status === 403) {
          const errBody = await resp.json().catch(() => ({}));
          const errObj = errBody.error || {};
          const errMsg = errObj.message || '';
          const details = Array.isArray(errObj.details) ? errObj.details : [];
          const reason = (details[0] && details[0].reason) || '';
          const needsScopes =
            reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' ||
            reason === 'DISALLOWED_OAUTH_SCOPES' ||
            errMsg.toLowerCase().includes('insufficient authentication scopes') ||
            errMsg.toLowerCase().includes('disallowed oauth scope');
          const isApiDisabled =
            reason === 'SERVICE_DISABLED' || errMsg.toLowerCase().includes('has not been used') || errMsg.toLowerCase().includes('disabled');

          return {
            success: false,
            reachable: true,
            httpStatus: 403,
            needsV4Scopes: needsScopes,
            apiDisabled: isApiDisabled,
            message: reason === 'DISALLOWED_OAUTH_SCOPES'
              ? 'Your Google token still contains legacy Google Fit scopes alongside v4 scopes. Click "Reconnect Clean Google Health v4" once to revoke legacy Fit scopes and issue a clean v4 token.'
              : needsScopes
              ? 'Google token uses legacy Google Fit scopes. Click "Sign in Google" once to grant the new Google Health API v4 scopes for Fitbit Air.'
              : isApiDisabled
              ? 'Google Health API (health.googleapis.com) is disabled in your Google Cloud Project. Enable it with 1 click.'
              : `Google Health API v4 Permission Denied: ${errMsg}`,
            diagnostic: { enableApiUrl, reason, rawError: errMsg, metadata: details[0] && details[0].metadata },
          };
        } else if (resp) {
          const errText = await resp.text().catch(() => '');
          return {
            success: false,
            reachable: true,
            httpStatus: resp.status,
            message: `Google Health API v4 returned HTTP ${resp.status}: ${errText.slice(0, 200)}`,
          };
        }
      } catch (err) {
        return {
          success: false,
          reachable: false,
          message: `Google Health API v4 request failed: ${err.message}`,
        };
      }
    }

    if (this.config.googleHealthClientId && this.config.googleHealthClientSecret) {
      return {
        success: false,
        reachable: true,
        message: 'Google OAuth configured — click "Sign in Google" to authorize Google Health API v4 (Fitbit Air).',
        diagnostic: {
          clientId: this.config.googleHealthClientId.slice(0, 24) + '...',
          readyForAuth: true,
          enableApiUrl,
        },
      };
    }

    return {
      success: false,
      reachable: false,
      message: 'Google Health not connected.',
    };
  }

  async fetchGoogleHealthV4SleepHistory(targetDateStr) {
    try {
      const resp = await this.fetchGoogleWithAutoRefresh(
        'https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints?pageSize=20'
      );
      if (!resp || !resp.ok) return { latest: null, history: [], deviceName: null };

      const json = await resp.json().catch(() => ({}));
      const pts = Array.isArray(json.dataPoints) ? json.dataPoints : [];
      if (pts.length === 0) return { latest: null, history: [], deviceName: null };

      let detectedDeviceName = null;
      const fmtClock = (iso) => {
        if (!iso) return null;
        try {
          return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch (_) {
          return String(iso).slice(11, 16) || null;
        }
      };

      const mapped = pts
        .map((dp) => {
          const sleep = dp.sleep || dp;
          if (!sleep || (!sleep.interval && !sleep.summary && !sleep.stages)) return null;
          if (!detectedDeviceName && dp.dataSource && dp.dataSource.device && dp.dataSource.device.displayName) {
            detectedDeviceName = dp.dataSource.device.displayName;
          }
          const sum = sleep.summary || {};
          let deepMin = 0;
          let remMin = 0;
          let lightMin = 0;
          let awakeMin = Number(sum.minutesAwake || 0);
          let awakeCount = 0;

          if (Array.isArray(sum.stagesSummary) && sum.stagesSummary.length > 0) {
            for (const ss of sum.stagesSummary) {
              const t = String(ss.type || '').toUpperCase();
              const mins = Number(ss.minutes || 0);
              const cnt = Number(ss.count || 0);
              if (t === 'DEEP') deepMin += mins;
              else if (t === 'REM') remMin += mins;
              else if (t === 'LIGHT' || t === 'ASLEEP') lightMin += mins;
              else if (t === 'AWAKE' || t === 'RESTLESS') { awakeMin = Math.max(awakeMin, mins); awakeCount += cnt; }
            }
          } else if (Array.isArray(sleep.stages)) {
            for (const st of sleep.stages) {
              const mins = st.startTime && st.endTime
                ? Math.max(0, Math.round((new Date(st.endTime).getTime() - new Date(st.startTime).getTime()) / 60000))
                : 0;
              const t = String(st.type || st.stage || '').toUpperCase();
              if (t.includes('DEEP')) deepMin += mins;
              else if (t.includes('REM')) remMin += mins;
              else if (t.includes('LIGHT') || t.includes('ASLEEP')) lightMin += mins;
              else if (t.includes('AWAKE') || t.includes('RESTLESS')) { awakeMin += mins; awakeCount += 1; }
            }
          }

          const totalMin = deepMin + remMin + lightMin + awakeMin;
          const asleepMin = Number(sum.minutesAsleep || 0) || (deepMin + remMin + lightMin);
          const totalPeriodMin = Number(sum.minutesInSleepPeriod || 0) || totalMin;
          const hoursSlept = Number((asleepMin / 60).toFixed(1));
          const efficiency = totalPeriodMin > 0 ? Math.round((asleepMin / totalPeriodMin) * 100) : null;
          const restorativePct = asleepMin > 0 ? Math.round(((deepMin + remMin) / asleepMin) * 100) : null;
          const latencyMin = sum.minutesToFallAsleep !== undefined ? Number(sum.minutesToFallAsleep) : null;

          // Compute local wake date using endUtcOffset when provided
          const endIso = (sleep.interval && sleep.interval.endTime) || '';
          let dateStr = endIso ? String(endIso).slice(0, 10) : null;
          if (endIso && sleep.interval.endUtcOffset) {
            const offSec = parseInt(String(sleep.interval.endUtcOffset), 10);
            if (!Number.isNaN(offSec)) {
              const localMs = new Date(endIso).getTime() + offSec * 1000;
              dateStr = new Date(localMs).toISOString().slice(0, 10);
            }
          }

          return {
            performanceScore: efficiency !== null ? Math.min(100, Math.round(efficiency * 0.5 + (hoursSlept / 8.0) * 50)) : null,
            hoursSlept,
            hoursNeeded: 8.0,
            totalPeriodMinutes: totalPeriodMin,
            efficiencyPercent: efficiency,
            sleepDebtMinutes: Math.max(0, Math.round((8.0 - hoursSlept) * 60)),
            latencyMinutes: latencyMin,
            restorativeSleepPercent: restorativePct,
            awakeCount: awakeCount || (Array.isArray(sleep.shortAwakenings) ? sleep.shortAwakenings.length : null),
            stages: totalMin > 0 ? [
              { stage: 'Deep (SWS)', durationMinutes: deepMin, percentage: Math.round((deepMin / totalMin) * 100), color: '#3B82F6' },
              { stage: 'REM', durationMinutes: remMin, percentage: Math.round((remMin / totalMin) * 100), color: '#8B5CF6' },
              { stage: 'Light', durationMinutes: lightMin, percentage: Math.round((lightMin / totalMin) * 100), color: '#06B6D4' },
              { stage: 'Awake', durationMinutes: awakeMin, percentage: Math.round((awakeMin / totalMin) * 100), color: '#64748B' },
            ] : [],
            startTimeIso: sleep.interval && sleep.interval.startTime,
            endTimeIso: endIso,
            bedtime: fmtClock(sleep.interval && sleep.interval.startTime),
            wakeTime: fmtClock(endIso),
            isMainSleep: !(sleep.metadata && sleep.metadata.mainSleep === false),
            date: dateStr,
            source: 'google_health_v4',
          };
        })
        .filter(Boolean);

      mapped.sort((a, b) => String(b.endTimeIso || '').localeCompare(String(a.endTimeIso || '')));
      const mainHistory = mapped.filter((s) => s.isMainSleep);
      const historyPool = mainHistory.length > 0 ? mainHistory : mapped;
      const latest =
        historyPool.find((s) => s.date === targetDateStr) ||
        historyPool[0] ||
        null;

      return { latest, history: historyPool, deviceName: detectedDeviceName };
    } catch (e) {
      console.error('Error fetching Google Health API v4 sleep history:', e);
    }
    return { latest: null, history: [], deviceName: null };
  }

  async fetchGoogleHealthV4BiometricsHistory(targetDateStr) {
    const num = (v) => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v))) return Number(v);
      return null;
    };
    const dateKey = (d) =>
      typeof d === 'string'
        ? d.slice(0, 10)
        : d && d.year
        ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
        : null;

    const listType = async (dataType, camelKey) => {
      try {
        const resp = await this.fetchGoogleWithAutoRefresh(
          `https://health.googleapis.com/v4/users/me/dataTypes/${dataType}/dataPoints?pageSize=20`
        );
        if (!resp || !resp.ok) return [];
        const json = await resp.json().catch(() => ({}));
        const pts = Array.isArray(json.dataPoints) ? json.dataPoints : [];
        return pts.map((dp) => ({ obj: dp[camelKey] || dp, device: dp.dataSource && dp.dataSource.device && dp.dataSource.device.displayName })).filter((x) => x.obj);
      } catch (_) {
        return [];
      }
    };

    const [rhrPts, hrvPts, spo2Pts, brPts, tempPts, vo2Pts] = await Promise.all([
      listType('daily-resting-heart-rate', 'dailyRestingHeartRate'),
      listType('daily-heart-rate-variability', 'dailyHeartRateVariability'),
      listType('daily-oxygen-saturation', 'dailyOxygenSaturation'),
      listType('daily-respiratory-rate', 'dailyRespiratoryRate'),
      listType('daily-sleep-temperature-derivations', 'dailySleepTemperatureDerivations'),
      listType('daily-vo2-max', 'dailyVo2Max'),
    ]);

    const byDate = new Map();
    const ensure = (dt) => {
      if (!byDate.has(dt)) {
        byDate.set(dt, {
          date: dt,
          restingHeartRate: null,
          hrvRmssd: null,
          deepSleepRmssd: null,
          hrvEntropy: null,
          nonRemHr: null,
          spo2: null,
          spo2Lower: null,
          spo2Upper: null,
          spo2Stddev: null,
          breathingRate: null,
          skinTempNightlyC: null,
          skinTempBaselineC: null,
          skinTempDeltaC: null,
          skinTempStd30d: null,
          vo2Max: null,
          cardioFitnessLevel: null,
        });
      }
      return byDate.get(dt);
    };

    for (const { obj } of rhrPts) {
      const dt = dateKey(obj.date);
      if (!dt) continue;
      const v = num(obj.beatsPerMinute);
      if (v !== null) ensure(dt).restingHeartRate = Math.round(v);
    }
    for (const { obj } of hrvPts) {
      const dt = dateKey(obj.date);
      if (!dt) continue;
      const e = ensure(dt);
      const v = num(obj.averageHeartRateVariabilityMilliseconds);
      if (v !== null) e.hrvRmssd = Number(v.toFixed(1));
      const dr = num(obj.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds);
      if (dr !== null) e.deepSleepRmssd = Number(dr.toFixed(1));
      const ent = num(obj.entropy);
      if (ent !== null) e.hrvEntropy = Number(ent.toFixed(2));
      const nr = num(obj.nonRemHeartRateBeatsPerMinute);
      if (nr !== null) e.nonRemHr = Math.round(nr);
    }
    for (const { obj } of spo2Pts) {
      const dt = dateKey(obj.date);
      if (!dt) continue;
      const e = ensure(dt);
      const avgV = num(obj.averagePercentage);
      if (avgV !== null) e.spo2 = Number(avgV.toFixed(1));
      const lo = num(obj.lowerBoundPercentage);
      if (lo !== null) e.spo2Lower = Number(lo.toFixed(1));
      const hi = num(obj.upperBoundPercentage);
      if (hi !== null) e.spo2Upper = Number(hi.toFixed(1));
      const sd = num(obj.standardDeviationPercentage);
      if (sd !== null) e.spo2Stddev = Number(sd.toFixed(2));
    }
    for (const { obj } of brPts) {
      const dt = dateKey(obj.date);
      if (!dt) continue;
      const v = num(obj.breathsPerMinute);
      if (v !== null) ensure(dt).breathingRate = Number(v.toFixed(1));
    }
    for (const { obj } of tempPts) {
      const dt = dateKey(obj.date);
      if (!dt) continue;
      const e = ensure(dt);
      const night = num(obj.nightlyTemperatureCelsius);
      const base = num(obj.baselineTemperatureCelsius);
      const sd = num(obj.relativeNightlyStddev30dCelsius);
      if (night !== null) e.skinTempNightlyC = Number(night.toFixed(2));
      if (base !== null) e.skinTempBaselineC = Number(base.toFixed(2));
      if (night !== null && base !== null) e.skinTempDeltaC = Number((night - base).toFixed(2));
      if (sd !== null) e.skinTempStd30d = Number(sd.toFixed(2));
    }
    for (const { obj } of vo2Pts) {
      const dt = dateKey(obj.date);
      if (!dt) continue;
      const e = ensure(dt);
      const v = num(obj.vo2Max);
      if (v !== null) e.vo2Max = Number(v.toFixed(1));
      if (obj.cardioFitnessLevel) e.cardioFitnessLevel = obj.cardioFitnessLevel;
    }

    const history = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    const latest = byDate.get(targetDateStr) || history[history.length - 1] || {
      date: targetDateStr,
      restingHeartRate: null,
      hrvRmssd: null,
      deepSleepRmssd: null,
      hrvEntropy: null,
      nonRemHr: null,
      spo2: null,
      spo2Lower: null,
      spo2Upper: null,
      spo2Stddev: null,
      breathingRate: null,
      skinTempNightlyC: null,
      skinTempBaselineC: null,
      skinTempDeltaC: null,
      skinTempStd30d: null,
      vo2Max: null,
      cardioFitnessLevel: null,
    };

    return { latest, history };
  }

  async fetchGoogleHealthV4ActivityHistory(targetDateStr) {
    const dObj = (d) => ({ date: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() } });
    const endDate = new Date(targetDateStr + 'T12:00:00Z');
    const tomorrow = new Date(endDate.getTime() + 864e5);
    const twoWeeksAgo = new Date(endDate.getTime() - 14 * 864e5);

    const num = (v) => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v))) return Number(v);
      return null;
    };
    const rowDate = (row) => {
      const d = row && row.civilStartTime && row.civilStartTime.date;
      if (!d || !d.year) return null;
      return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
    };

    const rollUp = async (dataType) => {
      try {
        const resp = await this.fetchGoogleWithAutoRefresh(
          `https://health.googleapis.com/v4/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              range: { start: dObj(twoWeeksAgo), end: dObj(tomorrow) },
              windowSizeDays: 1,
            }),
          }
        );
        if (!resp || !resp.ok) return [];
        const json = await resp.json().catch(() => ({}));
        return Array.isArray(json.rollupDataPoints) ? json.rollupDataPoints : [];
      } catch (_) {
        return [];
      }
    };

    const [stepsRows, azmRows, calRows, distRows, floorRows] = await Promise.all([
      rollUp('steps'),
      rollUp('active-zone-minutes'),
      rollUp('total-calories'),
      rollUp('distance'),
      rollUp('floors'),
    ]);

    const byDate = new Map();
    const ensure = (dt) => {
      if (!byDate.has(dt)) {
        byDate.set(dt, {
          date: dt,
          dailySteps: null,
          activeZoneMinutes: null,
          fatBurnMinutes: null,
          cardioMinutes: null,
          peakMinutes: null,
          caloriesBurned: null,
          distanceKm: null,
          floors: null,
          restingHeartRate: null,
          source: 'google_health_v4',
        });
      }
      return byDate.get(dt);
    };

    for (const r of stepsRows) {
      const dt = rowDate(r);
      const v = r.steps && num(r.steps.countSum);
      if (dt && v !== null) ensure(dt).dailySteps = Math.round(v);
    }
    for (const r of azmRows) {
      const dt = rowDate(r);
      if (!dt || !r.activeZoneMinutes) continue;
      const e = ensure(dt);
      const fb = num(r.activeZoneMinutes.sumInFatBurnHeartZone) || 0;
      const cd = num(r.activeZoneMinutes.sumInCardioHeartZone) || 0;
      const pk = num(r.activeZoneMinutes.sumInPeakHeartZone) || 0;
      e.fatBurnMinutes = Math.round(fb);
      e.cardioMinutes = Math.round(cd);
      e.peakMinutes = Math.round(pk);
      e.activeZoneMinutes = Math.round(fb + cd + pk);
    }
    for (const r of calRows) {
      const dt = rowDate(r);
      const v = r.totalCalories && num(r.totalCalories.kcalSum);
      if (dt && v !== null) ensure(dt).caloriesBurned = Math.round(v);
    }
    for (const r of distRows) {
      const dt = rowDate(r);
      const v = r.distance && num(r.distance.millimetersSum);
      if (dt && v !== null) ensure(dt).distanceKm = Number((v / 1e6).toFixed(2));
    }
    for (const r of floorRows) {
      const dt = rowDate(r);
      const v = r.floors && num(r.floors.countSum);
      if (dt && v !== null) ensure(dt).floors = Math.round(v);
    }

    const history = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    const latest = byDate.get(targetDateStr) || history[history.length - 1] || null;
    return { latest, history };
  }

  async fetchGoogleFitnessWearableActivity(targetDateStr) {
    try {
      const targetDate = new Date(targetDateStr);
      const startMs = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 0, 0, 0).getTime();
      const endMs = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 23, 59, 59, 999).getTime();

      // NOTE: Do NOT request com.google.distance.delta here (requires fitness.location.read scope and causes HTTP 403 for the entire batch).
      // Query each permitted data type independently so a single forbidden/empty stream never blocks the others.
      const dataTypes = [
        'com.google.step_count.delta',
        'com.google.active_minutes',
        'com.google.calories.expended',
        'com.google.heart_rate.bpm',
      ];

      let steps = 0;
      let activeMinutes = 0;
      let calories = 0;
      let restingHeartRate = null;
      let hasAny = false;

      const results = await Promise.allSettled(
        dataTypes.map(async (dataTypeName) => {
          const resp = await this.fetchGoogleWithAutoRefresh(
            'https://www.googleapis.com/fitness/v1/users/me/dataset:aggregate',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                aggregateBy: [{ dataTypeName }],
                bucketByTime: { durationMillis: 86400000 },
                startTimeMillis: startMs,
                endTimeMillis: endMs,
              }),
            }
          );
          if (!resp || !resp.ok) return null;
          return resp.json();
        })
      );

      for (const r of results) {
        if (r.status !== 'fulfilled' || !r.value) continue;
        for (const bucket of r.value.bucket || []) {
          for (const ds of bucket.dataset || []) {
            for (const pt of ds.point || []) {
              const v = pt.value && pt.value[0];
              if (!v) continue;
              if (pt.dataTypeName === 'com.google.step_count.delta' && v.intVal) {
                steps += v.intVal; hasAny = true;
              } else if (pt.dataTypeName === 'com.google.active_minutes' && v.intVal) {
                activeMinutes += v.intVal; hasAny = true;
              } else if (pt.dataTypeName === 'com.google.calories.expended' && v.fpVal) {
                calories += Math.round(v.fpVal); hasAny = true;
              } else if (pt.dataTypeName === 'com.google.heart_rate.bpm' && v.fpVal) {
                const hr = Math.round(v.fpVal);
                if (hr > 30 && (restingHeartRate === null || hr < restingHeartRate)) {
                  restingHeartRate = hr; hasAny = true;
                }
              }
            }
          }
        }
      }

      if (!hasAny) return null;
      return {
        dailySteps: steps || null,
        activeZoneMinutes: activeMinutes || null,
        caloriesBurned: calories || null,
        restingHeartRate,
        distanceKm: null,
      };
    } catch (e) {
      console.error('Error fetching Google Fitness Wearable Activity:', e);
    }
    return null;
  }

  async fetchGoogleFitnessSleepData(targetDateStr) {
    try {
      const targetDate = new Date(targetDateStr);
      const startMs = targetDate.getTime() - 14 * 3600 * 1000;
      const endMs = targetDate.getTime() + 18 * 3600 * 1000;

      const sessionUrl = `https://www.googleapis.com/fitness/v1/users/me/sessions?startTime=${new Date(
        startMs
      ).toISOString()}&endTime=${new Date(endMs).toISOString()}&activityType=72`;
      const sessionResp = await this.fetchGoogleWithAutoRefresh(sessionUrl);

      let sessionFound = null;
      if (sessionResp && sessionResp.ok) {
        const sessionJson = await sessionResp.json();
        if (sessionJson.session && sessionJson.session.length > 0) {
          sessionFound = sessionJson.session[sessionJson.session.length - 1];
        }
      }

      const aggResp = await this.fetchGoogleWithAutoRefresh(
        'https://www.googleapis.com/fitness/v1/users/me/dataset:aggregate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            aggregateBy: [{ dataTypeName: 'com.google.sleep.segment' }],
            startTimeMillis: startMs,
            endTimeMillis: endMs,
          }),
        }
      );

      let deepMin = 0;
      let remMin = 0;
      let lightMin = 0;
      let awakeMin = 0;

      if (aggResp && aggResp.ok) {
        const aggJson = await aggResp.json();
        for (const b of aggJson.bucket || []) {
          for (const ds of b.dataset || []) {
            for (const pt of ds.point || []) {
              const durationMin = Math.round(
                (Number(pt.endTimeNanos || 0) - Number(pt.startTimeNanos || 0)) / (60 * 1e9)
              );
              const segType = pt.value && pt.value[0] && pt.value[0].intVal;
              if (segType === 1 || segType === 3) awakeMin += durationMin;
              else if (segType === 4 || segType === 2) lightMin += durationMin;
              else if (segType === 5) deepMin += durationMin;
              else if (segType === 6) remMin += durationMin;
            }
          }
        }
      }

      if (sessionFound || deepMin + remMin + lightMin > 0) {
        const startMillis = sessionFound ? Number(sessionFound.startTimeMillis) : startMs;
        const endMillis = sessionFound ? Number(sessionFound.endTimeMillis) : endMs;
        const totalDurationHours = Number(((endMillis - startMillis) / 3600000).toFixed(1));
        const totalMin = deepMin + remMin + lightMin + awakeMin;
        const asleepMin = deepMin + remMin + lightMin;
        const restorativePct = asleepMin > 0 ? Math.round(((deepMin + remMin) / asleepMin) * 100) : null;

        return {
          performanceScore: Math.min(100, Math.round((totalDurationHours / 8.0) * 100)),
          hoursSlept: totalDurationHours,
          hoursNeeded: 8.0,
          efficiencyPercent: totalMin > 0 ? Math.round(((totalMin - awakeMin) / totalMin) * 100) : null,
          sleepDebtMinutes: Math.max(0, Math.round((8.0 - totalDurationHours) * 60)),
          latencyMinutes: null,
          restorativeSleepPercent: restorativePct,
          stages: totalMin > 0 ? [
            { stage: 'Deep (SWS)', durationMinutes: deepMin, percentage: Math.round((deepMin / totalMin) * 100), color: '#3B82F6' },
            { stage: 'REM', durationMinutes: remMin, percentage: Math.round((remMin / totalMin) * 100), color: '#8B5CF6' },
            { stage: 'Light', durationMinutes: lightMin, percentage: Math.round((lightMin / totalMin) * 100), color: '#06B6D4' },
            { stage: 'Awake', durationMinutes: awakeMin, percentage: Math.round((awakeMin / totalMin) * 100), color: '#64748B' },
          ] : [],
          bedtime: new Date(startMillis).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          wakeTime: new Date(endMillis).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          source: 'google_health',
        };
      }
    } catch (e) {
      console.error('Error fetching Google Fitness Sleep Data:', e);
    }
    return null;
  }

  async getFitbitAccessToken() {
    if (this.config.fitbitAccessToken) {
      if (this.config.fitbitExpiresAt && Date.now() >= this.config.fitbitExpiresAt - 60000 && this.config.fitbitRefreshToken) {
        const refreshed = await this.refreshFitbitAccessToken();
        if (refreshed) return refreshed;
      }
      return this.config.fitbitAccessToken;
    }
    return this.refreshFitbitAccessToken();
  }

  async refreshFitbitAccessToken() {
    if (
      !this.config.fitbitRefreshToken ||
      !this.config.fitbitClientId ||
      !this.config.fitbitClientSecret
    ) {
      return null;
    }
    try {
      const basicAuth = Buffer.from(`${this.config.fitbitClientId}:${this.config.fitbitClientSecret}`).toString('base64');
      const resp = await fetch('https://api.fitbit.com/oauth2/token', {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: this.config.fitbitRefreshToken,
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        const expiresAt = Date.now() + (Number(json.expires_in) || 28800) * 1000;
        this.config.fitbitAccessToken = json.access_token;
        this.config.fitbitRefreshToken = json.refresh_token || this.config.fitbitRefreshToken;
        this.config.fitbitExpiresAt = expiresAt;
        this.config.fitbitUserId = json.user_id || this.config.fitbitUserId;
        saveStoredConfig({
          fitbitAccessToken: this.config.fitbitAccessToken,
          fitbitRefreshToken: this.config.fitbitRefreshToken,
          fitbitExpiresAt: expiresAt,
          fitbitUserId: this.config.fitbitUserId,
        });
        return json.access_token;
      }
    } catch (e) {
      console.error('Error refreshing Fitbit token:', e);
    }
    return null;
  }

  async fetchFitbitWithAutoRefresh(url, options = {}) {
    let token = await this.getFitbitAccessToken();
    if (!token) return null;

    let resp = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(8000),
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
    });

    if (resp.status === 401 && this.config.fitbitRefreshToken) {
      token = await this.refreshFitbitAccessToken();
      if (token) {
        resp = await fetch(url, {
          ...options,
          signal: AbortSignal.timeout(8000),
          headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
        });
      }
    }
    return resp;
  }

  async testFitbitConnection() {
    const hasToken = Boolean(this.config.fitbitAccessToken || this.config.fitbitRefreshToken);
    if (!hasToken) {
      if (this.config.fitbitClientId && this.config.fitbitClientSecret) {
        return {
          success: false,
          reachable: true,
          message: 'Fitbit OAuth configured — click "Connect Fitbit" to authorize sleep & wearable data.',
        };
      }
      return {
        success: false,
        reachable: false,
        message: 'Direct Fitbit Web API not configured yet. Add Fitbit Client ID & Secret (or Bearer token).',
      };
    }

    try {
      const [profResp, devResp] = await Promise.all([
        this.fetchFitbitWithAutoRefresh('https://api.fitbit.com/1/user/-/profile.json'),
        this.fetchFitbitWithAutoRefresh('https://api.fitbit.com/1/user/-/devices.json'),
      ]);

      if (!profResp) {
        return { success: false, reachable: false, message: 'Fitbit token missing or could not be refreshed.' };
      }
      if (profResp.status === 401) {
        return { success: false, reachable: true, httpStatus: 401, message: 'Fitbit token expired or revoked. Click "Connect Fitbit" to reconnect.' };
      }
      if (!profResp.ok) {
        return { success: false, reachable: true, httpStatus: profResp.status, message: `Fitbit API returned HTTP ${profResp.status}.` };
      }

      const prof = await profResp.json().catch(() => ({}));
      const user = prof.user || {};
      let deviceName = 'Fitbit Wearable';
      let batteryLevel = null;
      if (devResp && devResp.ok) {
        const devices = await devResp.json().catch(() => []);
        // Strictly select wearable tracker — exclude any smart scale / Air Scale devices
        const tracker = Array.isArray(devices)
          ? devices.find((d) => String(d.type || '').toUpperCase() === 'TRACKER' && !/scale|aria/i.test(String(d.deviceVersion || '')))
          : null;
        if (tracker) {
          deviceName = tracker.deviceVersion ? `Fitbit ${tracker.deviceVersion}` : 'Fitbit Wearable';
          batteryLevel = typeof tracker.batteryLevel === 'number' ? tracker.batteryLevel : null;
        }
      }

      return {
        success: true,
        reachable: true,
        httpStatus: 200,
        message: `Connected to ${deviceName}${user.fullName ? ` (${user.fullName})` : ''}.`,
        diagnostic: {
          deviceName,
          batteryLevel,
          userId: user.encodedId || null,
          fullName: user.fullName || null,
        },
      };
    } catch (err) {
      return {
        success: false,
        reachable: false,
        message: `Fitbit API error: ${err.message}`,
      };
    }
  }

  async fetchDirectFitbitSleep(dateStr) {
    if (!this.config.fitbitAccessToken && !this.config.fitbitRefreshToken) return null;
    try {
      const resp = await this.fetchFitbitWithAutoRefresh(`https://api.fitbit.com/1.2/user/-/sleep/date/${dateStr}.json`);
      if (resp && resp.ok) {
        const json = await resp.json();
        const sleepLogs = Array.isArray(json.sleep) ? json.sleep : [];
        const sleepLog = sleepLogs.find((s) => s.isMainSleep) || sleepLogs[0];
        if (sleepLog) {
          const totalHours = Number(((sleepLog.minutesAsleep || 0) / 60).toFixed(1));
          const summary = (sleepLog.levels && sleepLog.levels.summary) || {};
          const deepMin = (summary.deep && summary.deep.minutes) || 0;
          const remMin = (summary.rem && summary.rem.minutes) || 0;
          const lightMin = (summary.light && summary.light.minutes) || 0;
          const wakeMin = (summary.wake && summary.wake.minutes) || 0;
          const totalMin = deepMin + remMin + lightMin + wakeMin;
          const asleepMin = deepMin + remMin + lightMin;
          return {
            performanceScore: sleepLog.efficiency ?? null,
            hoursSlept: totalHours,
            hoursNeeded: 8.0,
            efficiencyPercent: sleepLog.efficiency ?? null,
            sleepDebtMinutes: Math.max(0, Math.round((8.0 - totalHours) * 60)),
            latencyMinutes: sleepLog.minutesToFallAsleep ?? null,
            restorativeSleepPercent: asleepMin > 0 ? Math.round(((deepMin + remMin) / asleepMin) * 100) : null,
            stages: totalMin > 0 ? [
              { stage: 'Deep (SWS)', durationMinutes: deepMin, percentage: Math.round((deepMin / totalMin) * 100), color: '#3B82F6' },
              { stage: 'REM', durationMinutes: remMin, percentage: Math.round((remMin / totalMin) * 100), color: '#8B5CF6' },
              { stage: 'Light', durationMinutes: lightMin, percentage: Math.round((lightMin / totalMin) * 100), color: '#06B6D4' },
              { stage: 'Awake', durationMinutes: wakeMin, percentage: Math.round((wakeMin / totalMin) * 100), color: '#64748B' },
            ] : [],
            bedtime: sleepLog.startTime ? sleepLog.startTime.split('T')[1].slice(0, 5) : null,
            wakeTime: sleepLog.endTime ? sleepLog.endTime.split('T')[1].slice(0, 5) : null,
            date: sleepLog.dateOfSleep || dateStr,
            source: 'fitbit_api',
          };
        }
      }
    } catch (e) {
      console.error('Error fetching direct Fitbit sleep:', e);
    }
    return null;
  }

  async fetchDirectFitbitActivity(dateStr) {
    if (!this.config.fitbitAccessToken && !this.config.fitbitRefreshToken) return null;
    try {
      const resp = await this.fetchFitbitWithAutoRefresh(`https://api.fitbit.com/1/user/-/activities/date/${dateStr}.json`);
      if (resp && resp.ok) {
        const json = await resp.json();
        const s = json.summary || {};
        const totalDist = Array.isArray(s.distances)
          ? (s.distances.find((d) => d.activity === 'total') || {}).distance
          : null;
        const activeZoneMinutes =
          (typeof s.veryActiveMinutes === 'number' ? s.veryActiveMinutes : 0) +
          (typeof s.fairlyActiveMinutes === 'number' ? s.fairlyActiveMinutes : 0);
        return {
          dailySteps: typeof s.steps === 'number' ? s.steps : null,
          activeZoneMinutes: activeZoneMinutes || null,
          caloriesBurned: typeof s.caloriesOut === 'number' ? s.caloriesOut : null,
          restingHeartRate: typeof s.restingHeartRate === 'number' ? s.restingHeartRate : null,
          distanceKm: typeof totalDist === 'number' ? Number(totalDist.toFixed(2)) : null,
          source: 'fitbit_api',
        };
      }
    } catch (e) {
      console.error('Error fetching direct Fitbit activity:', e);
    }
    return null;
  }

  async fetchDirectFitbitDeviceInfo() {
    if (!this.config.fitbitAccessToken && !this.config.fitbitRefreshToken) return null;
    try {
      const resp = await this.fetchFitbitWithAutoRefresh('https://api.fitbit.com/1/user/-/devices.json');
      if (resp && resp.ok) {
        const devices = await resp.json().catch(() => []);
        const tracker = Array.isArray(devices)
          ? devices.find((d) => String(d.type || '').toUpperCase() === 'TRACKER' && !/scale|aria/i.test(String(d.deviceVersion || '')))
          : null;
        if (tracker) {
          return {
            deviceName: tracker.deviceVersion ? `Fitbit ${tracker.deviceVersion}` : 'Fitbit Air Wearable',
            batteryLevel: typeof tracker.batteryLevel === 'number' ? tracker.batteryLevel : null,
            lastSyncTime: tracker.lastSyncTime || null,
          };
        }
      }
    } catch (_) {}
    return null;
  }

  async fetchDirectFitbitBiometrics(dateStr) {
    if (!this.config.fitbitAccessToken && !this.config.fitbitRefreshToken) {
      return { hrvRmssd: null, spo2: null, breathingRate: null };
    }
    const safeGet = async (url) => {
      try {
        const r = await this.fetchFitbitWithAutoRefresh(url);
        if (!r || !r.ok) return null;
        return r.json();
      } catch (_) {
        return null;
      }
    };
    const [hrvJson, spo2Json, brJson] = await Promise.all([
      safeGet(`https://api.fitbit.com/1/user/-/hrv/date/${dateStr}.json`),
      safeGet(`https://api.fitbit.com/1/user/-/spo2/date/${dateStr}.json`),
      safeGet(`https://api.fitbit.com/1/user/-/br/date/${dateStr}.json`),
    ]);
    const hrvRmssd =
      hrvJson && Array.isArray(hrvJson.hrv) && hrvJson.hrv[0] && hrvJson.hrv[0].value
        ? Math.round(hrvJson.hrv[0].value.dailyRmssd || 0) || null
        : null;
    const spo2 =
      spo2Json && spo2Json.value && typeof spo2Json.value.avg === 'number'
        ? Number(spo2Json.value.avg.toFixed(1))
        : null;
    const breathingRate =
      brJson && Array.isArray(brJson.br) && brJson.br[0] && brJson.br[0].value
        ? Number(brJson.br[0].value.breathingRate.toFixed(1))
        : null;
    return { hrvRmssd, spo2, breathingRate };
  }

  async fetchGarminVo2MaxHistory(token) {
    try {
      const todayDate = new Date();
      const pastDate = new Date();
      pastDate.setDate(todayDate.getDate() - 90);
      const url = `https://personal.connectapi.garmin.com/metrics-service/metrics/maxmet/daily/${
        pastDate.toISOString().split('T')[0]
      }/${todayDate.toISOString().split('T')[0]}`;
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (resp.ok) {
        const list = await resp.json();
        if (Array.isArray(list)) {
          return list
            .map((entry) => {
              const g = entry.generic || {};
              const val = g.vo2MaxPreciseValue || g.vo2MaxValue;
              if (typeof val !== 'number') return null;
              return { date: g.calendarDate || null, value: Number(val.toFixed(1)) };
            })
            .filter(Boolean);
        }
      }
    } catch (e) {
      console.error('Error fetching Garmin VO2 Max:', e);
    }
    return [];
  }

  async fetchGarminHrv(token) {
    try {
      const todayDate = new Date();
      const pastDate = new Date();
      pastDate.setDate(todayDate.getDate() - 90);
      const url = `https://personal.connectapi.garmin.com/hrv-service/hrv/daily/${
        pastDate.toISOString().split('T')[0]
      }/${todayDate.toISOString().split('T')[0]}`;
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (resp.ok && resp.status !== 204) {
        const json = await resp.json();
        const summaries = json.hrvSummaries || [];
        for (let i = summaries.length - 1; i >= 0; i--) {
          const s = summaries[i];
          if (typeof s.lastNightAvg === 'number') {
            return {
              lastNightHrv: Math.round(s.lastNightAvg),
              lastNight5MinHigh: typeof s.lastNight5MinHigh === 'number' ? Math.round(s.lastNight5MinHigh) : null,
              hrvBaseline:
                typeof s.weeklyAvg === 'number'
                  ? Math.round(s.weeklyAvg)
                  : s.baseline && typeof s.baseline.balancedLow === 'number'
                  ? Math.round(s.baseline.balancedLow)
                  : null,
              date: s.calendarDate || null,
            };
          }
        }
      }
    } catch (e) {
      console.error('Error fetching Garmin HRV:', e);
    }
    return { lastNightHrv: null, lastNight5MinHigh: null, hrvBaseline: null, date: null };
  }

  async fetchGarminSleep(token, dateStr) {
    try {
      const url = `https://personal.connectapi.garmin.com/wellness-service/wellness/dailySleep?date=${dateStr}`;
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.sleepTimeSeconds && data.sleepTimeSeconds > 0) {
          const totalHours = Number((data.sleepTimeSeconds / 3600).toFixed(1));
          const deepMin = Math.round((data.deepSleepSeconds || 0) / 60);
          const remMin = Math.round((data.remSleepSeconds || 0) / 60);
          const lightMin = Math.round((data.lightSleepSeconds || 0) / 60);
          const awakeMin = Math.round((data.awakeSleepSeconds || 0) / 60);
          const totalMin = deepMin + remMin + lightMin + awakeMin;
          const asleepMin = deepMin + remMin + lightMin;
          const neededHours =
            data.sleepNeed && typeof data.sleepNeed.baseline === 'number'
              ? Number((data.sleepNeed.baseline / 60).toFixed(1))
              : 8.0;

          return {
            performanceScore: (data.sleepScores && data.sleepScores.overall && data.sleepScores.overall.value) ?? null,
            hoursSlept: totalHours,
            hoursNeeded: neededHours,
            efficiencyPercent: totalMin > 0 ? Math.round(((totalMin - awakeMin) / totalMin) * 100) : null,
            sleepDebtMinutes: Math.max(0, Math.round((neededHours - totalHours) * 60)),
            latencyMinutes: null,
            restorativeSleepPercent: asleepMin > 0 ? Math.round(((deepMin + remMin) / asleepMin) * 100) : null,
            stages: totalMin > 0 ? [
              { stage: 'Deep (SWS)', durationMinutes: deepMin, percentage: Math.round((deepMin / totalMin) * 100), color: '#3B82F6' },
              { stage: 'REM', durationMinutes: remMin, percentage: Math.round((remMin / totalMin) * 100), color: '#8B5CF6' },
              { stage: 'Light', durationMinutes: lightMin, percentage: Math.round((lightMin / totalMin) * 100), color: '#06B6D4' },
              { stage: 'Awake', durationMinutes: awakeMin, percentage: Math.round((awakeMin / totalMin) * 100), color: '#64748B' },
            ] : [],
            bedtime: data.sleepStartTimestampLocal
              ? new Date(data.sleepStartTimestampLocal).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : null,
            wakeTime: data.sleepEndTimestampLocal
              ? new Date(data.sleepEndTimestampLocal).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : null,
            source: 'garmin',
          };
        }
      }
    } catch (e) {
      console.error('Error fetching Garmin sleep:', e);
    }
    return null;
  }

  /**
   * Returns 100% REAL unified telemetry — zero mock fallback data.
   * Unavailable fields are explicitly returned as null or [].
   */
  async getUnifiedDayData(dateKey = 'today') {
    const isGoogleLinked = Boolean(
      this.config.googleHealthRefreshToken || this.config.googleHealthAccessToken
    );

    let googleReachable = false;
    let googleV4Reachable = false;
    let googleNeedsV4Scopes = false;
    let isGoogleApiDisabled = false;
    let googleTokenExpired = false;
    let googleFitbitStreams = 0;
    let googleDataSourceCount = 0;
    let googleMessage = isGoogleLinked ? null : 'Google Health not linked.';
    const projectId = this.config.googleHealthProjectId || 'poetic-airport-250713';
    const enableUrl = `https://console.cloud.google.com/apis/library/health.googleapis.com?project=${projectId}`;

    if (isGoogleLinked) {
      try {
        const v4Probe = await this.fetchGoogleWithAutoRefresh(
          'https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints?pageSize=1'
        );
        if (v4Probe) {
          if (v4Probe.ok) {
            googleReachable = true;
            googleV4Reachable = true;
            googleMessage = 'Connected to Google Health API v4 (Fitbit Air Wearable live cloud).';
          } else if (v4Probe.status === 401) {
            googleTokenExpired = true;
            googleMessage = 'Google Health token expired — click "Sign in Google" to reconnect.';
          } else if (v4Probe.status === 403) {
            const errBody = await v4Probe.json().catch(() => ({}));
            const errObj = errBody.error || {};
            const errMsg = errObj.message || '';
            const details = Array.isArray(errObj.details) ? errObj.details : [];
            const reason = (details[0] && details[0].reason) || '';
            if (reason === 'DISALLOWED_OAUTH_SCOPES' || errMsg.toLowerCase().includes('disallowed oauth scope')) {
              googleNeedsV4Scopes = true;
              googleMessage = 'Your Google token still carries legacy Google Fit scopes (blocked by v4). Click "Reconnect Clean v4" once to issue a fresh Google Health API v4-only token.';
            } else if (reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || errMsg.toLowerCase().includes('insufficient authentication scopes')) {
              googleNeedsV4Scopes = true;
              googleMessage = 'Google account linked with legacy Google Fit scopes. Re-authorize once to unlock Google Health API v4 (Fitbit Air sleep & wearable data).';
            } else if (reason === 'SERVICE_DISABLED' || errMsg.toLowerCase().includes('disabled') || errMsg.toLowerCase().includes('has not been used')) {
              isGoogleApiDisabled = true;
              googleMessage = 'Google Health API (health.googleapis.com) is disabled in your Google Cloud Project.';
            } else {
              googleMessage = errMsg || 'Google Health API v4 permission denied.';
            }
          } else {
            googleMessage = `Google Health API v4 returned HTTP ${v4Probe.status}.`;
          }
        } else {
          googleTokenExpired = true;
          googleMessage = 'Google Health token could not be refreshed — please sign in again.';
        }
      } catch (err) {
        googleMessage = `Google Health API v4 unreachable: ${err.message}`;
      }
    }

    const googleApiStatus = isGoogleLinked
      ? {
          linked: true,
          apiEnabled: !isGoogleApiDisabled,
          apiVersion: googleV4Reachable ? 'v4' : 'legacy',
          needsV4Scopes: googleNeedsV4Scopes,
          tokenExpired: googleTokenExpired,
          reachable: googleReachable,
          enableUrl,
          message: googleMessage,
        }
      : {
          linked: false,
          apiEnabled: false,
          apiVersion: 'v4',
          needsV4Scopes: false,
          tokenExpired: false,
          reachable: false,
          enableUrl,
          message: googleMessage,
        };

    const todayStr = new Date().toISOString().split('T')[0];
    const yesterdayStr = new Date(Date.now() - 864e5).toISOString().split('T')[0];
    const requestedDateStr = dateKey === 'yesterday' ? yesterdayStr : todayStr;

    let garminError = null;
    let garminConnected = false;
    let athleteName = null;
    let detectedGarminModel = null;
    let dailyDataList = [];
    let rawActivities = [];
    let vo2MaxHistory = [];
    let liveVo2Max = null;
    let hrvData = { lastNightHrv: null, lastNight5MinHigh: null, hrvBaseline: null, date: null };
    let garminLiveSleep = null;

    if (this.config.garminApiKey) {
      try {
        const token = await this.getGarminAccessToken();
        const past28 = new Date(Date.now() - 28 * 864e5).toISOString().split('T')[0];

        const [sumResp, actResp, vo2Hist, hrv] = await Promise.all([
          fetch(
            `https://personal.connectapi.garmin.com/usersummary-service/v2/dailysummaries?startDate=${past28}&endDate=${todayStr}`,
            { signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
          ),
          fetch(
            'https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?limit=30',
            { signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
          ),
          this.fetchGarminVo2MaxHistory(token),
          this.fetchGarminHrv(token),
        ]);

        if (sumResp.ok) {
          const sumJson = await sumResp.json();
          dailyDataList = Array.isArray(sumJson.data) ? sumJson.data : [];
          garminConnected = true;
        }
        if (actResp.ok) {
          const actJson = await actResp.json();
          rawActivities = Array.isArray(actJson) ? actJson : [];
          garminConnected = true;
        }

        vo2MaxHistory = vo2Hist;
        if (vo2Hist.length > 0) liveVo2Max = vo2Hist[vo2Hist.length - 1].value;
        hrvData = hrv;

        if (rawActivities.length > 0) {
          athleteName = rawActivities[0].ownerFullName || null;
          detectedGarminModel = await this.detectGarminModel(token, rawActivities[0].activityId);
        }

        const targetDateForSleep =
          dailyDataList.length > 0
            ? (dateKey === 'yesterday' && dailyDataList.length > 1
                ? dailyDataList[dailyDataList.length - 2].calendarDate
                : dailyDataList[dailyDataList.length - 1].calendarDate)
            : requestedDateStr;

        garminLiveSleep = await this.fetchGarminSleep(token, targetDateForSleep);
      } catch (e) {
        garminError = e.message;
        console.error('Error fetching live Garmin data:', e.message);
      }
    } else {
      garminError = 'Garmin API key not configured.';
    }

    const targetSummary =
      dailyDataList.length > 0
        ? (dateKey === 'yesterday' && dailyDataList.length > 1
            ? dailyDataList[dailyDataList.length - 2]
            : dailyDataList[dailyDataList.length - 1])
        : null;
    const targetDate = targetSummary ? targetSummary.calendarDate : requestedDateStr;

    const hasDirectFitbitAuth = Boolean(this.config.fitbitAccessToken || this.config.fitbitRefreshToken);
    const hasFitbitOAuthConfig = Boolean(this.config.fitbitClientId && this.config.fitbitClientSecret);

    const [
      googleSleepPack,
      googleActPack,
      googleBioPack,
      directFitbitSleep,
      directFitbitActivity,
      directFitbitDevice,
      directFitbitBio,
    ] = await Promise.all([
      googleV4Reachable ? this.fetchGoogleHealthV4SleepHistory(targetDate) : { latest: null, history: [], deviceName: null },
      googleV4Reachable ? this.fetchGoogleHealthV4ActivityHistory(targetDate) : { latest: null, history: [] },
      googleV4Reachable ? this.fetchGoogleHealthV4BiometricsHistory(targetDate) : { latest: null, history: [] },
      hasDirectFitbitAuth ? this.fetchDirectFitbitSleep(targetDate) : null,
      hasDirectFitbitAuth ? this.fetchDirectFitbitActivity(targetDate) : null,
      hasDirectFitbitAuth ? this.fetchDirectFitbitDeviceInfo() : null,
      hasDirectFitbitAuth ? this.fetchDirectFitbitBiometrics(targetDate) : null,
    ]);
    const googleLiveSleep = googleSleepPack.latest;
    const googleV4Bio = googleBioPack.latest;
    const googleV4Activity = googleActPack.latest;
    const googleWearableActivity = googleV4Activity
      ? { ...googleV4Activity, restingHeartRate: (googleV4Bio && googleV4Bio.restingHeartRate) ?? googleV4Activity.restingHeartRate }
      : (googleV4Bio && googleV4Bio.restingHeartRate !== null
          ? { dailySteps: null, activeZoneMinutes: null, caloriesBurned: null, restingHeartRate: googleV4Bio.restingHeartRate, distanceKm: null, source: 'google_health_v4' }
          : null);

    const mapRawActivity = (a) => {
      const distKm = Number(((a.distance || 0) / 1000).toFixed(2));
      const durationMin = Math.round((a.duration || 0) / 60);
      const paceMin = distKm > 0 ? a.duration / 60 / distKm : 0;
      const paceSec = Math.round((paceMin - Math.floor(paceMin)) * 60);
      const formattedPace =
        distKm > 0 ? `${Math.floor(paceMin)}:${paceSec < 10 ? '0' : ''}${paceSec} /km` : '—';
      const load = typeof a.activityTrainingLoad === 'number' ? Math.round(a.activityTrainingLoad) : null;
      const typeKey = (a.activityType && a.activityType.typeKey) || '';
      const isRunning = typeKey.includes('run') || (a.sportTypeId === 1 && distKm > 0);
      const isStrength = typeKey.includes('strength');
      const isCycling = typeKey.includes('cycling') || typeKey.includes('bike');
      const isHIIT = typeKey.includes('hiit') || typeKey.includes('cardio');
      const z1 = Math.round((a.hrTimeInZone_1 || 0) / 60);
      const z2 = Math.round((a.hrTimeInZone_2 || 0) / 60);
      const z3 = Math.round((a.hrTimeInZone_3 || 0) / 60);
      const z4 = Math.round((a.hrTimeInZone_4 || 0) / 60);
      const z5 = Math.round((a.hrTimeInZone_5 || 0) / 60);
      const actZones = { zone1: z1, zone2: z2, zone3: z3, zone4: z4, zone5: z5 };

      const pz1 = Math.round((a.powerTimeInZone_1 || 0) / 60);
      const pz2 = Math.round((a.powerTimeInZone_2 || 0) / 60);
      const pz3 = Math.round((a.powerTimeInZone_3 || 0) / 60);
      const pz4 = Math.round((a.powerTimeInZone_4 || 0) / 60);
      const pz5 = Math.round((a.powerTimeInZone_5 || 0) / 60);

      return {
        id: String(a.activityId),
        title: a.activityName || typeKey || 'Workout',
        type: isRunning ? 'Running' : isStrength ? 'Strength' : isCycling ? 'Cycling' : isHIIT ? 'HIIT' : (typeKey || 'Workout'),
        date: a.startTimeLocal ? a.startTimeLocal.split(' ')[0] : null,
        startTime: a.startTimeLocal ? a.startTimeLocal.split(' ')[1].slice(0, 5) : null,
        durationMinutes: durationMin,
        distanceKm: distKm,
        avgPace: formattedPace,
        avgSpeedMps: typeof a.averageSpeed === 'number' ? Number(a.averageSpeed.toFixed(3)) : null,
        avgGradeAdjustedSpeedMps: typeof a.avgGradeAdjustedSpeed === 'number' ? Number(a.avgGradeAdjustedSpeed.toFixed(3)) : null,
        avgHeartRate: typeof a.averageHR === 'number' ? Math.round(a.averageHR) : null,
        maxHeartRate: typeof a.maxHR === 'number' ? Math.round(a.maxHR) : null,
        caloriesBurned: typeof a.calories === 'number' ? Math.round(a.calories) : null,
        aerobicTrainingEffect: typeof a.aerobicTrainingEffect === 'number' ? Number(a.aerobicTrainingEffect.toFixed(1)) : null,
        anaerobicTrainingEffect: typeof a.anaerobicTrainingEffect === 'number' ? Number(a.anaerobicTrainingEffect.toFixed(1)) : null,
        trainingEffectLabel: a.trainingEffectLabel || null,
        cadence: typeof a.averageRunningCadenceInStepsPerMinute === 'number' ? Math.round(a.averageRunningCadenceInStepsPerMinute) : null,
        maxCadence: typeof a.maxRunningCadenceInStepsPerMinute === 'number' ? Math.round(a.maxRunningCadenceInStepsPerMinute) : null,
        strideLengthM: typeof a.avgStrideLength === 'number' ? Number((a.avgStrideLength / 100).toFixed(2)) : null,
        groundContactTimeMs: typeof a.avgGroundContactTime === 'number' ? Number(a.avgGroundContactTime.toFixed(1)) : null,
        verticalOscillationCm: typeof a.avgVerticalOscillation === 'number' ? Number(a.avgVerticalOscillation.toFixed(2)) : null,
        verticalRatioPct: typeof a.avgVerticalRatio === 'number' ? Number(a.avgVerticalRatio.toFixed(2)) : null,
        avgPowerW: typeof a.avgPower === 'number' ? Math.round(a.avgPower) : null,
        normPowerW: typeof a.normPower === 'number' ? Math.round(a.normPower) : null,
        maxPowerW: typeof a.maxPower === 'number' ? Math.round(a.maxPower) : null,
        elevationGainM: typeof a.elevationGain === 'number' ? Math.round(a.elevationGain) : null,
        vo2Max: typeof a.vO2MaxValue === 'number' ? Number(a.vO2MaxValue.toFixed(1)) : liveVo2Max,
        load,
        hrZoneMinutes: actZones,
        powerZoneMinutes: { zone1: pz1, zone2: pz2, zone3: pz3, zone4: pz4, zone5: pz5 },
        strainContribution: calculateDayStrain(actZones, typeof a.calories === 'number' ? a.calories : 0),
        moderateIntensityMinutes: typeof a.moderateIntensityMinutes === 'number' ? a.moderateIntensityMinutes : null,
        vigorousIntensityMinutes: typeof a.vigorousIntensityMinutes === 'number' ? a.vigorousIntensityMinutes : null,
      };
    };

    const allWorkouts = rawActivities.map(mapRawActivity);
    const targetDayWorkouts = allWorkouts.filter((w) => w.date === targetDate);

    // Real HR zones summed from activities recorded on targetDate
    const hrZoneMinutes = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
    for (const w of targetDayWorkouts) {
      hrZoneMinutes.zone1 += w.hrZoneMinutes.zone1;
      hrZoneMinutes.zone2 += w.hrZoneMinutes.zone2;
      hrZoneMinutes.zone3 += w.hrZoneMinutes.zone3;
      hrZoneMinutes.zone4 += w.hrZoneMinutes.zone4;
      hrZoneMinutes.zone5 += w.hrZoneMinutes.zone5;
    }

    // Real 7-day & 28-day acute/chronic load from logged Garmin activities
    const targetTs = new Date(targetDate + 'T23:59:59').getTime();
    const sevenDaysAgoTs = targetTs - 7 * 864e5;
    const twentyEightDaysAgoTs = targetTs - 28 * 864e5;
    let acuteLoad = 0;
    let chronicLoad28 = 0;
    let hasLoadData = false;
    for (const act of rawActivities) {
      if (typeof act.activityTrainingLoad !== 'number') continue;
      const actTs = new Date(act.startTimeGMT || act.startTimeLocal).getTime();
      if (actTs <= targetTs && actTs >= sevenDaysAgoTs) {
        acuteLoad += act.activityTrainingLoad; hasLoadData = true;
      }
      if (actTs <= targetTs && actTs >= twentyEightDaysAgoTs) {
        chronicLoad28 += act.activityTrainingLoad; hasLoadData = true;
      }
    }
    const liveAcuteLoad = hasLoadData ? Math.round(acuteLoad) : null;
    const liveChronicWeekly = hasLoadData && chronicLoad28 > 0 ? Math.round(chronicLoad28 / 4) : null;

    // Real RHR, Respiration, Calories, Steps, Body Battery, Stress, SpO2 from Garmin dailysummaries
    const liveRHR = (targetSummary && targetSummary.heartRate && targetSummary.heartRate.restingValue) ?? null;
    const liveMaxHR = (targetSummary && targetSummary.heartRate && targetSummary.heartRate.maxValue) ?? null;
    const liveMinHR = (targetSummary && targetSummary.heartRate && targetSummary.heartRate.minValue) ?? null;
    const liveSteps = (targetSummary && targetSummary.movement && targetSummary.movement.steps && targetSummary.movement.steps.value) ?? null;
    const liveStepsGoal = (targetSummary && targetSummary.movement && targetSummary.movement.steps && targetSummary.movement.steps.goal) ?? null;
    const liveBodyBattery =
      (targetSummary && targetSummary.bodyBattery && (targetSummary.bodyBattery.latestValue ?? targetSummary.bodyBattery.maxValue)) ?? null;
    const liveResp = (targetSummary && targetSummary.respiration && targetSummary.respiration.avgValue) ?? null;
    const liveActiveCal = (targetSummary && targetSummary.calories && targetSummary.calories.burnedActive) ?? null;
    const liveTotalCal = (targetSummary && targetSummary.calories && targetSummary.calories.burnedTotal) ?? null;
    const liveAvgStress = (targetSummary && targetSummary.stress && targetSummary.stress.avgLevel) ?? null;
    const liveMaxStress = (targetSummary && targetSummary.stress && targetSummary.stress.maxLevel) ?? null;
    const liveSpO2 =
      (targetSummary && targetSummary.pulseOx && (targetSummary.pulseOx.averageSpO2 ?? targetSummary.pulseOx.latestSpO2)) ?? null;
    const liveModerateMin = (targetSummary && targetSummary.intensityMinutes && targetSummary.intensityMinutes.moderate) ?? null;
    const liveVigorousMin = (targetSummary && targetSummary.intensityMinutes && targetSummary.intensityMinutes.vigorous) ?? null;

    // Real 7-day RHR baseline from dailysummaries
    const recent7Summaries = dailyDataList.slice(-7);
    const rhrValues = recent7Summaries.map((d) => d.heartRate && d.heartRate.restingValue).filter((v) => typeof v === 'number');
    const rhrBaseline = rhrValues.length > 0 ? Math.round(rhrValues.reduce((a, b) => a + b, 0) / rhrValues.length) : null;

    // Sleep priority: Google Health API v4 (Fitbit Air) -> Direct Fitbit API -> Garmin (null if none recorded!)
    const sleepData = googleLiveSleep || directFitbitSleep || garminLiveSleep || null;
    const fitbitSleep = googleLiveSleep || directFitbitSleep || null;
    const fitbitActivity = googleWearableActivity || directFitbitActivity || null;
    const gBio = googleV4Bio || { restingHeartRate: null, hrvRmssd: null, spo2: null, breathingRate: null };
    const fBio = directFitbitBio || { hrvRmssd: null, spo2: null, breathingRate: null };
    const fitbitBio = {
      hrvRmssd: gBio.hrvRmssd !== null ? gBio.hrvRmssd : fBio.hrvRmssd,
      spo2: gBio.spo2 !== null ? gBio.spo2 : fBio.spo2,
      breathingRate: gBio.breathingRate !== null ? gBio.breathingRate : fBio.breathingRate,
    };

    // Use live Fitbit Air HRV/SpO2/Respiratory Rate/RHR when Garmin does not have a live reading
    const effectiveHrv = gBio.hrvRmssd !== null ? gBio.hrvRmssd : (hrvData.lastNightHrv !== null ? hrvData.lastNightHrv : fBio.hrvRmssd);
    const effectiveHrvDate = gBio.hrvRmssd !== null ? (gBio.date || targetDate) : (hrvData.lastNightHrv !== null ? hrvData.date : (fBio.hrvRmssd !== null ? targetDate : null));
    const effectiveRhrForRec = gBio.restingHeartRate !== null ? gBio.restingHeartRate : liveRHR;

    const recoveryCalc = calculateRecoveryScore({
      hrvRmssd: effectiveHrv,
      hrvBaseline: hrvData.hrvBaseline,
      restingHeartRate: effectiveRhrForRec,
      rhrBaseline,
      sleepPerformance: sleepData ? sleepData.performanceScore : null,
    });

    const liveStrain = calculateDayStrain(hrZoneMinutes, liveActiveCal);
    const strainTarget = calculateOptimalStrainTarget(recoveryCalc.score);

    // Real daily trends from Garmin dailysummaries (last 14 days) + matching day's activity load
    const dailyTrends = dailyDataList.slice(-14).map((d) => {
      const dayActs = allWorkouts.filter((w) => w.date === d.calendarDate);
      const dayZones = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
      let dayLoad = 0;
      for (const w of dayActs) {
        dayZones.zone1 += w.hrZoneMinutes.zone1;
        dayZones.zone2 += w.hrZoneMinutes.zone2;
        dayZones.zone3 += w.hrZoneMinutes.zone3;
        dayZones.zone4 += w.hrZoneMinutes.zone4;
        dayZones.zone5 += w.hrZoneMinutes.zone5;
        if (typeof w.load === 'number') dayLoad += w.load;
      }
      const dRhr = (d.heartRate && d.heartRate.restingValue) ?? null;
      const dCal = (d.calories && d.calories.burnedActive) ?? null;
      const dStress = (d.stress && d.stress.avgLevel) ?? null;
      const dBB = (d.bodyBattery && d.bodyBattery.latestValue) ?? null;
      const dSteps = (d.movement && d.movement.steps && d.movement.steps.value) ?? null;
      const dStrain = calculateDayStrain(dayZones, dCal);
      const dRec = calculateRecoveryScore({
        hrvRmssd: null,
        hrvBaseline: null,
        restingHeartRate: dRhr,
        rhrBaseline,
        sleepPerformance: null,
      }).score;

      return {
        date: d.calendarDate,
        day: new Date(d.calendarDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' }),
        recovery: dRec,
        strain: dStrain,
        load: dayLoad > 0 ? dayLoad : null,
        rhr: dRhr,
        maxHr: (d.heartRate && d.heartRate.maxValue) ?? null,
        stress: dStress,
        bodyBattery: dBB,
        steps: dSteps,
        activeCalories: dCal,
      };
    });

    const readinessParts = [];
    if (garminConnected) {
      readinessParts.push(`Live Garmin data from ${detectedGarminModel || 'Garmin Watch'} (${targetDate}).`);
      if (liveRHR !== null && rhrBaseline !== null) {
        readinessParts.push(`Resting HR ${liveRHR} bpm (7d baseline ${rhrBaseline} bpm).`);
      }
      if (liveAvgStress !== null) {
        readinessParts.push(`Avg stress ${liveAvgStress}.`);
      }
      if (hrvData.lastNightHrv !== null) {
        readinessParts.push(`Last recorded HRV ${hrvData.lastNightHrv} ms (${hrvData.date}).`);
      }
      readinessParts.push(recoveryCalc.advice);
    } else if (garminError) {
      readinessParts.push(`Garmin unavailable: ${garminError}`);
    } else {
      readinessParts.push('Connect your Garmin or Google Health account to view live physiological data.');
    }

    const directFitbitConnected = Boolean(
      directFitbitSleep || directFitbitActivity || directFitbitDevice || (hasDirectFitbitAuth && (fBio.hrvRmssd || fBio.spo2 || fBio.breathingRate))
    );
    const hasGoogleV4Data = Boolean(
      googleLiveSleep || googleWearableActivity || gBio.hrvRmssd !== null || gBio.spo2 !== null || gBio.breathingRate !== null
    );
    const fitbitConnected = Boolean(googleV4Reachable || directFitbitConnected);
    const fitbitSource = googleV4Reachable ? 'google_health_v4' : directFitbitConnected ? 'fitbit_api' : null;
    const fitbitDeviceName =
      googleSleepPack.deviceName ||
      (directFitbitDevice && directFitbitDevice.deviceName) ||
      'Fitbit Air Wearable';
    const fitbitStatusMessage = googleV4Reachable
      ? (hasGoogleV4Data
          ? `Synced live via Google Health API v4 (${fitbitDeviceName}${fitbitSleep && fitbitSleep.date ? ` · sleep ${fitbitSleep.date}` : ''}).`
          : 'Connected to Google Health API v4, but no sleep/activity points found for this date.')
      : directFitbitConnected
      ? `Synced live via Direct Fitbit Web API (${fitbitDeviceName}).`
      : googleNeedsV4Scopes
      ? 'Re-authorize Google Health once to grant Google Health API v4 scopes (where Fitbit Air syncs).'
      : googleMessage;

    const dualAnalytics = buildDualAnalytics({
      targetDate,
      garmin: {
        deviceName: detectedGarminModel || (garminConnected ? 'Garmin Watch' : null),
        restingHeartRate: liveRHR,
        vo2Max: liveVo2Max,
        steps: liveSteps,
        totalCalories: liveTotalCal,
        respiratoryRate: liveResp,
        bloodOxygenSpO2: liveSpO2,
        bodyBattery: liveBodyBattery,
        avgStress: liveAvgStress,
        acuteLoad: liveAcuteLoad,
        chronicWeeklyLoad: liveChronicWeekly,
      },
      fitbitV4: {
        deviceName: fitbitDeviceName,
        sleep: fitbitSleep,
        activity: fitbitActivity,
        biometrics: gBio,
      },
      garminDailyTrends: dailyTrends,
      garminHrv: hrvData,
      fitbitSleepHistory: googleSleepPack.history,
      fitbitBioHistory: googleBioPack.history,
      fitbitActivityHistory: googleActPack.history,
    });

    const biomechanics = buildBiomechanicsAnalytics({
      allWorkouts,
      garminVo2: liveVo2Max,
      fitbitVo2: gBio.vo2Max,
      dualAnalytics,
    });

    // Prefer Unified Dual-Device Readiness Score when both devices are live
    const finalRecoveryScore =
      dualAnalytics.unifiedReadiness.score !== null
        ? dualAnalytics.unifiedReadiness.score
        : recoveryCalc.score;
    const finalRecoveryState =
      dualAnalytics.unifiedReadiness.score !== null
        ? dualAnalytics.unifiedReadiness.state
        : recoveryCalc.state;

    // Derive honest source labels for every Recovery vital (no mixing stale Garmin peak with live Fitbit HRV!)
    const hrvFromFitbitV4 = gBio.hrvRmssd !== null;
    const hrvFromGarmin = !hrvFromFitbitV4 && hrvData.lastNightHrv !== null;
    const hrvSource = hrvFromFitbitV4 ? fitbitDeviceName : hrvFromGarmin ? (detectedGarminModel || 'Garmin') : (fBio.hrvRmssd !== null ? fitbitDeviceName : null);
    const rhrSource = gBio.restingHeartRate !== null ? fitbitDeviceName : (liveRHR !== null ? (detectedGarminModel || 'Garmin') : null);
    const spo2Source = gBio.spo2 !== null ? fitbitDeviceName : (liveSpO2 !== null ? (detectedGarminModel || 'Garmin') : (fBio.spo2 !== null ? fitbitDeviceName : null));
    const respSource = gBio.breathingRate !== null ? fitbitDeviceName : (liveResp !== null ? (detectedGarminModel || 'Garmin') : (fBio.breathingRate !== null ? fitbitDeviceName : null));
    const effectiveResp = gBio.breathingRate !== null ? gBio.breathingRate : (liveResp !== null ? liveResp : fBio.breathingRate);
    const effectiveSpo2 = gBio.spo2 !== null ? gBio.spo2 : (liveSpO2 !== null ? liveSpO2 : fBio.spo2);

    // Sync Day Strain target range with ACWR/sleep-debt-aware Unified Readiness directive
    const recRangeMatch = String(dualAnalytics.unifiedReadiness.recommendedStrain || '').match(/(\d+)\s*[–-]\s*(\d+)/);
    const finalTargetMin = recRangeMatch ? Number(recRangeMatch[1]) : strainTarget.min;
    const finalTargetMax = recRangeMatch ? Number(recRangeMatch[2]) : strainTarget.max;

    return {
      date: targetDate,
      athleteName,
      isRealData: true,
      recovery: {
        score: finalRecoveryScore,
        state: finalRecoveryState,
        hrvRmssd: effectiveHrv,
        hrvDate: effectiveHrvDate,
        hrvSource,
        hrv5MinHigh: hrvFromGarmin ? hrvData.lastNight5MinHigh : null,
        hrvDeepRmssd: hrvFromFitbitV4 ? gBio.deepSleepRmssd : null,
        hrvEntropy: hrvFromFitbitV4 ? gBio.hrvEntropy : null,
        hrvBaseline: dualAnalytics.advanced.hrvBaseline ?? hrvData.hrvBaseline,
        restingHeartRate: effectiveRhrForRec,
        rhrSource,
        rhrBaseline: dualAnalytics.advanced.rhrBaseline ?? rhrBaseline,
        respiratoryRate: effectiveResp,
        respSource,
        skinTempOffset: dualAnalytics.advanced.skinTempDeltaC,
        skinTempZScore: dualAnalytics.advanced.skinTempZScore,
        bloodOxygenSpO2: effectiveSpo2,
        spo2Source,
        readinessSummary: dualAnalytics.unifiedReadiness.coachingDirective || readinessParts.join(' '),
      },
      strain: {
        current: liveStrain,
        targetMin: finalTargetMin,
        targetMax: finalTargetMax,
        activeCalories: liveActiveCal,
        totalCalories: liveTotalCal,
        avgHeartRate: liveRHR !== null && liveMaxHR !== null ? Math.round((liveRHR + liveMaxHR) / 2) : null,
        minHeartRate: liveMinHR,
        maxHeartRate: liveMaxHR,
        moderateIntensityMinutes: liveModerateMin,
        vigorousIntensityMinutes: liveVigorousMin,
        hrZoneMinutes,
      },
      sleep: sleepData,
      garmin: {
        connected: garminConnected,
        error: garminError,
        deviceName: detectedGarminModel || (garminConnected ? 'Garmin Watch' : null),
        batteryLevel: null,
        bodyBattery: liveBodyBattery,
        avgStress: liveAvgStress,
        maxStress: liveMaxStress,
        vo2Max: liveVo2Max,
        vo2MaxHistory,
        trainingStatus:
          liveVo2Max !== null || liveAcuteLoad !== null
            ? [
                liveVo2Max !== null ? `VO2 Max ${liveVo2Max}` : null,
                liveAcuteLoad !== null ? `7d Load ${liveAcuteLoad}` : null,
                liveChronicWeekly !== null ? `28d Avg ${liveChronicWeekly}` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : null,
        acuteLoad: liveAcuteLoad,
        chronicWeeklyLoad: liveChronicWeekly,
        steps: liveSteps,
        stepsGoal: liveStepsGoal,
        workouts: allWorkouts,
        todayWorkouts: targetDayWorkouts,
      },
      fitbit: {
        connected: fitbitConnected,
        deviceName: fitbitDeviceName,
        batteryLevel: directFitbitDevice ? directFitbitDevice.batteryLevel : null,
        sleep: fitbitSleep,
        sleepHistory: googleSleepPack.history,
        activity: fitbitActivity,
        activityHistory: googleActPack.history,
        biometrics: gBio.hrvRmssd !== null || gBio.spo2 !== null || gBio.breathingRate !== null || gBio.restingHeartRate !== null ? gBio : fitbitBio,
        biometricsHistory: googleBioPack.history,
        source: fitbitSource,
        lastSyncTime: (directFitbitDevice && directFitbitDevice.lastSyncTime) || (fitbitConnected ? new Date().toISOString() : null),
        statusMessage: fitbitStatusMessage,
        diagnostics: {
          apiVersion: googleV4Reachable ? 'v4' : 'legacy',
          needsV4Scopes: googleNeedsV4Scopes,
          directFitbitConfigured: hasFitbitOAuthConfig,
          directFitbitLinked: hasDirectFitbitAuth,
          directFitbitConnected,
          googleFitbitStreams,
          googleDataSourceCount,
        },
      },
      dualAnalytics,
      biomechanics,
      googleApiStatus,
      historicalWeekly: dailyTrends,
      stressSummary: targetSummary && targetSummary.stress ? targetSummary.stress : null,
    };
  }
}

module.exports = { UnifiedHealthService };
