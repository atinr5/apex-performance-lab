/**
 * Apex Lab + AuraSync — Unified Real-Data AI Intelligence & Coaching Engine
 *
 * Powers AI across ALL features:
 *   - Overview (Daily Briefing & Injury/Load Risk)
 *   - AuraSync (Physiological Diagnosis)
 *   - Workout Log (Training Audit & Per-Session Analysis)
 *   - Exercises (Insights & Next-Session Suggestion)
 *   - Biomechanics (VO2 Max Trend & Running Economy Report)
 *   - Training Plan (Personalized 7-Day AI Microcycle Generator)
 *   - Athletes Roster (Athlete Snapshot & Risk Classification)
 *   - Strava Sync (Sync & Consistency Analysis)
 *   - Global AI Coach Chat Copilot
 *
 * Uses Gemini AI (if geminiApiKey / GEMINI_API_KEY is set), OpenAI (if openaiApiKey / OPENAI_API_KEY is set),
 * or a rich deterministic Local AI Coaching Engine built strictly on real data.
 */

async function callLLM(systemPrompt, userPrompt, config = {}, opts = {}) {
  const geminiKey = config.geminiApiKey || process.env.GEMINI_API_KEY || '';
  const openaiKey = config.openaiApiKey || process.env.OPENAI_API_KEY || '';

  if (geminiKey) {
    const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];
    for (const model of models) {
      try {
        const genConfig = { temperature: opts.temperature ?? 0.3 };
        if (opts.jsonMode) genConfig.responseMimeType = 'application/json';
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            signal: AbortSignal.timeout(15000),
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey,
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ parts: [{ text: userPrompt }] }],
              generationConfig: genConfig,
            }),
          }
        );
        if (resp.ok) {
          const data = await resp.json();
          const text =
            data.candidates &&
            data.candidates[0] &&
            data.candidates[0].content &&
            data.candidates[0].content.parts &&
            data.candidates[0].content.parts[0] &&
            data.candidates[0].content.parts[0].text;
          if (text) return { text: text.trim(), provider: `Gemini AI (${model})` };
        } else {
          const errTxt = await resp.text().catch(() => '');
          console.warn(`Gemini (${model}) HTTP ${resp.status}:`, errTxt.slice(0, 160));
        }
      } catch (e) {
        console.warn(`Gemini (${model}) call error:`, e.message);
      }
    }
  }

  if (openaiKey) {
    try {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.3,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (text) return { text: text.trim(), provider: 'OpenAI' };
      }
    } catch (e) {
      console.warn('OpenAI call fallback:', e.message);
    }
  }

  return null;
}

