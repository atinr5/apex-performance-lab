/**
 * Advanced Biomechanics & Running Lab Analytics Engine
 * Combines REAL Garmin Forerunner 265 Running Dynamics & Power telemetry
 * with AuraSync Dual-Device recovery metrics (Garmin + Fitbit Air v4).
 * ZERO mock data — unavailable metrics remain null.
 */

function avg(arr) {
  const vals = arr.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length === 0) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function round(v, dec = 1) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const f = 10 ** dec;
  return Math.round(v * f) / f;
}

function fmtTimeSec(totalSec) {
  if (typeof totalSec !== 'number' || !Number.isFinite(totalSec) || totalSec <= 0) return '—';
  const s = Math.round(totalSec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

// Jack Daniels VO2-max velocity solver (binary search for pace in m/min)
function predictRaceTimeFromVo2(vo2Max, distMeters) {
  if (typeof vo2Max !== 'number' || !Number.isFinite(vo2Max) || vo2Max < 25 || vo2Max > 90) return null;
  // Find running time t (minutes) where VDOT equation equals target vo2Max
  let lo = 5;
  let hi = 600;
  for (let i = 0; i < 40; i++) {
    const t = (lo + hi) / 2;
    const v = distMeters / t; // m/min
    const pctVo2 = 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
    const vo2Req = -4.6 + 0.182258 * v + 0.000104 * v * v;
    const estVo2 = vo2Req / pctVo2;
    if (estVo2 > vo2Max) lo = t;
    else hi = t;
  }
  return fmtTimeSec(((lo + hi) / 2) * 60);
}

function classifyGct(ms) {
  if (ms === null) return { zone: 'No Data', pct: 0 };
  if (ms < 240) return { zone: 'Elite Stiffness', pct: Math.min(100, Math.round(92 + (240 - ms) * 0.2)) };
  if (ms <= 270) return { zone: 'Efficient', pct: Math.round(70 + ((270 - ms) / 30) * 22) };
  if (ms <= 300) return { zone: 'Developing', pct: Math.round(45 + ((300 - ms) / 30) * 25) };
  return { zone: 'Heavy Contact', pct: Math.max(20, Math.round(45 - (ms - 300) * 0.4)) };
}

function classifyVr(vr) {
  if (vr === null) return { zone: 'No Data', pct: 0 };
  if (vr < 7.5) return { zone: 'Elite', pct: Math.min(100, Math.round(92 + (7.5 - vr) * 3)) };
  if (vr <= 9.0) return { zone: 'Optimal', pct: Math.round(68 + ((9.0 - vr) / 1.5) * 24) };
  if (vr <= 10.2) return { zone: 'Moderate Bounce', pct: Math.round(42 + ((10.2 - vr) / 1.2) * 26) };
  return { zone: 'High Bounce', pct: Math.max(20, Math.round(42 - (vr - 10.2) * 10)) };
}

function classifyVo(cm) {
  if (cm === null) return { zone: 'No Data', pct: 0 };
  if (cm < 7.5) return { zone: 'Low Bounce', pct: 92 };
  if (cm <= 9.0) return { zone: 'Optimal', pct: Math.round(68 + ((9.0 - cm) / 1.5) * 22) };
  if (cm <= 10.5) return { zone: 'Moderate', pct: 50 };
  return { zone: 'Excessive', pct: 32 };
}

function classifyCadence(spm) {
  if (spm === null) return { zone: 'No Data', pct: 0 };
  if (spm >= 176 && spm <= 188) return { zone: 'Optimal', pct: 92 };
  if (spm >= 170) return { zone: 'Solid', pct: Math.round(72 + (spm - 170) * 3) };
  if (spm >= 162) return { zone: 'Developing', pct: Math.round(52 + (spm - 162) * 2.5) };
  return { zone: 'Overstriding Risk', pct: 35 };
}

function buildBiomechanicsAnalytics({ allWorkouts = [], garminVo2 = null, fitbitVo2 = null, dualAnalytics = null, labTests = [] }) {
  // Filter real running workouts (chronological oldest -> newest for trend charts)
  const runs = allWorkouts
    .filter((w) => w.type === 'Running' && w.distanceKm > 0)
    .map((w) => {
      const spd = w.avgSpeedMps;
      const economy = spd && w.avgHeartRate ? round((spd * 60) / w.avgHeartRate, 2) : null; // meters / beat
      const effFactor = w.avgPowerW && w.avgHeartRate ? round(w.avgPowerW / w.avgHeartRate, 2) : null; // W / bpm
      const speedPerWatt = spd && w.avgPowerW ? round((spd / w.avgPowerW) * 100, 2) : null; // cm/s per W
      return {
        ...w,
        runningEconomy: economy,
        efficiencyFactor: effFactor,
        speedPerWatt,
      };
    })
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const latestRun = runs.length > 0 ? runs[runs.length - 1] : null;
  const recentRuns = runs.slice(-5);
  const priorRuns = runs.length > 5 ? runs.slice(0, -5) : [];

  const stat = (getter, dec = 1) => {
    const vals = runs.map(getter).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const recVals = recentRuns.map(getter).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const priVals = priorRuns.map(getter).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const latest = latestRun ? getter(latestRun) : null;
    const mean = avg(vals);
    const recMean = avg(recVals);
    const priMean = avg(priVals);
    return {
      latest: latest !== null ? round(latest, dec) : null,
      avg: mean !== null ? round(mean, dec) : null,
      bestMin: vals.length ? round(Math.min(...vals), dec) : null,
      bestMax: vals.length ? round(Math.max(...vals), dec) : null,
      deltaRecentVsPrior: recMean !== null && priMean !== null ? round(recMean - priMean, dec) : null,
      count: vals.length,
    };
  };

  const gct = stat((r) => r.groundContactTimeMs, 1);
  const vo = stat((r) => r.verticalOscillationCm, 2);
  const vr = stat((r) => r.verticalRatioPct, 2);
  const cadence = stat((r) => r.cadence, 0);
  const stride = stat((r) => r.strideLengthM, 2);
  const power = stat((r) => r.avgPowerW, 0);
  const normPower = stat((r) => r.normPowerW, 0);
  const maxPower = stat((r) => r.maxPowerW, 0);
  const economy = stat((r) => r.runningEconomy, 2);
  const effFactor = stat((r) => r.efficiencyFactor, 2);
  const aerTE = stat((r) => r.aerobicTrainingEffect, 1);
  const anaTE = stat((r) => r.anaerobicTrainingEffect, 1);

  // Aggregate HR Zone Polarization & Power Zones across all runs
  const hrZones = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
  const pwrZones = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
  for (const r of runs) {
    if (r.hrZoneMinutes) {
      hrZones.zone1 += r.hrZoneMinutes.zone1 || 0;
      hrZones.zone2 += r.hrZoneMinutes.zone2 || 0;
      hrZones.zone3 += r.hrZoneMinutes.zone3 || 0;
      hrZones.zone4 += r.hrZoneMinutes.zone4 || 0;
      hrZones.zone5 += r.hrZoneMinutes.zone5 || 0;
    }
    if (r.powerZoneMinutes) {
      pwrZones.zone1 += r.powerZoneMinutes.zone1 || 0;
      pwrZones.zone2 += r.powerZoneMinutes.zone2 || 0;
      pwrZones.zone3 += r.powerZoneMinutes.zone3 || 0;
      pwrZones.zone4 += r.powerZoneMinutes.zone4 || 0;
      pwrZones.zone5 += r.powerZoneMinutes.zone5 || 0;
    }
  }
  const totalHrMin = hrZones.zone1 + hrZones.zone2 + hrZones.zone3 + hrZones.zone4 + hrZones.zone5;
  const totalPwrMin = pwrZones.zone1 + pwrZones.zone2 + pwrZones.zone3 + pwrZones.zone4 + pwrZones.zone5;
  const easyPct = totalHrMin > 0 ? Math.round(((hrZones.zone1 + hrZones.zone2) / totalHrMin) * 100) : null;
  const modPct = totalHrMin > 0 ? Math.round((hrZones.zone3 / totalHrMin) * 100) : null;
  const hardPct = totalHrMin > 0 ? Math.round(((hrZones.zone4 + hrZones.zone5) / totalHrMin) * 100) : null;

  // Dual-Device VO2 Max Consensus & Race Predictions
  const vo2Consensus =
    garminVo2 !== null && fitbitVo2 !== null
      ? round((garminVo2 + fitbitVo2) / 2, 1)
      : (garminVo2 ?? fitbitVo2 ?? null);

  const racePredictions = [
    { dist: '5K', meters: 5000 },
    { dist: '10K', meters: 10000 },
    { dist: 'Half Marathon', meters: 21097.5 },
    { dist: 'Marathon', meters: 42195 },
  ].map((d) => ({
    distance: d.dist,
    garminTime: predictRaceTimeFromVo2(garminVo2, d.meters),
    fitbitTime: predictRaceTimeFromVo2(fitbitVo2, d.meters),
    consensusTime: predictRaceTimeFromVo2(vo2Consensus, d.meters),
  }));

  // Biomechanical Fatigue & Injury Risk Engine (Garmin Running Dynamics + AuraSync Dual Analytics)
  const adv = (dualAnalytics && dualAnalytics.advanced) || {};
  const readiness = dualAnalytics && dualAnalytics.unifiedReadiness ? dualAnalytics.unifiedReadiness.score : null;
  const riskFactors = [];
  let riskPoints = 0;

  if (adv.acwr !== null && adv.acwr !== undefined && adv.acwr > 1.5) {
    riskPoints += 35;
    riskFactors.push({ level: 'high', factor: 'ACWR Spike', detail: `${adv.acwr}× chronic load (>1.5× injury zone)` });
  } else if (adv.acwr !== null && adv.acwr !== undefined && adv.acwr > 1.3) {
    riskPoints += 18;
    riskFactors.push({ level: 'mod', factor: 'Elevated Load', detail: `ACWR ${adv.acwr}× (above 1.3× sweet spot)` });
  }
  if (adv.sleepDebt7dMinutes !== null && adv.sleepDebt7dMinutes !== undefined && adv.sleepDebt7dMinutes >= 360) {
    riskPoints += 25;
    riskFactors.push({ level: 'high', factor: 'Sleep Debt', detail: `${(adv.sleepDebt7dMinutes / 60).toFixed(1)}h deficit over 7 nights (tissue repair impaired)` });
  } else if (adv.sleepDebt7dMinutes !== null && adv.sleepDebt7dMinutes !== undefined && adv.sleepDebt7dMinutes >= 180) {
    riskPoints += 12;
    riskFactors.push({ level: 'mod', factor: 'Mild Sleep Debt', detail: `${(adv.sleepDebt7dMinutes / 60).toFixed(1)}h deficit over 7 nights` });
  }
  if (adv.skinTempZScore !== null && adv.skinTempZScore !== undefined && adv.skinTempZScore >= 1.0) {
    riskPoints += 15;
    riskFactors.push({ level: 'mod', factor: 'Skin Temp Elevated', detail: `+${adv.skinTempDeltaC}°C (+${adv.skinTempZScore}σ systemic stress)` });
  }
  if (gct.deltaRecentVsPrior !== null && gct.deltaRecentVsPrior > 6) {
    riskPoints += 15;
    riskFactors.push({ level: 'mod', factor: 'GCT Drift', detail: `+${gct.deltaRecentVsPrior} ms longer contact time (neuromuscular fatigue)` });
  }
  if (vr.avg !== null && vr.avg > 9.3) {
    riskPoints += 10;
    riskFactors.push({ level: 'low', factor: 'Vertical Ratio', detail: `${vr.avg}% avg bounce — slight efficiency leak` });
  }
  if (cadence.avg !== null && cadence.avg < 168) {
    riskPoints += 10;
    riskFactors.push({ level: 'low', factor: 'Low Cadence', detail: `${cadence.avg} spm avg — mild overstriding risk` });
  }

  const injuryRiskScore = Math.min(100, riskPoints);
  const injuryRiskLevel = injuryRiskScore >= 50 ? 'High' : injuryRiskScore >= 25 ? 'Moderate' : 'Low';

  const gctClass = classifyGct(gct.avg);
  const vrClass = classifyVr(vr.avg);
  const voClass = classifyVo(vo.avg);
  const cadClass = classifyCadence(cadence.avg);

  const radarScores = {
    vo2Consensus: vo2Consensus !== null ? Math.min(100, Math.round((vo2Consensus / 65) * 100)) : 0,
    gctStiffness: gctClass.pct,
    verticalEfficiency: vrClass.pct,
    cadenceForm: cadClass.pct,
    aerobicPower: effFactor.avg !== null ? Math.min(100, Math.round((effFactor.avg / 2.2) * 100)) : 0,
    dualReadiness: readiness !== null ? readiness : 0,
  };

  return {
    runCount: runs.length,
    totalRunKm: round(runs.reduce((s, r) => s + (r.distanceKm || 0), 0), 1),
    metrics: {
      gct: { ...gct, ...gctClass },
      verticalOscillation: { ...vo, ...voClass },
      verticalRatio: { ...vr, ...vrClass },
      cadence: { ...cadence, ...cadClass },
      strideLength: stride,
      power,
      normPower,
      maxPower,
      runningEconomy: economy,
      efficiencyFactor: effFactor,
      aerobicTE: aerTE,
      anaerobicTE: anaTE,
    },
    vo2: {
      garmin: garminVo2,
      fitbit: fitbitVo2,
      consensus: vo2Consensus,
      fitbitLevel: adv.fitbitCardioFitnessLevel || null,
    },
    racePredictions,
    zones: {
      hr: hrZones,
      hrTotalMin: totalHrMin,
      power: pwrZones,
      powerTotalMin: totalPwrMin,
      polarization: { easyPct, modPct, hardPct },
    },
    fatigueRisk: {
      score: injuryRiskScore,
      level: injuryRiskLevel,
      factors: riskFactors,
    },
    radarScores,
    runsTimeline: runs,
  };
}

module.exports = { buildBiomechanicsAnalytics };
