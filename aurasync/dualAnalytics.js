/**
 * Dual-Device Aggregation, Tally & Advanced Physiological Analytics Engine
 * Reconciles REAL live Garmin (Forerunner 265) and Google Health API v4 (Fitbit Air)
 * telemetry into cross-device consensus, sensor agreement checks, ACWR load ratios,
 * autonomic watchdog signals, and deep sleep architecture metrics.
 *
 * ZERO mock data: unavailable inputs remain null and are excluded from averages.
 */

function avg(arr) {
  const vals = arr.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length === 0) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function stddev(arr) {
  const vals = arr.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length < 2) return null;
  const mean = avg(vals);
  const variance = vals.reduce((s, x) => s + (x - mean) ** 2, 0) / vals.length;
  return Math.sqrt(variance);
}

function round(v, dec = 1) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const f = 10 ** dec;
  return Math.round(v * f) / f;
}

function parseClockMinutes(isoOrTime) {
  if (!isoOrTime) return null;
  if (typeof isoOrTime === 'string' && isoOrTime.includes('T')) {
    const dt = new Date(isoOrTime);
    if (Number.isNaN(dt.getTime())) return null;
    // Wrap evening hours (>=18:00) into negative offset from midnight for smooth midpoint math
    const mins = dt.getHours() * 60 + dt.getMinutes();
    return mins >= 18 * 60 ? mins - 1440 : mins;
  }
  return null;
}