function summarizeContext(ctx = {}) {
  const athlete = ctx.athlete || {};
  const sessions = Array.isArray(athlete.sessions) ? athlete.sessions : [];
  const labTests = Array.isArray(athlete.labTests) ? athlete.labTests : [];
  const aura = ctx.auraSync || {};
  const rec = aura.recovery || {};
  const garmin = aura.garmin || {};
  const exercises = ctx.exercises || {};

  const nowTs = Date.now();
  const s7 = sessions.filter((s) => s.date && Date.parse(s.date) >= nowTs - 7 * 864e5);
  const s28 = sessions.filter((s) => s.date && Date.parse(s.date) >= nowTs - 28 * 864e5);
  const load7 = s7.reduce((sum, s) => sum + (Number(s.load) || 0), 0);
  const load28 = s28.reduce((sum, s) => sum + (Number(s.load) || 0), 0);
  const chronicWk = load28 / 4;
  const acwr = chronicWk > 0 ? Number((load7 / chronicWk).toFixed(2)) : null;

  const runDist28 = s28
    .filter((s) => s.discipline === 'Running')
    .reduce((sum, s) => sum + (Number(s.distance) || 0), 0);
  const strengthCount28 = s28.filter((s) => s.discipline === 'Strength').length;
  const runCount28 = s28.filter((s) => s.discipline === 'Running').length;
  const mergedCount = sessions.filter(
    (s) => (Array.isArray(s.sources) && s.sources.length > 1) || (s.garminId && s.stravaId)
  ).length;

  const vo2Hist = (garmin.vo2MaxHistory && garmin.vo2MaxHistory.length)
    ? garmin.vo2MaxHistory
    : labTests.filter((t) => typeof t.vo2Max === 'number').map((t) => ({ date: t.date, value: t.vo2Max })).reverse();
  const vo2Latest = vo2Hist.length ? vo2Hist[vo2Hist.length - 1].value : (garmin.vo2Max ?? null);
  const vo2First = vo2Hist.length ? vo2Hist[0].value : null;
  const vo2Delta = vo2Latest !== null && vo2First !== null ? Number((vo2Latest - vo2First).toFixed(1)) : null;

  const muscleDist = Array.isArray(exercises.muscleDistribution) ? [...exercises.muscleDistribution].sort((a, b) => b.sets - a.sets) : [];
  const topMuscle = muscleDist[0] || null;
  const lowMuscle = muscleDist.length > 1 ? muscleDist[muscleDist.length - 1] : null;

  const recovery = typeof rec.score === 'number' ? rec.score : (typeof athlete.readiness === 'number' ? athlete.readiness : null);
  const rhr = typeof rec.restingHeartRate === 'number' ? rec.restingHeartRate : (typeof athlete.restingHr === 'number' ? athlete.restingHr : null);
  const rhrBase = typeof rec.rhrBaseline === 'number' ? rec.rhrBaseline : null;
  const hrv = typeof rec.hrvRmssd === 'number' ? rec.hrvRmssd : (typeof athlete.hrv === 'number' ? athlete.hrv : null);

  return {
    athleteName: athlete.name || aura.athleteName || 'Athlete',
    recovery,
    recoveryState: rec.state || (recovery === null ? 'unknown' : recovery >= 67 ? 'green' : recovery >= 34 ? 'yellow' : 'red'),
    rhr,
    rhrBase,
    hrv,
    hrvDate: rec.hrvDate || null,
    stress: garmin.avgStress ?? null,
    bodyBattery: garmin.bodyBattery ?? null,
    steps: garmin.steps ?? null,
    sleepHours: aura.sleep ? aura.sleep.hoursSlept : null,
    load7: Math.round(load7),
    chronicWk: Math.round(chronicWk),
    acwr,
    totalSessions: sessions.length,
    sessions7: s7.length,
    sessions28: s28.length,
    runCount28,
    strengthCount28,
    runDist28: Number(runDist28.toFixed(1)),
    mergedCount,
    vo2Latest,
    vo2Delta,
    vo2Points: vo2Hist.length,
    vo2Hist,
    topMuscle,
    lowMuscle,
    uniqueExercises: exercises.uniqueExercises || 0,
    totalExerciseLogs: exercises.totalLogs || 0,
    sessions,
    s28,
    labTests,
  };
}

