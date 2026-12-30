/**
 * Real-data Physiological Calculators (Recovery, Strain, Optimal Strain Target)
 * Handles nullable inputs honestly — never substitutes fake defaults for missing telemetry.
 */

function calculateRecoveryScore(params) {
  const { hrvRmssd, hrvBaseline, restingHeartRate, rhrBaseline, sleepPerformance } = params;

  const components = [];

  if (typeof hrvRmssd === 'number' && typeof hrvBaseline === 'number' && hrvBaseline > 0) {
    const hrvRatio = hrvRmssd / hrvBaseline;
    const hrvScore = Math.min(100, Math.max(0, 50 + (hrvRatio - 1) * 75));
    components.push({ weight: 0.45, score: hrvScore });
  }

  if (typeof restingHeartRate === 'number' && typeof rhrBaseline === 'number' && rhrBaseline > 0) {
    const rhrDelta = restingHeartRate - rhrBaseline;
    const rhrScore = Math.min(100, Math.max(0, 50 - rhrDelta * 6));
    components.push({ weight: 0.30, score: rhrScore });
  }

  if (typeof sleepPerformance === 'number') {
    const sleepScore = Math.min(100, Math.max(0, sleepPerformance));
    components.push({ weight: 0.25, score: sleepScore });
  }

  if (components.length === 0) {
    return {
      score: null,
      state: 'unknown',
      advice: 'Insufficient live biometric readings (RHR/HRV/Sleep) to compute a recovery score.',
    };
  }

  const totalWeight = components.reduce((s, c) => s + c.weight, 0);
  const rawScore = components.reduce((s, c) => s + c.score * (c.weight / totalWeight), 0);
  const score = Math.round(Math.min(99, Math.max(1, rawScore)));

  let state = 'yellow';
  let advice = '';

  if (score >= 67) {
    state = 'green';
    advice = 'Prime recovery based on your live baseline metrics. Good readiness for higher training load.';
  } else if (score >= 34) {
    state = 'yellow';
    advice = 'Moderate recovery based on your live baseline metrics. Steady aerobic or maintenance training fits well.';
  } else {
    state = 'red';
    advice = 'Low recovery relative to your baseline. Prioritize sleep, hydration, and lighter activity.';
  }

  return { score, state, advice };
}

function calculateDayStrain(zoneMinutes, activeCalories) {
  const z1 = zoneMinutes?.zone1 || 0;
  const z2 = zoneMinutes?.zone2 || 0;
  const z3 = zoneMinutes?.zone3 || 0;
  const z4 = zoneMinutes?.zone4 || 0;
  const z5 = zoneMinutes?.zone5 || 0;
  const totalZoneMin = z1 + z2 + z3 + z4 + z5;

  if (totalZoneMin === 0 && (!activeCalories || activeCalories <= 0)) {
    return null;
  }

  const weightedMinutes = z1 * 0.8 + z2 * 1.5 + z3 * 3.2 + z4 * 6.5 + z5 * 13.0;
  const calorieFactor = Math.min(1.5, (activeCalories || 0) / 800);
  const normalizedLoad = (weightedMinutes > 0 ? weightedMinutes : (activeCalories || 0) / 12) * (0.8 + 0.2 * calorieFactor) / 85;
  const strain = 21 * (1 - Math.exp(-normalizedLoad * 0.28));

  return Math.min(20.9, Math.max(0, Number(strain.toFixed(1))));
}

function calculateOptimalStrainTarget(recoveryScore) {
  if (typeof recoveryScore !== 'number') return { min: null, max: null };
  if (recoveryScore >= 80) return { min: 14.5, max: 18.2 };
  if (recoveryScore >= 67) return { min: 13.0, max: 16.5 };
  if (recoveryScore >= 50) return { min: 10.5, max: 14.0 };
  if (recoveryScore >= 34) return { min: 8.5, max: 11.5 };
  return { min: 5.0, max: 8.0 };
}

module.exports = {
  calculateRecoveryScore,
  calculateDayStrain,
  calculateOptimalStrainTarget,
};