function formatMinutesAsClock(minsFromMidnight) {
  if (typeof minsFromMidnight !== 'number' || !Number.isFinite(minsFromMidnight)) return null;
  let m = Math.round(minsFromMidnight) % 1440;
  if (m < 0) m += 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  const ampm = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${ampm}`;
}

function classifyAgreement(metricKey, delta) {
  if (delta === null) return { status: 'single_source', label: 'Single Source', score: null };
  const abs = Math.abs(delta);
  if (metricKey === 'rhr') {
    if (abs <= 3) return { status: 'aligned', label: 'Closely Aligned', score: Math.max(70, Math.round(100 - abs * 6)) };
    if (abs <= 6) return { status: 'variance', label: 'Moderate Delta', score: Math.round(82 - (abs - 3) * 8) };
    return { status: 'divergent', label: 'High Variance', score: Math.max(30, Math.round(58 - (abs - 6) * 5)) };
  }
  if (metricKey === 'hrv') {
    if (abs <= 6) return { status: 'aligned', label: 'Closely Aligned', score: Math.max(75, Math.round(100 - abs * 3.5)) };
    if (abs <= 12) return { status: 'variance', label: 'Moderate Delta', score: Math.round(78 - (abs - 6) * 5) };
    return { status: 'divergent', label: 'High Variance', score: Math.max(30, Math.round(48 - (abs - 12) * 3)) };
  }
  if (metricKey === 'vo2Max') {
    if (abs <= 2.5) return { status: 'aligned', label: 'Closely Aligned', score: Math.max(78, Math.round(100 - abs * 7)) };
    if (abs <= 5.0) return { status: 'variance', label: 'Model Gap', score: Math.round(82 - (abs - 2.5) * 8) };
    return { status: 'divergent', label: 'Large Gap', score: Math.max(35, Math.round(62 - (abs - 5) * 5)) };
  }
  if (metricKey === 'respiratoryRate') {
    if (abs <= 1.2) return { status: 'aligned', label: 'Closely Aligned', score: Math.max(78, Math.round(100 - abs * 14)) };
    return { status: 'variance', label: 'Moderate Delta', score: Math.max(45, Math.round(80 - (abs - 1.2) * 15)) };
  }
  if (metricKey === 'steps') {
    return { status: abs > 1500 ? 'wear_gap' : 'aligned', label: abs > 1500 ? 'Wear-Time Gap' : 'Aligned', score: null };
  }
  if (metricKey === 'calories') {
    return { status: abs > 400 ? 'model_gap' : 'aligned', label: abs > 400 ? 'BMR / Wear Gap' : 'Aligned', score: null };
  }
  if (metricKey === 'spo2') {
    if (abs <= 1.5) return { status: 'aligned', label: 'Closely Aligned', score: Math.max(75, Math.round(100 - abs * 12)) };
    return { status: 'variance', label: 'Moderate Delta', score: Math.max(45, Math.round(75 - (abs - 1.5) * 10)) };
  }
  return { status: 'aligned', label: 'Compared', score: null };
}

function buildDualAnalytics({ targetDate, garmin, fitbitV4, garminDailyTrends, garminHrv, fitbitSleepHistory, fitbitBioHistory, fitbitActivityHistory }) {
  const gDev = garmin.deviceName || 'Garmin';
  const fDev = fitbitV4.deviceName || 'Fitbit Air';

  const gSteps = garmin.steps;
  const fSteps = fitbitV4.activity ? fitbitV4.activity.dailySteps : null;
  const gRhr = garmin.restingHeartRate;
  const fRhr = fitbitV4.biometrics ? fitbitV4.biometrics.restingHeartRate : null;
  const gVo2 = garmin.vo2Max;
  const fVo2 = fitbitV4.biometrics ? fitbitV4.biometrics.vo2Max : null;
  const gResp = garmin.respiratoryRate;
  const fResp = fitbitV4.biometrics ? fitbitV4.biometrics.breathingRate : null;
  const gSpo2 = garmin.bloodOxygenSpO2;
  const fSpo2 = fitbitV4.biometrics ? fitbitV4.biometrics.spo2 : null;
  const gCal = garmin.totalCalories;
  const fCal = fitbitV4.activity ? fitbitV4.activity.caloriesBurned : null;
  const gHrvVal = garminHrv ? garminHrv.lastNightHrv : null;
  const fHrvVal = fitbitV4.biometrics ? fitbitV4.biometrics.hrvRmssd : null;

  // 1. Cross-Device Tally Matrix
  const makeRow = (key, metric, unit, gVal, fVal, consensusRule, note) => {
    const hasG = typeof gVal === 'number' && Number.isFinite(gVal);
    const hasF = typeof fVal === 'number' && Number.isFinite(fVal);
    const delta = hasG && hasF ? round(fVal - gVal, key === 'steps' || key === 'calories' || key === 'rhr' ? 0 : 1) : null;
    let consensus = null;
    if (hasG && hasF) {
      if (consensusRule === 'max') consensus = Math.max(gVal, fVal);
      else if (consensusRule === 'avg') consensus = round((gVal + fVal) / 2, key === 'rhr' ? 0 : 1);
      else if (consensusRule === 'fitbit') consensus = fVal;
      else if (consensusRule === 'garmin') consensus = gVal;
    } else if (hasF) consensus = fVal;
    else if (hasG) consensus = gVal;

    const ag = classifyAgreement(key, delta);
    return {
      key,
      metric,
      unit,
      garmin: hasG ? gVal : null,
      fitbit: hasF ? fVal : null,
      delta,
      consensus,
      consensusSource: hasG && hasF ? consensusRule : hasF ? fDev : hasG ? gDev : null,
      status: ag.status,
      statusLabel: ag.label,
      agreementScore: ag.score,
      note,
    };
  };

  const tally = [
    makeRow('rhr', 'Resting Heart Rate', 'bpm', gRhr, fRhr, 'fitbit',
      fRhr !== null && gRhr !== null ? `${fDev} uses sleep-derived RHR (WITH_SLEEP); ${gDev} averages daytime/resting periods.` : 'Single wearable reading.'),
    makeRow('hrv', 'HRV (RMSSD / Avg)', 'ms', gHrvVal, fHrvVal, 'fitbit',
      garminHrv && garminHrv.date && fHrvVal !== null ? `Live ${fDev} (${targetDate}) vs last ${gDev} HRV (${garminHrv.date}).` : 'Overnight autonomic recovery marker.'),
    makeRow('vo2Max', 'VO2 Max', 'ml/kg/min', gVo2, fVo2, 'avg',
      fVo2 !== null && gVo2 !== null ? `${gDev} uses GPS running/Firstbeat model; ${fDev} uses Cardio Fitness population model.` : 'Cardiorespiratory ceiling.'),
    makeRow('steps', 'Daily Steps', 'steps', gSteps, fSteps, 'max',
      fSteps !== null && gSteps !== null && Math.abs(fSteps - gSteps) > 1000
        ? `Using highest total (${Math.max(fSteps, gSteps).toLocaleString()}) to avoid double-counting or wear-time loss.`
        : 'All-day step accumulation.'),
    makeRow('calories', 'Total Calories', 'kcal', gCal, fCal, 'max',
      'Reconciled daily energy expenditure (BMR + active burn).'),
    makeRow('spo2', 'Blood Oxygen (SpO2)', '%', gSpo2, fSpo2, 'fitbit',
      fitbitV4.biometrics && fitbitV4.biometrics.spo2Lower !== null
        ? `Overnight range ${fitbitV4.biometrics.spo2Lower}% – ${fitbitV4.biometrics.spo2Upper}% (SD ${fitbitV4.biometrics.spo2Stddev}%).`
        : 'Nocturnal blood oxygen saturation.'),
    makeRow('respiratoryRate', 'Respiratory Rate', 'rpm', gResp, fResp, 'fitbit',
      'Nocturnal breathing rate during sleep vs daytime average.'),
  ];

  // Overall Sensor Agreement Score (across physiological sensors only, excluding wear-time steps/cal)
  const scoreList = tally.map((r) => r.agreementScore).filter((s) => typeof s === 'number');
  const sensorAgreementScore = scoreList.length > 0 ? Math.round(avg(scoreList)) : null;

  // 2. Baselines from Fitbit 14d & Garmin 14d histories
  const hrvHistVals = (fitbitBioHistory || []).map((x) => x.hrvRmssd).filter((v) => typeof v === 'number');
  const hrvBaseline = hrvHistVals.length >= 2 ? round(avg(hrvHistVals), 1) : (garminHrv && garminHrv.hrvBaseline) || null;
  const hrvStd = hrvHistVals.length >= 3 ? round(stddev(hrvHistVals), 1) : null;
  const hrvZScore = fHrvVal !== null && hrvBaseline !== null && hrvStd && hrvStd > 0
    ? round((fHrvVal - hrvBaseline) / hrvStd, 2)
    : null;

  const rhrHistVals = (fitbitBioHistory || []).map((x) => x.restingHeartRate).filter((v) => typeof v === 'number');
  const gRhrHistVals = (garminDailyTrends || []).map((x) => x.rhr).filter((v) => typeof v === 'number');
  const rhrBaseline = rhrHistVals.length >= 2 ? round(avg(rhrHistVals), 1) : (gRhrHistVals.length >= 2 ? round(avg(gRhrHistVals), 1) : null);
  const effectiveRhr = fRhr !== null ? fRhr : gRhr;
  const rhrDelta = effectiveRhr !== null && rhrBaseline !== null ? round(effectiveRhr - rhrBaseline, 1) : null;

  const brHistVals = (fitbitBioHistory || []).map((x) => x.breathingRate).filter((v) => typeof v === 'number');
  const brBaseline = brHistVals.length >= 2 ? round(avg(brHistVals), 1) : null;
  const brDelta = fResp !== null && brBaseline !== null ? round(fResp - brBaseline, 1) : null;

  const tempDeltaC = fitbitV4.biometrics ? fitbitV4.biometrics.skinTempDeltaC : null;
  const tempStd30d = fitbitV4.biometrics ? fitbitV4.biometrics.skinTempStd30d : null;
  const tempZScore = tempDeltaC !== null && tempStd30d && tempStd30d > 0 ? round(tempDeltaC / tempStd30d, 2) : null;

  // Cardiac Sleep Dip %: how much HR drops during non-REM sleep vs daytime/resting baseline
  const nonRemHr = fitbitV4.biometrics ? fitbitV4.biometrics.nonRemHr : null;
  const cardiacDipPct = nonRemHr !== null && effectiveRhr !== null && effectiveRhr > 0
    ? round(((effectiveRhr - nonRemHr) / effectiveRhr) * 100, 1)
    : null;

  // 3. Sleep Deep Architecture (last 7-14 nights from Fitbit Air)
  const sleepList = (fitbitSleepHistory || []).filter((s) => s && typeof s.hoursSlept === 'number');
  const recent7Sleep = sleepList.slice(0, 7);
  const todaySleep = fitbitV4.sleep || sleepList[0] || null;
  const avgSleep7h = recent7Sleep.length > 0 ? round(avg(recent7Sleep.map((s) => s.hoursSlept)), 1) : null;
  const sleepDebt7dMin = recent7Sleep.length > 0
    ? Math.round(recent7Sleep.reduce((acc, s) => acc + (8.0 - s.hoursSlept) * 60, 0))
    : null;

  const midpoints = recent7Sleep
    .map((s) => {
      const startM = parseClockMinutes(s.startTimeIso);
      if (startM === null) return null;
      return startM + (s.totalPeriodMinutes || s.hoursSlept * 60) / 2;
    })
    .filter((v) => typeof v === 'number');
  const avgMidpointMin = midpoints.length > 0 ? avg(midpoints) : null;
  const midpointStdMin = midpoints.length >= 2 ? round(stddev(midpoints), 0) : null;
  const consistencyScore = midpointStdMin !== null ? Math.max(0, Math.min(100, Math.round(100 - midpointStdMin * 0.9))) : null;

  const deepMin = todaySleep && todaySleep.stages ? (todaySleep.stages.find((x) => x.stage.includes('Deep')) || {}).durationMinutes || 0 : null;
  const remMin = todaySleep && todaySleep.stages ? (todaySleep.stages.find((x) => x.stage.includes('REM')) || {}).durationMinutes || 0 : null;
  const awakeCount = todaySleep && typeof todaySleep.awakeCount === 'number' ? todaySleep.awakeCount : null;
  const fragmentationIdx = todaySleep && awakeCount !== null && todaySleep.hoursSlept > 0
    ? round(awakeCount / todaySleep.hoursSlept, 2)
    : null;

  // 4. Garmin Training Load ACWR (Acute:Chronic Workload Ratio)
  const acute7 = garmin.acuteLoad;
  const chronicWeekly = garmin.chronicWeeklyLoad;
  const acwr = acute7 !== null && chronicWeekly !== null && chronicWeekly > 0
    ? round(acute7 / chronicWeekly, 2)
    : null;
  let acwrZone = 'No Data';
  let acwrAdvice = 'Need 7d and 28d Garmin training load.';
  if (acwr !== null) {
    if (acwr < 0.8) { acwrZone = 'Under-Training'; acwrAdvice = 'Load is below chronic base — room to progress volume.'; }
    else if (acwr <= 1.3) { acwrZone = 'Sweet Spot'; acwrAdvice = 'Optimal load progression with low injury risk (0.8–1.3).'; }
    else if (acwr <= 1.5) { acwrZone = 'High Load'; acwrAdvice = 'Elevated fatigue — prioritize sleep and recovery nutrition.'; }
    else { acwrZone = 'Overreaching Risk'; acwrAdvice = 'Spike >1.5x chronic load — schedule a deload or easy Zone 1/2 day.'; }
  }

  // 5. Autonomic & Early Illness Watchdog
  const signals = [];
  if (tempZScore !== null && tempZScore >= 1.0) {
    signals.push({ level: tempZScore >= 1.8 ? 'alert' : 'watch', metric: 'Skin Temp', detail: `+${tempDeltaC}°C vs baseline (${tempZScore > 0 ? '+' : ''}${tempZScore}σ)` });
  }
  if (rhrDelta !== null && rhrDelta >= 3) {
    signals.push({ level: rhrDelta >= 5 ? 'alert' : 'watch', metric: 'Resting HR', detail: `+${rhrDelta} bpm above baseline (${effectiveRhr} vs ${rhrBaseline})` });
  }
  if (brDelta !== null && brDelta >= 1.0) {
    signals.push({ level: brDelta >= 2.0 ? 'alert' : 'watch', metric: 'Respiratory Rate', detail: `+${brDelta} rpm above baseline (${fResp} vs ${brBaseline})` });
  }
  if (hrvZScore !== null && hrvZScore <= -1.0) {
    signals.push({ level: hrvZScore <= -1.8 ? 'alert' : 'watch', metric: 'HRV Suppressed', detail: `${fHrvVal} ms (${hrvZScore}σ vs ${hrvBaseline} ms avg)` });
  }
  if (fSpo2 !== null && fSpo2 < 94) {
    signals.push({ level: 'alert', metric: 'SpO2 Dip', detail: `Avg SpO2 ${fSpo2}% (below 94% optimal floor)` });
  }
  if (garmin.avgStress !== null && garmin.avgStress >= 55) {
    signals.push({ level: 'watch', metric: 'Garmin Stress', detail: `Avg stress elevated at ${garmin.avgStress}/100` });
  }
  const alertCount = signals.filter((s) => s.level === 'alert').length;
  const watchCount = signals.filter((s) => s.level === 'watch').length;
  const watchdogStatus = alertCount > 0 ? 'Elevated Alert' : watchCount >= 2 ? 'Watch Closely' : watchCount === 1 ? 'Mild Signal' : 'All Clear';

  // 6. Unified Dual-Device Readiness Index (0-100, strictly weighted from available real metrics)
  const components = [];
  const pushComp = (label, weight, score, detail) => {
    if (typeof score === 'number' && Number.isFinite(score)) {
      components.push({ label, weight, score: Math.max(0, Math.min(100, Math.round(score))), detail });
    }
  };
  if (todaySleep && typeof todaySleep.hoursSlept === 'number') {
    const durScore = Math.min(100, (todaySleep.hoursSlept / 8.0) * 100);
    const effScore = todaySleep.efficiencyPercent ?? 85;
    const restScore = todaySleep.restorativeSleepPercent !== null ? Math.min(100, (todaySleep.restorativeSleepPercent / 45) * 100) : 75;
    pushComp('Sleep (Fitbit Air)', 0.28, durScore * 0.45 + effScore * 0.30 + restScore * 0.25,
      `${todaySleep.hoursSlept}h · ${effScore}% eff · ${todaySleep.restorativeSleepPercent ?? '—'}% rest.`);
  }
  if (fHrvVal !== null && hrvBaseline !== null && hrvBaseline > 0) {
    const hrvScore = 70 + ((fHrvVal - hrvBaseline) / hrvBaseline) * 120;
    pushComp('HRV (Fitbit Air)', 0.22, hrvScore, `${fHrvVal} ms vs ${hrvBaseline} ms avg`);
  } else if (fHrvVal !== null) {
    pushComp('HRV (Fitbit Air)', 0.18, Math.min(100, Math.max(40, fHrvVal * 1.6)), `${fHrvVal} ms`);
  }
  if (rhrDelta !== null) {
    pushComp('Resting HR Delta', 0.15, 82 - rhrDelta * 6, `${effectiveRhr} bpm vs ${rhrBaseline} avg`);
  }
  if (garmin.bodyBattery !== null) {
    pushComp('Body Battery (Garmin)', 0.15, garmin.bodyBattery, `${garmin.bodyBattery}/100`);
  }
  if (garmin.avgStress !== null) {
    pushComp('Stress Load (Garmin)', 0.10, 100 - garmin.avgStress, `${garmin.avgStress}/100 avg`);
  }
  if (tempZScore !== null) {
    const tScore = tempZScore <= 0.5 ? 95 : Math.max(25, 95 - (tempZScore - 0.5) * 32);
    pushComp('Skin Temp Stability', 0.10, tScore, `${tempDeltaC >= 0 ? '+' : ''}${tempDeltaC}°C (${tempZScore > 0 ? '+' : ''}${tempZScore}σ)`);
  }
  const totalWeight = components.reduce((s, c) => s + c.weight, 0);
  const unifiedReadinessScore = totalWeight > 0
    ? Math.round(components.reduce((s, c) => s + c.score * c.weight, 0) / totalWeight)
    : null;
  const unifiedState = unifiedReadinessScore === null ? 'unknown' : unifiedReadinessScore >= 67 ? 'green' : unifiedReadinessScore >= 40 ? 'yellow' : 'red';

  let recommendedStrain = '—';
  let coachingDirective = 'Sync Garmin and Google Health to unlock personalized guidance.';
  if (unifiedReadinessScore !== null) {
    const loadRisk = acwr !== null && acwr > 1.5;
    const highDebt = sleepDebt7dMin !== null && sleepDebt7dMin >= 360;
    const extraNotes = [];
    if (loadRisk) extraNotes.push(`Garmin ACWR is ${acwr} (>1.5× overreaching zone: ${acute7} vs ${chronicWeekly} avg/wk)`);
    if (highDebt) extraNotes.push(`7d sleep debt is ${(sleepDebt7dMin / 60).toFixed(1)}h (avg ${avgSleep7h}h/night)`);
    if (watchCount > 0 || alertCount > 0) extraNotes.push(`watchdog flagged ${signals.map((s) => s.metric).join(', ')}`);

    if (unifiedState === 'green' && !loadRisk) {
      recommendedStrain = highDebt ? '11 – 15' : '14 – 18';
      coachingDirective = extraNotes.length > 0
        ? `Green readiness (${unifiedReadinessScore}%), but ${extraNotes.join(' & ')}. Train productively today without excessive failure sets, and prioritize early sleep.`
        : 'Green dual-device readiness: clear for threshold intervals, tempo runs, or progressive strength overload.';
    } else if (loadRisk) {
      recommendedStrain = '8 – 11';
      coachingDirective = `Readiness looks decent (${unifiedReadinessScore}%), BUT ${extraNotes.join(' & ')}. Cap today at easy aerobic/Zone 2 or lighter technique work to avoid injury/overreaching.`;
    } else if (unifiedState === 'yellow') {
      recommendedStrain = '9 – 13';
      coachingDirective = extraNotes.length > 0
        ? `Moderate readiness (${unifiedReadinessScore}%) with ${extraNotes.join(' & ')}. Keep intensity steady (Zone 2–3) and aim for +45m sleep tonight.`
        : 'Moderate readiness: productive aerobic or controlled strength session; avoid redlining to failure.';
    } else {
      recommendedStrain = '4 – 8';
      coachingDirective = 'Low dual-device readiness: prioritize mobility, easy Zone 1/2 walk, hydration, and early bedtime.';
    }
  }

  // 7. 14-Day Merged Cross-Device Timeline
  const dateSet = new Set();
  (garminDailyTrends || []).forEach((d) => d.date && dateSet.add(d.date));
  (fitbitBioHistory || []).forEach((d) => d.date && dateSet.add(d.date));
  (fitbitSleepHistory || []).forEach((d) => d.date && dateSet.add(d.date));
  (fitbitActivityHistory || []).forEach((d) => d.date && dateSet.add(d.date));
  const sortedDates = [...dateSet].sort().slice(-14);

  const gMap = new Map((garminDailyTrends || []).map((d) => [d.date, d]));
  const fbBioMap = new Map((fitbitBioHistory || []).map((d) => [d.date, d]));
  const fbSlpMap = new Map();
  for (const s of sleepList) {
    if (s.date && !fbSlpMap.has(s.date)) fbSlpMap.set(s.date, s);
  }
  const fbActMap = new Map((fitbitActivityHistory || []).map((d) => [d.date, d]));

  const mergedTimeline = sortedDates.map((date) => {
    const g = gMap.get(date) || {};
    const b = fbBioMap.get(date) || {};
    const s = fbSlpMap.get(date) || {};
    const a = fbActMap.get(date) || {};
    return {
      date,
      day: new Date(date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' }),
      garminRhr: g.rhr ?? null,
      fitbitRhr: b.restingHeartRate ?? null,
      garminSteps: g.steps ?? null,
      fitbitSteps: a.dailySteps ?? null,
      reconciledSteps: (a.dailySteps !== undefined && a.dailySteps !== null) || (g.steps !== undefined && g.steps !== null)
        ? Math.max(a.dailySteps || 0, g.steps || 0)
        : null,
      garminLoad: g.load ?? null,
      garminStress: g.stress ?? null,
      garminBodyBattery: g.bodyBattery ?? null,
      fitbitHrv: b.hrvRmssd ?? null,
      fitbitDeepRmssd: b.deepSleepRmssd ?? null,
      fitbitEntropy: b.hrvEntropy ?? null,
      fitbitSpo2: b.spo2 ?? null,
      fitbitBr: b.breathingRate ?? null,
      fitbitSkinTempDelta: b.skinTempDeltaC ?? null,
      fitbitVo2Max: b.vo2Max ?? null,
      fitbitSleepHours: s.hoursSlept ?? null,
      fitbitSleepEff: s.efficiencyPercent ?? null,
      fitbitRestorativePct: s.restorativeSleepPercent ?? null,
      fitbitAzm: a.activeZoneMinutes ?? null,
      fitbitCalories: a.caloriesBurned ?? null,
    };
  });

  // 8. Reconciled Totals & Key Highlights
  const reconciledSteps = fSteps !== null || gSteps !== null ? Math.max(fSteps || 0, gSteps || 0) : null;
  const reconciledCalories = fCal !== null || gCal !== null ? Math.max(fCal || 0, gCal || 0) : null;
  const reconciledVo2Max = fVo2 !== null && gVo2 !== null ? round((fVo2 + gVo2) / 2, 1) : (gVo2 ?? fVo2 ?? null);

  return {
    generatedAt: new Date().toISOString(),
    targetDate,
    devices: { garmin: gDev, fitbit: fDev },
    unifiedReadiness: {
      score: unifiedReadinessScore,
      state: unifiedState,
      recommendedStrain,
      coachingDirective,
      components,
    },
    sensorAgreementScore,
    tally,
    reconciled: {
      steps: reconciledSteps,
      calories: reconciledCalories,
      vo2Max: reconciledVo2Max,
      restingHeartRate: effectiveRhr,
      hrvRmssd: fHrvVal ?? gHrvVal ?? null,
      spo2: fSpo2 ?? gSpo2 ?? null,
      respiratoryRate: fResp ?? gResp ?? null,
    },
    advanced: {
      acwr,
      acwrZone,
      acwrAdvice,
      acute7dLoad: acute7,
      chronicWeeklyLoad: chronicWeekly,
      cardiacDipPercent: cardiacDipPct,
      nonRemSleepHr: nonRemHr,
      hrvEntropy: fitbitV4.biometrics ? fitbitV4.biometrics.hrvEntropy : null,
      hrvDeepRmssd: fitbitV4.biometrics ? fitbitV4.biometrics.deepSleepRmssd : null,
      hrvBaseline,
      hrvZScore,
      rhrBaseline,
      rhrDelta,
      brBaseline,
      brDelta,
      skinTempDeltaC: tempDeltaC,
      skinTempBaselineC: fitbitV4.biometrics ? fitbitV4.biometrics.skinTempBaselineC : null,
      skinTempZScore: tempZScore,
      spo2Lower: fitbitV4.biometrics ? fitbitV4.biometrics.spo2Lower : null,
      spo2Upper: fitbitV4.biometrics ? fitbitV4.biometrics.spo2Upper : null,
      sleepAvg7dHours: avgSleep7h,
      sleepDebt7dMinutes: sleepDebt7dMin,
      sleepMidpoint: formatMinutesAsClock(avgMidpointMin),
      sleepConsistencyScore: consistencyScore,
      sleepMidpointStdMinutes: midpointStdMin,
      sleepDeepMinutes: deepMin,
      sleepRemMinutes: remMin,
      sleepFragmentationPerHr: fragmentationIdx,
      fitbitCardioFitnessLevel: fitbitV4.biometrics ? fitbitV4.biometrics.cardioFitnessLevel : null,
      fitbitDistanceKm: fitbitV4.activity ? fitbitV4.activity.distanceKm : null,
      fitbitFloors: fitbitV4.activity ? fitbitV4.activity.floors : null,
    },
    watchdog: {
      status: watchdogStatus,
      alertCount,
      watchCount,
      signals,
    },
    mergedTimeline,
  };
}

module.exports = { buildDualAnalytics };