function buildFeatureBriefing(feature, ctx) {
  const s = summarizeContext(ctx);
  const cards = [];

  if (feature === 'overview') {
    const verdict =
      s.recovery === null
        ? 'Connect Data'
        : s.acwr !== null && s.acwr > 1.5 && s.recovery < 50
        ? 'Prioritize Recovery'
        : s.recovery >= 67 && (s.acwr === null || s.acwr <= 1.3)
        ? 'Ready to Push'
        : 'Maintain & Easy Aerobic';
    cards.push({
      tone: verdict === 'Ready to Push' ? 'emerald' : verdict === 'Prioritize Recovery' ? 'rose' : 'amber',
      label: 'Today’s Verdict',
      title: verdict,
      text: s.recovery !== null
        ? `Recovery is ${s.recovery}%${s.rhr !== null && s.rhrBase !== null ? ` (RHR ${s.rhr} vs ${s.rhrBase} bpm avg)` : ''}${s.acwr !== null ? ` with ACWR ${s.acwr}` : ''}. ${verdict === 'Prioritize Recovery' ? 'Dial back intensity today — favor mobility, walking, or short Zone 2.' : verdict === 'Ready to Push' ? 'Autonomic readiness and workload balance support quality threshold or heavy strength.' : 'Stick to controlled aerobic volume or technique-focused lifting.'}`
        : 'Sync Garmin or Strava to generate your personalized daily readiness verdict.',
    });
    if (s.acwr !== null) {
      cards.push({
        tone: s.acwr > 1.3 ? 'rose' : s.acwr < 0.8 ? 'amber' : 'emerald',
        label: 'Load & Injury Risk',
        title: s.acwr > 1.5 ? 'Elevated Spike' : s.acwr > 1.3 ? 'Overreaching Watch' : s.acwr < 0.8 ? 'Underloading' : 'Sweet Spot',
        text: `7-day load is ${s.load7} AU vs 28-day weekly avg ${s.chronicWk} AU (ratio ${s.acwr}). ${s.acwr > 1.3 ? 'Target a 20–30% lighter week or extra recovery day to keep tissues resilient.' : 'Workload progression sits in a sustainable adaptation window.'}`,
      });
    }
    if (s.vo2Latest !== null) {
      cards.push({
        tone: s.vo2Delta !== null && s.vo2Delta > 0 ? 'sky' : 'slate',
        label: 'Aerobic Momentum',
        title: `VO2 Max ${s.vo2Latest}${s.vo2Delta !== null ? ` (${s.vo2Delta >= 0 ? '+' : ''}${s.vo2Delta})` : ''}`,
        text: `${s.vo2Points} Garmin MaxMet readings tracked. ${s.vo2Delta !== null && s.vo2Delta > 0 ? `Up +${s.vo2Delta} ml/kg/min across your recent block — aerobic conditioning is responding strongly.` : 'Keep pairing consistent Zone 2 mileage with one weekly threshold session.'}`,
      });
    }
    if (s.lowMuscle && s.topMuscle) {
      cards.push({
        tone: 'violet',
        label: 'Strength Balance',
        title: `Boost ${s.lowMuscle.muscleGroup}`,
        text: `From ${s.totalExerciseLogs} real Strava exercise logs: ${s.topMuscle.muscleGroup} leads (${s.topMuscle.sets} sets) while ${s.lowMuscle.muscleGroup} lags (${s.lowMuscle.sets} sets). Add 1–2 accessories next lift.`,
      });
    }
  } else if (feature === 'aurasync') {
    cards.push({
      tone: s.recoveryState === 'green' ? 'emerald' : s.recoveryState === 'red' ? 'rose' : 'amber',
      label: 'Physiological Diagnosis',
      title: s.recovery !== null ? `${s.recovery}% Readiness` : 'Partial Telemetry',
      text: `${s.rhr !== null ? `RHR ${s.rhr} bpm${s.rhrBase !== null ? ` (${Number((s.rhr - s.rhrBase).toFixed(1)) >= 0 ? '+' : ''}${Number((s.rhr - s.rhrBase).toFixed(1))} vs avg)` : ''}. ` : ''}${s.stress !== null ? `Stress ${s.stress}/100, ` : ''}${s.bodyBattery !== null ? `Body Battery ${s.bodyBattery}. ` : ''}${s.sleepHours === null ? 'Sleep data is missing — reconnect Google Health or Fitbit Web API to sharpen readiness accuracy.' : `Sleep logged: ${s.sleepHours}h.`}`,
    });
    cards.push({
      tone: 'cyan',
      label: 'Recommended Action',
      title: s.recovery !== null && s.recovery < 40 ? 'Active Recovery Focus' : 'Controlled Progression',
      text: s.recovery !== null && s.recovery < 40
        ? 'Keep HR mostly in Zone 1–2 today, hit hydration targets, and aim for 7.5–8.5h sleep tonight.'
        : 'Fuel carbs around key efforts and maintain consistent bedtime to consolidate gains.',
    });
  } else if (feature === 'sessions') {
    const hardSessions = s.s28.filter((x) => (typeof x.avgHr === 'number' && x.avgHr >= 155) || (typeof x.load === 'number' && x.load >= 150)).length;
    const easyPct = s.s28.length > 0 ? Math.round(((s.s28.length - hardSessions) / s.s28.length) * 100) : null;
    const peak = [...s.s28].sort((a, b) => (Number(b.load) || 0) - (Number(a.load) || 0))[0];
    cards.push({
      tone: 'teal',
      label: 'Cross-Source Integrity',
      title: `${s.mergedCount} Merged Pairs`,
      text: `${s.totalSessions} clean sessions active (${s.runCount28} runs · ${s.runDist28} km, ${s.strengthCount28} strength in 28D) combining Garmin telemetry with Strava descriptions.`,
    });
    if (easyPct !== null) {
      cards.push({
        tone: easyPct >= 65 ? 'emerald' : 'amber',
        label: 'Intensity Distribution',
        title: `${easyPct}% Easy / Moderate`,
        text: `${hardSessions} high-intensity sessions in the past 28 days. ${easyPct >= 65 ? 'Solid polarized balance supporting aerobic durability.' : 'Consider shifting one hard day to easy Zone 2 for better recovery.'}`,
      });
    }
    if (peak) {
      cards.push({
        tone: 'sky',
        label: 'Peak Effort (28D)',
        title: peak.title,
        text: `${peak.date} · ${peak.duration}m${peak.distance ? ` · ${peak.distance} km` : ''}${peak.load ? ` · Load ${peak.load}` : ''}${typeof peak.avgHr === 'number' ? ` · Avg HR ${peak.avgHr} bpm` : ''}.`,
      });
    }
  } else if (feature === 'biomechanics') {
    cards.push({
      tone: 'sky',
      label: 'VO2 Max Trajectory',
      title: s.vo2Latest !== null ? `${s.vo2Latest} ml/kg/min` : 'Awaiting VO2 Data',
      text: s.vo2Points >= 2
        ? `Across ${s.vo2Points} real Garmin readings, VO2 Max moved by ${s.vo2Delta >= 0 ? '+' : ''}${s.vo2Delta} ml/kg/min. That reflects strong cardiovascular adaptation from your consistent running block.`
        : 'Sync Garmin MaxMet data to unlock longitudinal VO2 Max trend analysis.',
    });
    const missingForcePlate = s.labTests.length === 0 || s.labTests[0].cmj == null;
    cards.push({
      tone: missingForcePlate ? 'amber' : 'emerald',
      label: 'Lab Assessment Tip',
      title: missingForcePlate ? 'Add Force-Plate Metrics' : 'Full Profile Active',
      text: missingForcePlate
        ? 'Your VO2 Max is live from Garmin. Record a quick CMJ height, Ground Contact Time, or L/R balance test to complete your radar benchmark.'
        : 'All 5 athletic benchmark dimensions are populated — retest every 4–6 weeks to validate adaptations.',
    });
  } else if (feature === 'strava') {
    const withDesc = s.sessions.filter((x) => x.description && x.description.trim()).length;
    cards.push({
      tone: 'orange',
      label: 'Sync Coverage',
      title: `${withDesc} Rich Descriptions`,
      text: `${s.mergedCount} workouts are unified across Garmin + Strava. ${withDesc > 0 ? `${withDesc} sessions carry full workout descriptions ready for AI exercise extraction.` : 'Add detailed exercise descriptions in Strava workouts so AI can track progression automatically.'}`,
    });
  }

  return {
    provider: 'Local AI Engine',
    generatedAt: new Date().toISOString(),
    cards,
  };
}

