/**
 * Cross-source Workout & Run Deduplication Engine (Garmin <-> Strava)
 *
 * Matches duplicate activities recorded on Garmin and synced to Strava,
 * merging them into a single unified session that retains Garmin's
 * physiological telemetry (HR zones, load, TE, cadence) alongside Strava's
 * rich workout description (exercise names/sets/reps/weights) and elevation.
 */

const GENERIC_TITLES = new Set([
  'strength',
  'running',
  'run',
  'cycling',
  'ride',
  'hiit',
  'workout',
  'morning run',
  'evening run',
  'afternoon run',
  'lunch run',
  'morning weight training',
  'evening weight training',
  'weight training',
  'cardio',
  'other',
  'activity',
]);

function normalizeDiscipline(d) {
  const s = String(d || '').toLowerCase();
  if (s.includes('run') || s.includes('trail') || s.includes('jog') || s.includes('treadmill')) return 'Running';
  if (s.includes('cycl') || s.includes('bike') || s.includes('ride')) return 'Cycling';
  if (s.includes('strength') || s.includes('weight') || s.includes('crossfit')) return 'Strength';
  if (s.includes('hiit') || s.includes('cardio') || s.includes('bootcamp')) return 'HIIT';
  if (s.includes('yoga') || s.includes('mobil') || s.includes('stretch') || s.includes('pilates')) return 'Mobility';
  if (s.includes('walk') || s.includes('hike')) return 'Walking';
  return 'Other';
}

function areDisciplinesCompatible(a, b) {
  const da = normalizeDiscipline(a);
  const db = normalizeDiscipline(b);
  if (da === db) return true;
  const gymPair = new Set(['Strength', 'HIIT', 'Mobility', 'Other']);
  if (gymPair.has(da) && gymPair.has(db)) return true;
  return false;
}

function parseStartTs(session) {
  if (session.startTimeIso) {
    const t = Date.parse(session.startTimeIso);
    if (!Number.isNaN(t)) return t;
  }
  if (session.date && session.startTime) {
    const t = Date.parse(`${session.date}T${session.startTime.slice(0, 5)}:00`);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

function isDuplicatePair(a, b) {
  // Never deduplicate two distinct activities from the same source with different provider IDs
  if (a.garminId && b.garminId && a.garminId !== b.garminId) return false;
  if (a.stravaId && b.stravaId && a.stravaId !== b.stravaId) return false;

  // Same provider ID is always a duplicate
  if (a.garminId && b.garminId && a.garminId === b.garminId) return true;
  if (a.stravaId && b.stravaId && a.stravaId === b.stravaId) return true;

  // Must be compatible sport/discipline
  if (!areDisciplinesCompatible(a.discipline || a.type, b.discipline || b.type)) return false;

  // Check exact timestamp proximity when both exist (within 20 minutes)
  const ta = parseStartTs(a);
  const tb = parseStartTs(b);
  let timeMatched = false;
  if (ta !== null && tb !== null) {
    const diffMin = Math.abs(ta - tb) / 60000;
    if (diffMin <= 20) timeMatched = true;
    else if (diffMin > 24 * 60) return false;
  }

  // Fallback date match (allow exact same date)
  if (!timeMatched && a.date !== b.date) return false;

  // Duration tolerance: within max(5 min, 15% of longer duration)
  const da = Number(a.duration || a.durationMinutes || 0);
  const db = Number(b.duration || b.durationMinutes || 0);
  if (da > 0 && db > 0) {
    const maxD = Math.max(da, db);
    const tol = Math.max(5, maxD * 0.15);
    if (Math.abs(da - db) > tol) return false;
  }

  // Distance tolerance for distance sports when both report distance > 0
  const disc = normalizeDiscipline(a.discipline || a.type);
  const ka = Number(a.distance || a.distanceKm || 0);
  const kb = Number(b.distance || b.distanceKm || 0);
  if ((disc === 'Running' || disc === 'Cycling' || disc === 'Walking') && ka > 0 && kb > 0) {
    const maxK = Math.max(ka, kb);
    const kTol = Math.max(0.35, maxK * 0.08);
    if (Math.abs(ka - kb) > kTol) return false;
  }

  return true;
}

function getSources(s) {
  if (Array.isArray(s.sources) && s.sources.length) return [...new Set(s.sources)];
  if (s.source) return [s.source];
  if (s.garminId && s.stravaId) return ['Garmin', 'Strava'];
  if (s.garminId) return ['Garmin'];
  if (s.stravaId) return ['Strava'];
  return [];
}

function pickBestTitle(garminTitle, stravaTitle) {
  const g = String(garminTitle || '').trim();
  const s = String(stravaTitle || '').trim();
  if (!g) return s || 'Workout';
  if (!s) return g;
  const gGeneric = GENERIC_TITLES.has(g.toLowerCase());
  const sGeneric = GENERIC_TITLES.has(s.toLowerCase());
  // Prefer a descriptive custom Strava title when Garmin only has a generic label (e.g. "Strength")
  if (gGeneric && !sGeneric) return s;
  if (!gGeneric && sGeneric) return g;
  return s.length > g.length ? s : g;
}

function mergeTwoSessions(a, b) {
  const aIsGarmin = Boolean(a.garminId || getSources(a).includes('Garmin'));
  const g = aIsGarmin ? a : b;
  const s = aIsGarmin ? b : a;
  const sources = [...new Set([...getSources(a), ...getSources(b)])];

  const description = s.description || g.description || '';
  const combinedNotes = [g.notes, s.notes]
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join(' | ');

  return {
    ...s,
    ...g,
    id: g.garminId ? `merged-${g.garminId}` : g.id || s.id,
    garminId: g.garminId || s.garminId || undefined,
    stravaId: s.stravaId || g.stravaId || undefined,
    source: sources.length > 1 ? sources.join('+') : sources[0] || g.source || s.source,
    sources,
    title: pickBestTitle(g.title, s.title),
    description,
    notes: combinedNotes,
    elevationGain: Math.max(Number(g.elevationGain || 0), Number(s.elevationGain || 0)) || g.elevationGain || s.elevationGain || null,
    distance: Number(g.distance || 0) || Number(s.distance || 0) || 0,
    duration: Number(g.duration || 0) || Number(s.duration || 0) || 0,
    load: Number(g.load || 0) || Number(s.load || 0) || 0,
    avgHr: (typeof g.avgHr === 'number' && g.avgHr > 0) ? g.avgHr : s.avgHr,
    maxHr: (typeof g.maxHr === 'number' && g.maxHr > 0) ? g.maxHr : s.maxHr,
  };
}

function deduplicateSessions(sessions) {
  const input = Array.isArray(sessions) ? sessions : [];
  const result = [];
  let mergedCount = 0;

  for (const item of input) {
    const matchIdx = result.findIndex((existing) => isDuplicatePair(existing, item));
    if (matchIdx >= 0) {
      result[matchIdx] = mergeTwoSessions(result[matchIdx], item);
      mergedCount++;
    } else {
      result.push({ ...item, sources: getSources(item) });
    }
  }

  result.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return { sessions: result, mergedCount };
}

module.exports = {
  deduplicateSessions,
  isDuplicatePair,
  mergeTwoSessions,
  normalizeDiscipline,
};