function generateLocalAIPlan(ctx) {
  const s = summarizeContext(ctx);
  const deload = (s.acwr !== null && s.acwr > 1.35) || (s.recovery !== null && s.recovery < 40);
  const baseRunLoad = deload ? 90 : 140;
  const focusLow = s.lowMuscle ? s.lowMuscle.muscleGroup : 'Core';
  const day = new Date().getDay(); // 0=Sun

  const plan = [
    {
      day: 'Mon',
      title: deload ? `Mobility + Light ${focusLow} Activation` : `Upper Strength + ${focusLow} Focus`,
      discipline: deload ? 'Mobility' : 'Strength',
      targetLoad: deload ? 60 : 110,
      aiReason: deload ? `ACWR ${s.acwr ?? '—'} / Recovery ${s.recovery ?? '—'}% favors low stress.` : `Balances ${focusLow} volume.`,
    },
    {
      day: 'Tue',
      title: deload ? 'Easy Zone 2 Run (35 min)' : 'Aerobic Threshold Run (45 min)',
      discipline: 'Running',
      targetLoad: deload ? 80 : 150,
      aiReason: s.vo2Latest ? `Targets aerobic progression beyond VO2 Max ${s.vo2Latest}.` : 'Builds aerobic threshold.',
    },
    {
      day: 'Wed',
      title: 'Lower Body Strength & Single-Leg Stability',
      discipline: 'Strength',
      targetLoad: deload ? 75 : 120,
      aiReason: 'Protects running economy & knee/hamstring durability.',
    },
    {
      day: 'Thu',
      title: 'Recovery Flush Run / Walk (30 min)',
      discipline: 'Running',
      targetLoad: 65,
      aiReason: 'Keeps blood flowing with minimal central fatigue.',
    },
    {
      day: 'Fri',
      title: 'Functional Conditioning Circuit (30–40 min)',
      discipline: 'Strength',
      targetLoad: deload ? 75 : 115,
      aiReason: 'Matches your Strava circuit style without maxing CNS.',
    },
    {
      day: 'Sat',
      title: deload ? 'Easy Long Run (7–8 km)' : 'Aerobic Long Run (10–14 km)',
      discipline: 'Running',
      targetLoad: deload ? baseRunLoad + 35 : baseRunLoad + 80,
      aiReason: deload ? 'Scaled back volume to normalize ACWR.' : 'Core endurance anchor based on your recent 12 km long run.',
    },
    {
      day: 'Sun',
      title: 'Full Rest / Mobility & Core Finisher',
      discipline: 'Mobility',
      targetLoad: 40,
      aiReason: 'Supports parasympathetic rebound before next week.',
    },
  ];

  return {
    provider: 'Local AI Engine',
    summary: deload
      ? `Deload-biased microcycle generated because ${s.acwr > 1.35 ? `ACWR is elevated (${s.acwr})` : `recovery is low (${s.recovery}%)`}. Prioritize Zone 2, form, and sleep.`
      : `Balanced build week generated from your live telemetry (VO2 Max ${s.vo2Latest ?? '—'}, ACWR ${s.acwr ?? '—'}, focus: ${focusLow}).`,
    plan,
    note: day === 0 ? 'Great timing to start fresh Monday.' : 'You can click any card to mark completed.',
  };
}

function answerLocalChat(question, ctx) {
  const q = String(question || '').toLowerCase();
  const s = summarizeContext(ctx);

  if (/recover|ready|tired|hrv|rhr|stress|sleep|battery/.test(q)) {
    return `**Recovery Snapshot (${s.athleteName}):**\n` +
      `- Recovery Score: **${s.recovery !== null ? `${s.recovery}%` : '—'}** (${s.recoveryState})\n` +
      `- Resting HR: **${s.rhr !== null ? `${s.rhr} bpm` : '—'}**${s.rhrBase !== null ? ` (7-day avg ${s.rhrBase} bpm)` : ''}\n` +
      `- HRV: **${s.hrv !== null ? `${s.hrv} ms` : '—'}**${s.hrvDate ? ` (last recorded ${s.hrvDate})` : ''}\n` +
      `- Stress / Body Battery: **${s.stress ?? '—'} / ${s.bodyBattery ?? '—'}**\n` +
      `- Sleep: **${s.sleepHours !== null ? `${s.sleepHours}h` : 'No sleep data (reconnect Google Health/Fitbit)'}**\n\n` +
      `${s.recovery !== null && s.recovery < 40
        ? 'Recommendation: Keep today easy — light Zone 1–2 movement, hydration, and earlier sleep.'
        : 'Recommendation: Good capacity for steady aerobic or structured strength training.'}`;
  }

  if (/plan|tomorrow|week|schedule|workout should i/.test(q)) {
    const plan = generateLocalAIPlan(ctx);
    return `**AI Training Guidance:** ${plan.summary}\n\n` +
      plan.plan.slice(0, 4).map((p) => `- **${p.day}:** ${p.title} (${p.targetLoad} AU) — *${p.aiReason}*`).join('\n') +
      `\n\nTip: Open **Training Plan → Generate AI Week** to apply the full 7-day plan automatically.`;
  }

  if (/vo2|run|pace|long run|cardio|endurance|acwr|load|injury/.test(q)) {
    return `**Endurance & Load Analysis:**\n` +
      `- VO2 Max: **${s.vo2Latest ?? '—'} ml/kg/min**${s.vo2Delta !== null ? ` (${s.vo2Delta >= 0 ? '+' : ''}${s.vo2Delta} over ${s.vo2Points} readings)` : ''}\n` +
      `- 28-Day Running: **${s.runCount28} runs · ${s.runDist28} km**\n` +
      `- 7-Day Load: **${s.load7} AU** vs 28-Day Avg **${s.chronicWk} AU** (ACWR: **${s.acwr ?? '—'}**)\n\n` +
      `${s.acwr !== null && s.acwr > 1.3
        ? 'Your acute load is spiked above the 0.8–1.3 sweet spot. Swap one hard run for easy Zone 2 or rest to stay injury-free.'
        : 'Your aerobic workload is well-balanced — keep building consistently.'}`;
  }

  if (/exercise|muscle|lift|strength|gym|bench|squat|core|leg|back|chest/.test(q)) {
    return `**Strength & Exercise Intelligence:**\n` +
      `- Tracked from Strava descriptions: **${s.uniqueExercises} unique exercises** across **${s.totalExerciseLogs} logs**\n` +
      `${s.topMuscle ? `- Most trained: **${s.topMuscle.muscleGroup}** (${s.topMuscle.sets} sets)\n` : ''}` +
      `${s.lowMuscle ? `- Least trained: **${s.lowMuscle.muscleGroup}** (${s.lowMuscle.sets} sets)\n` : ''}\n` +
      `${s.lowMuscle ? `Suggestion: Add 2–3 sets targeting **${s.lowMuscle.muscleGroup}** in your next strength session for better balance.` : 'Sync Strava workout descriptions on the Exercises tab to unlock personalized lifting recommendations.'}`;
  }

  return `**Live Telemetry Summary for ${s.athleteName}:**\n` +
    `- Recovery: **${s.recovery !== null ? `${s.recovery}%` : '—'}** | RHR: **${s.rhr ?? '—'} bpm** | VO2 Max: **${s.vo2Latest ?? '—'}**\n` +
    `- Load (7D vs 28D avg): **${s.load7} / ${s.chronicWk} AU** (ACWR: **${s.acwr ?? '—'}**)\n` +
    `- Unified Workouts: **${s.totalSessions}** (${s.mergedCount} merged Garmin + Strava)\n` +
    `- AI Exercises: **${s.uniqueExercises} unique / ${s.totalExerciseLogs} logs**\n\n` +
    `Ask me about **recovery**, **tomorrow's workout**, **VO2 Max & ACWR**, or **exercise muscle balance**!`;
}

async function analyzeSingleSession(session, ctx, config) {
  const s = summarizeContext(ctx);
  const sys = 'You are an expert endurance and strength sports scientist. Analyze this single workout concisely in 3 short bullet points using ONLY the real numbers provided. Never invent metrics.';
  const prompt = `Athlete recovery: ${s.recovery ?? 'unknown'}%, RHR: ${s.rhr ?? 'unknown'} bpm, VO2 Max: ${s.vo2Latest ?? 'unknown'}, ACWR: ${s.acwr ?? 'unknown'}.
Workout: ${session.title} (${session.discipline}) on ${session.date}
Duration: ${session.duration} min, Distance: ${session.distance || 0} km, Avg HR: ${session.avgHr ?? 'N/A'} bpm, Load: ${session.load ?? 'N/A'}, RPE: ${session.rpe ?? 'N/A'}
Description: ${session.description || 'None'}
Notes: ${session.notes || 'None'}`;

  const llm = await callLLM(sys, prompt, config);
  if (llm) return llm;

  const bullets = [];
  const hr = typeof session.avgHr === 'number' ? session.avgHr : null;
  const dist = Number(session.distance || 0);
  if (session.discipline === 'Running' && dist > 0) {
    const paceMin = session.duration / dist;
    const pm = Math.floor(paceMin);
    const ps = String(Math.round((paceMin - pm) * 60)).padStart(2, '0');
    bullets.push(`**Pace & Efficiency:** Averaged **${pm}:${ps} /km** over **${dist} km** (${session.duration} min)${hr ? ` at **${hr} bpm**` : ''}.`);
  } else {
    bullets.push(`**Session Stimulus:** **${session.duration} min** ${session.discipline} session${hr ? ` at avg **${hr} bpm**` : ''}${session.load ? ` (Load **${session.load}**)` : ''}.`);
  }
  if (hr) {
    bullets.push(
      hr >= 160
        ? `**Intensity Verdict:** High cardiovascular strain (avg ${hr} bpm) — prioritize protein, carbs, and sleep before the next hard session.`
        : hr >= 135
        ? `**Intensity Verdict:** Solid aerobic / tempo stimulus (avg ${hr} bpm) — productive conditioning load.`
        : `**Intensity Verdict:** Controlled low-to-moderate HR (${hr} bpm) — great durability and recovery cost.`
    );
  }
  if (session.description && session.description.trim()) {
    const lineCount = session.description.split(/\r?\n/).filter((l) => l.trim()).length;
    bullets.push(`**Logged Structure:** Includes **${lineCount}** description lines synced from Strava — check the **Exercises** page for extracted lifts & muscle split.`);
  }
  return { text: bullets.join('\n\n'), provider: 'Local AI Engine' };
}

async function generateAIBriefing(feature, ctx, config) {
  const local = buildFeatureBriefing(feature, ctx);
  const s = summarizeContext(ctx);
  if (config && (config.geminiApiKey || config.openaiApiKey)) {
    const sys = 'You are an elite athletic performance AI coach. Give ONE crisp 2-sentence insight summarizing the key takeaway and next action based strictly on the provided real metrics. No invented numbers.';
    const prompt = `Feature: ${feature}. Athlete: ${s.athleteName}. Recovery: ${s.recovery}%. RHR: ${s.rhr} (base ${s.rhrBase}). ACWR: ${s.acwr}. 7d load: ${s.load7}. 28d runs: ${s.runCount28} (${s.runDist28} km). VO2 Max: ${s.vo2Latest} (delta ${s.vo2Delta}). Exercises: ${s.uniqueExercises} unique, top muscle ${s.topMuscle?.muscleGroup || 'N/A'}, lowest ${s.lowMuscle?.muscleGroup || 'N/A'}.`;
    const llm = await callLLM(sys, prompt, config);
    if (llm) {
      local.provider = llm.provider;
      local.headline = llm.text;
    }
  }
  return local;
}

async function generateAIPlan(ctx, config) {
  const local = generateLocalAIPlan(ctx);
  const s = summarizeContext(ctx);
  if (config && (config.geminiApiKey || config.openaiApiKey)) {
    const sys = 'Return ONLY valid JSON {"summary":string,"plan":[{"day":"Mon","title":string,"discipline":"Running"|"Strength"|"Cycling"|"Mobility","targetLoad":number,"aiReason":string}]} with all 7 days Mon-Sun based strictly on the athlete data.';
    const prompt = `Recovery: ${s.recovery}%, RHR: ${s.rhr}, ACWR: ${s.acwr}, VO2 Max: ${s.vo2Latest}, 28d runs: ${s.runCount28} (${s.runDist28}km), 28d strength: ${s.strengthCount28}, lowest muscle group: ${s.lowMuscle?.muscleGroup || 'Core'}.`;
    const llm = await callLLM(sys, prompt, config, { jsonMode: true, temperature: 0.2 });
    if (llm) {
      try {
        const cleaned = llm.text.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed.plan) && parsed.plan.length === 7) {
          return { provider: llm.provider, summary: parsed.summary || local.summary, plan: parsed.plan };
        }
      } catch (_) {}
    }
  }
  return local;
}

async function chatWithAICoach(message, ctx, config) {
  const s = summarizeContext(ctx);
  const sys = 'You are Apex AI Coach, integrated into Apex Performance Lab + AuraSync. Answer concisely using markdown bullets and ONLY the athlete’s real metrics below. Do not fabricate numbers.';
  const dataCtx = `Athlete: ${s.athleteName} | Recovery: ${s.recovery}% | RHR: ${s.rhr} bpm (base ${s.rhrBase}) | HRV: ${s.hrv} ms (${s.hrvDate || 'N/A'}) | Stress: ${s.stress} | Body Battery: ${s.bodyBattery} | Sleep: ${s.sleepHours ?? 'missing'} | VO2 Max: ${s.vo2Latest} (delta ${s.vo2Delta}) | 7d Load: ${s.load7} AU | 28d Weekly Avg: ${s.chronicWk} AU | ACWR: ${s.acwr} | Runs(28d): ${s.runCount28} (${s.runDist28}km) | Strength(28d): ${s.strengthCount28} | Merged Garmin+Strava: ${s.mergedCount} | Exercises: ${s.uniqueExercises} unique, top muscle: ${s.topMuscle?.muscleGroup || 'N/A'} (${s.topMuscle?.sets || 0} sets), lowest: ${s.lowMuscle?.muscleGroup || 'N/A'} (${s.lowMuscle?.sets || 0} sets).`;
  const llm = await callLLM(sys, `${dataCtx}\n\nUser question: ${message}`, config);
  if (llm) return { reply: llm.text, provider: llm.provider };
  return { reply: answerLocalChat(message, ctx), provider: 'Local AI Engine' };
}

module.exports = {
  generateAIBriefing,
  generateAIPlan,
  analyzeSingleSession,
  chatWithAICoach,
  summarizeContext,
};
