/**
 * AI Exercise Extraction, Normalization, Trend Analytics & Coaching Insights
 *
 * Supports:
 *   1. Gemini API (when GEMINI_API_KEY / config.geminiApiKey is set)
 *   2. OpenAI API (when OPENAI_API_KEY / config.openaiApiKey is set)
 *   3. Built-in Local NLP / Pattern Parser (zero API key required, always works)
 *
 * Zero mock data: operates strictly on real Strava/Garmin workout descriptions
 * or user-pasted workout text.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'exercises_store.json');

const ALIAS_MAP = {
  bp: 'Barbell Bench Press',
  'bench press': 'Barbell Bench Press',
  'flat bench': 'Barbell Bench Press',
  'flat bench press': 'Barbell Bench Press',
  'bb bench': 'Barbell Bench Press',
  'bb bench press': 'Barbell Bench Press',
  'incline bench': 'Incline Bench Press',
  'incline db press': 'Incline Dumbbell Press',
  'db press': 'Dumbbell Bench Press',
  'db bench': 'Dumbbell Bench Press',
  'db bench press': 'Dumbbell Bench Press',
  ohp: 'Overhead Press',
  'shoulder press': 'Overhead Press',
  'military press': 'Overhead Press',
  'db shoulder press': 'Dumbbell Shoulder Press',
  rdl: 'Romanian Deadlift',
  'db rdl': 'Dumbbell Romanian Deadlift',
  'bb rdl': 'Romanian Deadlift',
  dl: 'Deadlift',
  'conventional deadlift': 'Deadlift',
  'sumo deadlift': 'Sumo Deadlift',
  squat: 'Barbell Back Squat',
  'back squat': 'Barbell Back Squat',
  'bb squat': 'Barbell Back Squat',
  'front squat': 'Front Squat',
  'goblet squat': 'Goblet Squat',
  'bss': 'Bulgarian Split Squat',
  'bulgarian split squats': 'Bulgarian Split Squat',
  'split squat': 'Bulgarian Split Squat',
  'pull up': 'Pull-Ups',
  'pull ups': 'Pull-Ups',
  pullup: 'Pull-Ups',
  pullups: 'Pull-Ups',
  'chin up': 'Chin-Ups',
  'chin ups': 'Chin-Ups',
  chinup: 'Chin-Ups',
  chinups: 'Chin-Ups',
  'push up': 'Push-Ups',
  'push ups': 'Push-Ups',
  pushup: 'Push-Ups',
  pushups: 'Push-Ups',
  'lat pull': 'Lat Pulldown',
  'lat pulldowns': 'Lat Pulldown',
  'bb row': 'Barbell Row',
  'bent over row': 'Barbell Row',
  'db row': 'Dumbbell Row',
  'cable row': 'Seated Cable Row',
  'seated row': 'Seated Cable Row',
  'face pull': 'Face Pulls',
  'face pulls': 'Face Pulls',
  'lat raise': 'Lateral Raises',
  'lateral raise': 'Lateral Raises',
  'side raise': 'Lateral Raises',
  'bicep curl': 'Bicep Curls',
  'bicep curls': 'Bicep Curls',
  'db curl': 'Dumbbell Bicep Curls',
  'db curls': 'Dumbbell Bicep Curls',
  'hammer curl': 'Hammer Curls',
  'tricep pushdown': 'Tricep Pushdowns',
  'triceps pushdown': 'Tricep Pushdowns',
  'skull crusher': 'Skull Crushers',
  'leg press': 'Leg Press',
  'leg curl': 'Hamstring Curl',
  'hamstring curls': 'Hamstring Curl',
  'leg ext': 'Leg Extension',
  'leg extension': 'Leg Extension',
  'calf raise': 'Calf Raises',
  'calf raises': 'Calf Raises',
  'hip thrust': 'Barbell Hip Thrust',
  'glute bridge': 'Glute Bridge',
  'cable fly': 'Cable Chest Fly',
  'chest fly': 'Chest Fly',
  'pec deck': 'Pec Deck Fly',
  dip: 'Dips',
  dips: 'Dips',
  lunge: 'Lunges',
  lunges: 'Lunges',
  'walking lunge': 'Walking Lunges',
  'walking lunges': 'Walking Lunges',
  plank: 'Plank',
  'side plank': 'Side Plank',
  'hanging leg raise': 'Hanging Leg Raises',
  'ab wheel': 'Ab Wheel Rollout',
  burpee: 'Burpees',
  burpees: 'Burpees',
  'kettlebell swing': 'Kettlebell Swings',
  'kb swing': 'Kettlebell Swings',
  'farmer carry': "Farmer's Carry",
  'farmers carry': "Farmer's Carry",
  'box jump': 'Box Jumps',
  'box jumps': 'Box Jumps',
  'sled push': 'Sled Push',
  'wall ball': 'Wall Balls',
  'wall balls': 'Wall Balls',
  'thruster': 'Thrusters',
  'thrusters': 'Thrusters',
  'nordic curl': 'Nordic Hamstring Curls',
  'copenhagen plank': 'Copenhagen Plank',
  'pogo hop': 'Pogo Hops',
  'pogo hops': 'Pogo Hops',
};

const KNOWN_EXERCISES = new Set([
  ...Object.keys(ALIAS_MAP),
  ...Object.values(ALIAS_MAP).map((s) => s.toLowerCase()),
]);

const EXERCISE_KEYWORDS = [
  'squat', 'deadlift', 'bench', 'press', 'row', 'pull', 'pulldown', 'curl',
  'extension', 'raise', 'lunge', 'thrust', 'bridge', 'fly', 'flye', 'dip',
  'plank', 'crunch', 'swing', 'clean', 'snatch', 'jerk', 'carry', 'shrug',
  'step-up', 'step up', 'push-up', 'pushup', 'pull-up', 'pullup', 'chin-up',
  'chinup', 'burpee', 'thruster', 'wall ball', 'box jump', 'sled', 'battle rope',
  'leg press', 'calf', 'rdl', 'ohp', 'nordic', 'hip flexor', 'rollout', 'deadbug',
  'dead bug', 'bird dog', 'glute', 'hamstring', 'quad', 'bicep', 'tricep',
  'shoulder', 'chest', 'hyperextension', 'good morning', 'face pull', 'kettlebell',
  'farmer', 'pogo', 'skater', 'mountain climber', 'russian twist', 'hollow hold',
  'dead hang', 'jumping jack', 'lateral walk', 'banded', 'pushdown', 'kickback',
  'skullcrusher', 'leg raise', 'pec deck', 'cable', 'machine', 'hip abduction',
  'hip adduction', 'calf raise', 'wrist', 'hammer', 'preacher', 'goblet',
];

function classifyMuscleGroup(name) {
  const s = String(name || '').toLowerCase();
  if (/crunch|plank|ab\b|abs\b|sit[- ]?up|leg raise|russian twist|hollow|dead\s?bug|bird dog|rollout|copenhagen|core|pallof|v[- ]?up|woodchop/.test(s)) return 'Core';
  if (/pull[- ]?up|chin[- ]?up|\brow\b|lat\b|pulldown|dead hang|face pull|shrug|back extension|hyperextension|reverse fly/.test(s)) return 'Back';
  if (/squat|deadlift|rdl|lunge|leg press|leg curl|leg extension|hamstring|calf|glute|hip thrust|nordic|step[- ]?up|split squat|good morning|lateral walk|banded|abduction|adduction/.test(s)) return 'Legs';
  if (/overhead|ohp|shoulder|military|lateral raise|front raise|rear delt|arnold|upright row/.test(s)) return 'Shoulders';
  if (/curl|tricep|bicep|skull ?crusher|pushdown|kickback|wrist|forearm|hammer/.test(s)) return 'Arms';
  if (/bench|chest|\bpec\b|push[- ]?up|\bfly\b|\bflye\b|\bdips?\b/.test(s)) return 'Chest';
  if (/burpee|jump|sled|thruster|wall ball|swing|clean|snatch|jerk|battle rope|mountain climber|pogo|skater|carry|jumping jack/.test(s)) return 'Full Body / Conditioning';
  return 'General Strength';
}

function normalizeExerciseName(raw) {
  let clean = String(raw || '')
    .replace(/^[\s•\-*–—►▸▪\d.)\]]+/, '')
    .replace(/[:\-–—|@]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || clean.length < 2) return null;

  const lower = clean.toLowerCase();
  if (ALIAS_MAP[lower]) return ALIAS_MAP[lower];

  // Expand DB / BB / KB / BW tokens cleanly
  clean = clean
    .replace(/\bdb\b/gi, 'Dumbbell')
    .replace(/\bbb\b/gi, 'Barbell')
    .replace(/\bkb\b/gi, 'Kettlebell')
    .replace(/\bbw\b/gi, 'Bodyweight');

  const lowerExpanded = clean.toLowerCase();
  if (ALIAS_MAP[lowerExpanded]) return ALIAS_MAP[lowerExpanded];

  // Smart title case preserving hyphens (Push-Ups, Neutral-Grip, Single-Leg)
  return clean
    .split(' ')
    .map((word) =>
      word
        .split('-')
        .map((part) => (part.length > 0 ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part))
        .join('-')
    )
    .join(' ');
}

function looksLikeExerciseName(name) {
  const s = String(name || '').toLowerCase().trim();
  if (!s || s.length < 3 || s.length > 60) return false;
  if (/^(warm ?up|cool ?down|rest|notes?|synced|strava|garmin|elevation|pace|avg|max|total|distance|duration|time|calories|heart rate|hr|rpe|date|day|week|session|workout|circuit|superset|finisher|block|part|round|set \d+|http)/i.test(s)) {
    return false;
  }
  if (/^\d+([.,:/]\d+)*\s*(km|mi|m|min|mins|hr|hrs|kcal|bpm|spm|reps?|sets?|rounds?|sec|s)?$/i.test(s)) return false;
  if (/zone\s*\d|threshold|tempo|easy|recovery|jog|cooldown|warmup/i.test(s) && !/squat|press|row|curl|raise|plank|crunch|deadlift|lunge|burpee|jump/i.test(s)) {
    return false;
  }
  if (KNOWN_EXERCISES.has(s)) return true;
  return EXERCISE_KEYWORDS.some((kw) => s.includes(kw));
}

function parseRepScheme(spec) {
  const text = String(spec || '').trim();
  let sets = null;
  let reps = null;
  let weight = null;
  let unit = null;
  let durationSec = null;
  let repScheme = null;

  // Weight: "60kg", "@ 70 lbs"
  const wt = text.match(/(?:@|at|\s|^)(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)\b/i);
  if (wt) {
    weight = Number(wt[1]);
    unit = /lb/i.test(wt[2]) ? 'lbs' : 'kg';
  }

  // Timed: "3x60s"
  const timed = text.match(/(\d+)\s*[x×]\s*(\d+)\s*(s|sec|secs|second|seconds|min|mins)\b/i);
  if (timed) {
    sets = Number(timed[1]);
    durationSec = Number(timed[2]) * (/min/i.test(timed[3]) ? 60 : 1);
    return { sets, reps, weight, unit, durationSec, repScheme };
  }

  // Slash pyramid: "15/12/10" or "15/12/10/8"
  const slash = text.match(/\b(\d+(?:\/\d+){1,5})\b/);
  if (slash) {
    const nums = slash[1].split('/').map(Number).filter((n) => n > 0 && n < 200);
    if (nums.length >= 2) {
      repScheme = slash[1];
      sets = nums.length;
      reps = Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
    }
  }

  // Explicit "3 sets" / "× 3 sets"
  const expSets = text.match(/(\d+)\s*sets?\b/i);
  if (expSets) sets = Number(expSets[1]);

  // Explicit "15 reps"
  const expReps = text.match(/(\d+)\s*reps?\b/i);
  if (expReps && !reps) reps = Number(expReps[1]);

  // Classic "4x8" / "3×12"
  if (!sets || !reps) {
    const sr = text.match(/(\d+)\s*(?:sets?\s*)?[x×]\s*(\d+)\s*(?:reps?)?/i);
    if (sr && !expReps) {
      sets = sets || Number(sr[1]);
      reps = reps || Number(sr[2]);
    }
  }

  return { sets, reps, weight, unit, durationSec, repScheme };
}

/**
 * Built-in Local NLP parser tuned for real Strava / Hevy / Strong / Circuit descriptions
 */
function parseExercisesLocally(description) {
  const text = String(description || '').trim();
  if (!text) return [];

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const extracted = [];
  let pendingExercise = null;
  let pendingSets = [];
  let currentSectionSets = null;

  const pushEntry = (name, info, rawLine) => {
    const norm = normalizeExerciseName(name);
    if (!norm || !looksLikeExerciseName(norm)) return;
    const finalSets = info.sets || currentSectionSets || null;
    const finalReps = info.reps || null;
    const finalWeight = info.weight || null;
    const volume = finalSets && finalReps && finalWeight ? Math.round(finalSets * finalReps * finalWeight) : null;
    extracted.push({
      exerciseName: norm,
      muscleGroup: classifyMuscleGroup(norm),
      sets: finalSets,
      reps: finalReps,
      weight: finalWeight,
      unit: info.unit || null,
      durationSec: info.durationSec || null,
      repScheme: info.repScheme || null,
      volume,
      rawLine: rawLine || norm,
    });
  };

  const flushPending = () => {
    if (!pendingExercise) return;
    if (pendingSets.length > 0) {
      const weights = pendingSets.map((s) => s.weight).filter((w) => typeof w === 'number');
      const repsList = pendingSets.map((s) => s.reps).filter((r) => typeof r === 'number');
      const unit = (pendingSets.find((s) => s.unit) || {}).unit || null;
      const totalVol = pendingSets.reduce((sum, s) => sum + (s.weight && s.reps ? s.weight * s.reps : 0), 0);
      extracted.push({
        exerciseName: pendingExercise,
        muscleGroup: classifyMuscleGroup(pendingExercise),
        sets: pendingSets.length,
        reps: repsList.length ? Math.round(repsList.reduce((a, b) => a + b, 0) / repsList.length) : null,
        weight: weights.length ? Math.max(...weights) : null,
        unit,
        durationSec: null,
        repScheme: null,
        volume: totalVol > 0 ? Math.round(totalVol) : null,
        rawLine: pendingExercise,
      });
    } else if (looksLikeExerciseName(pendingExercise)) {
      pushEntry(pendingExercise, {}, pendingExercise);
    }
    pendingExercise = null;
    pendingSets = [];
  };

  for (const line of lines) {
    // Track section headers like "CIRCUIT 1 – Strength & Power (3 Sets)" or "Core Finisher – 3 Sets:"
    if (/^(circuit|superset|finisher|core finisher|block|round|part)\b/i.test(line)) {
      flushPending();
      const sm = line.match(/(\d+)\s*sets?\b/i);
      currentSectionSets = sm ? Number(sm[1]) : null;
      continue;
    }

    // Hevy/Strong style: "Set 1: 60 kg × 10"
    const setDetail = line.match(/^set\s*\d+\s*[:\-]\s*(.+)$/i);
    if (setDetail && pendingExercise) {
      const rest = setDetail[1];
      const wtM = rest.match(/(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)/i);
      const repM = rest.match(/[x×]\s*(\d+)|(\d+)\s*reps?/i);
      pendingSets.push({
        weight: wtM ? Number(wtM[1]) : null,
        unit: wtM ? (/lb/i.test(wtM[2]) ? 'lbs' : 'kg') : null,
        reps: repM ? Number(repM[1] || repM[2]) : null,
      });
      continue;
    }

    // Dash/en-dash/colon separated format:
    //   "Supported DB Thrusters – 15/12/10"
    //   "Leg Press × Banded Lateral Walk – 15/12/10 + 2 rounds, 3 sets"
    //   "Seated Calf Raises – 20 reps × 3 sets"
    //   "Barbell Bench Press: 4x8 @ 60kg"
    const dashSplit = line.match(/^(.+?)\s+(?:–|—|-|:)\s+(.+)$/) || line.match(/^([^:–—]+):\s+(.+)$/);
    if (dashSplit) {
      const left = dashSplit[1].trim();
      const right = dashSplit[2].trim();

      // Superset pair: "Exercise A × Exercise B – specA + specB, 3 sets"
      if (/\s*[×]\s*/.test(left)) {
        const pairNames = left.split(/\s*[×]\s*/).map((n) => n.trim()).filter(Boolean);
        const sharedSetM = right.match(/,\s*(\d+)\s*sets?\b/i);
        const sharedSets = sharedSetM ? Number(sharedSetM[1]) : currentSectionSets;
        const specParts = right.replace(/,\s*\d+\s*sets?\b/i, '').split(/\s*\+\s*/);
        let pushedAny = false;
        pairNames.forEach((pName, idx) => {
          const info = parseRepScheme(specParts[idx] || specParts[0] || '');
          if (sharedSets && !info.sets) info.sets = sharedSets;
          else if (sharedSets) info.sets = sharedSets;
          const before = extracted.length;
          pushEntry(pName, info, line);
          if (extracted.length > before) pushedAny = true;
        });
        if (pushedAny) {
          flushPending();
          continue;
        }
      }

      const info = parseRepScheme(right);
      if (info.sets || info.reps || info.weight || info.durationSec || info.repScheme) {
        flushPending();
        const before = extracted.length;
        pushEntry(left, info, line);
        if (extracted.length > before) continue;
      }
    }

    // Inline without dash separator: "4x10 Barbell Squat 80kg" or "Bench Press 4x8 @ 60kg"
    const inlineInfo = parseRepScheme(line);
    if (inlineInfo.sets || inlineInfo.reps || inlineInfo.weight || inlineInfo.durationSec) {
      let namePart = line
        .replace(/\b\d+(?:\/\d+){1,5}\b/g, '')
        .replace(/(\d+)\s*(?:sets?\s*)?[x×]\s*(\d+)\s*(?:reps?|s|sec|secs|second|seconds|min|mins)?/gi, '')
        .replace(/(\d+)\s*(?:sets?|reps?|rounds?)\b/gi, '')
        .replace(/(?:@|at)\s*\d+(?:\.\d+)?\s*(?:kg|kgs|lb|lbs)/gi, '')
        .replace(/\b\d+(?:\.\d+)?\s*(?:kg|kgs|lb|lbs)\b/gi, '')
        .replace(/\([^)]*\)/g, '')
        .replace(/[:\-–—|@,+]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const normName = normalizeExerciseName(namePart);
      if (normName && looksLikeExerciseName(normName)) {
        flushPending();
        pushEntry(normName, inlineInfo, line);
        continue;
      }
    }

    // Comma-separated list: "Push-ups, Pull-ups, Face Pulls"
    if (line.includes(',') && !/^set\s*\d+/i.test(line)) {
      const parts = line.split(',').map((p) => normalizeExerciseName(p)).filter(Boolean);
      const validParts = parts.filter(looksLikeExerciseName);
      if (validParts.length >= 2) {
        flushPending();
        validParts.forEach((n) => pushEntry(n, {}, line));
        continue;
      }
    }

    // Standalone heading / exercise name (Hevy/Strong style)
    const candidate = normalizeExerciseName(line.replace(/\([^)]*\)/g, ''));
    if (candidate && looksLikeExerciseName(candidate)) {
      flushPending();
      pendingExercise = candidate;
    } else if (pendingExercise) {
      flushPending();
    }
  }

  flushPending();
  return extracted;
}

async function callGeminiExtractor(text, apiKey) {
  const prompt = `Extract EVERY strength/fitness exercise mentioned in the following real workout description. Return ONLY a JSON array (no markdown fences) where each item has keys:
exerciseName (string, canonical name like "Barbell Bench Press"),
muscleGroup (one of: "Chest","Back","Legs","Shoulders","Arms","Core","Full Body / Conditioning","General Strength"),
sets (integer or null),
reps (integer or null),
weight (number or null),
unit ("kg" or "lbs" or null),
durationSec (integer or null).
Do NOT invent any exercises or numbers not in the text.

Workout description:
"""
${text.slice(0, 6000)}
"""`;

  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];
  let lastErr = null;
  let data = null;
  let usedModel = models[0];
  for (const model of models) {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
      }
    );
    if (resp.ok) {
      data = await resp.json();
      usedModel = model;
      break;
    }
    lastErr = `Gemini (${model}) HTTP ${resp.status}`;
  }
  if (!data) throw new Error(lastErr || 'Gemini API failed');
  const raw =
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts &&
    data.candidates[0].content.parts[0] &&
    data.candidates[0].content.parts[0].text;
  const parsed = JSON.parse(raw || '[]');
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item) => item && item.exerciseName)
    .map((item) => {
      const sets = typeof item.sets === 'number' ? Math.round(item.sets) : null;
      const reps = typeof item.reps === 'number' ? Math.round(item.reps) : null;
      const weight = typeof item.weight === 'number' ? item.weight : null;
      const volume = sets && reps && weight ? Math.round(sets * reps * weight) : null;
      return {
        exerciseName: normalizeExerciseName(item.exerciseName) || item.exerciseName,
        muscleGroup: item.muscleGroup || classifyMuscleGroup(item.exerciseName),
        sets,
        reps,
        weight,
        unit: item.unit || null,
        durationSec: typeof item.durationSec === 'number' ? Math.round(item.durationSec) : null,
        volume,
        rawLine: `${item.exerciseName}${sets && reps ? ` ${sets}x${reps}` : ''}${weight ? ` @ ${weight}${item.unit || ''}` : ''}`,
      };
    });
}

async function callOpenAIExtractor(text, apiKey) {
  const prompt = `Extract EVERY strength/fitness exercise from this workout description. Return ONLY valid JSON object {"exercises":[...]} with keys: exerciseName, muscleGroup ("Chest"|"Back"|"Legs"|"Shoulders"|"Arms"|"Core"|"Full Body / Conditioning"|"General Strength"), sets (int|null), reps (int|null), weight (number|null), unit ("kg"|"lbs"|null), durationSec (int|null). Never invent exercises not in the text.\n\n${text.slice(0, 6000)}`;

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!resp.ok) throw new Error(`OpenAI API HTTP ${resp.status}`);
  const data = await resp.json();
  const raw = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  const parsed = JSON.parse(raw || '{}');
  const list = Array.isArray(parsed.exercises) ? parsed.exercises : [];
  return list
    .filter((item) => item && item.exerciseName)
    .map((item) => {
      const sets = typeof item.sets === 'number' ? Math.round(item.sets) : null;
      const reps = typeof item.reps === 'number' ? Math.round(item.reps) : null;
      const weight = typeof item.weight === 'number' ? item.weight : null;
      const volume = sets && reps && weight ? Math.round(sets * reps * weight) : null;
      return {
        exerciseName: normalizeExerciseName(item.exerciseName) || item.exerciseName,
        muscleGroup: item.muscleGroup || classifyMuscleGroup(item.exerciseName),
        sets,
        reps,
        weight,
        unit: item.unit || null,
        durationSec: typeof item.durationSec === 'number' ? Math.round(item.durationSec) : null,
        volume,
        rawLine: `${item.exerciseName}${sets && reps ? ` ${sets}x${reps}` : ''}${weight ? ` @ ${weight}${item.unit || ''}` : ''}`,
      };
    });
}

async function extractExercisesFromText(description, config = {}) {
  const geminiKey = config.geminiApiKey || process.env.GEMINI_API_KEY || '';
  const openaiKey = config.openaiApiKey || process.env.OPENAI_API_KEY || '';

  if (geminiKey) {
    try {
      const items = await callGeminiExtractor(description, geminiKey);
      return { exercises: items, engine: 'Gemini AI' };
    } catch (err) {
      console.warn('Gemini extractor fallback to local NLP:', err.message);
    }
  }

  if (openaiKey) {
    try {
      const items = await callOpenAIExtractor(description, openaiKey);
      return { exercises: items, engine: 'OpenAI' };
    } catch (err) {
      console.warn('OpenAI extractor fallback to local NLP:', err.message);
    }
  }

  return { exercises: parseExercisesLocally(description), engine: 'Local NLP AI Engine' };
}

function loadExerciseStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      return JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.error('Error reading exercises store:', err);
  }
  return {
    stravaDetailsCache: {}, // { [stravaId]: { description, fetchedAt } }
    logs: [], // [{ id, workoutId, source, date, workoutTitle, exerciseName, muscleGroup, sets, reps, weight, unit, durationSec, volume, e1rm, rawLine, engine }]
    lastExtractedAt: null,
    lastEngine: 'Local NLP AI Engine',
  };
}

function saveExerciseStore(store) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error saving exercises store:', err);
  }
}

function computeE1RM(weight, reps) {
  if (typeof weight !== 'number' || typeof reps !== 'number' || weight <= 0 || reps <= 0) return null;
  if (reps === 1) return Number(weight.toFixed(1));
  return Number((weight * (1 + reps / 30)).toFixed(1));
}

function buildExerciseAnalytics(store, recoveryScore = null) {
  const logs = Array.isArray(store.logs) ? [...store.logs] : [];
  logs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const byName = new Map();
  const muscleCounts = {};

  for (const log of logs) {
    const key = log.exerciseName;
    if (!byName.has(key)) {
      byName.set(key, {
        exerciseName: key,
        muscleGroup: log.muscleGroup || classifyMuscleGroup(key),
        sources: new Set(),
        sessions: 0,
        totalSets: 0,
        totalVolume: 0,
        bestWeight: null,
        unit: log.unit || null,
        bestE1RM: null,
        lastDate: log.date,
        history: [],
      });
    }
    const agg = byName.get(key);
    agg.sources.add(log.source || 'Strava');
    agg.sessions += 1;
    agg.totalSets += Number(log.sets || 1);
    if (typeof log.volume === 'number') agg.totalVolume += log.volume;
    if (typeof log.weight === 'number' && (agg.bestWeight === null || log.weight > agg.bestWeight)) {
      agg.bestWeight = log.weight;
      agg.unit = log.unit || agg.unit;
    }
    if (typeof log.e1rm === 'number' && (agg.bestE1RM === null || log.e1rm > agg.bestE1RM)) {
      agg.bestE1RM = log.e1rm;
    }
    if (log.date && (!agg.lastDate || log.date > agg.lastDate)) agg.lastDate = log.date;
    agg.history.push({
      date: log.date,
      weight: log.weight,
      reps: log.reps,
      sets: log.sets,
      volume: log.volume,
      e1rm: log.e1rm,
      unit: log.unit,
      source: log.source,
      workoutTitle: log.workoutTitle,
    });

    const mg = agg.muscleGroup;
    muscleCounts[mg] = (muscleCounts[mg] || 0) + Number(log.sets || 1);
  }

  const exercises = [...byName.values()].map((e) => {
    const chrono = [...e.history].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    let trend = 'neutral';
    const metricPoints = chrono.map((h) => h.e1rm || h.weight || h.volume || h.reps).filter((v) => typeof v === 'number');
    if (metricPoints.length >= 2) {
      const first = metricPoints[0];
      const last = metricPoints[metricPoints.length - 1];
      if (last > first * 1.02) trend = 'up';
      else if (last < first * 0.98) trend = 'down';
    }
    return {
      exerciseName: e.exerciseName,
      muscleGroup: e.muscleGroup,
      sources: [...e.sources],
      sessions: e.sessions,
      totalSets: e.totalSets,
      totalVolume: Math.round(e.totalVolume),
      bestWeight: e.bestWeight,
      unit: e.unit,
      bestE1RM: e.bestE1RM,
      lastDate: e.lastDate,
      trend,
      history: chrono,
    };
  });

  exercises.sort((a, b) => b.sessions - a.sessions || String(b.lastDate || '').localeCompare(String(a.lastDate || '')));

  // Build real data-driven insights
  const insights = [];
  if (exercises.length > 0) {
    const topEx = exercises[0];
    insights.push({
      type: 'info',
      title: 'Most Frequent Lift',
      text: `${topEx.exerciseName} is your most logged exercise (${topEx.sessions} sessions, ${topEx.totalSets} sets).`,
    });

    const progressing = exercises.filter((e) => e.trend === 'up');
    if (progressing.length > 0) {
      insights.push({
        type: 'success',
        title: 'Progressive Overload Detected',
        text: `Trending upward on ${progressing.slice(0, 3).map((e) => e.exerciseName).join(', ')}.`,
      });
    }

    const sortedMuscles = Object.entries(muscleCounts).sort((a, b) => b[1] - a[1]);
    if (sortedMuscles.length >= 2) {
      const [topM, topC] = sortedMuscles[0];
      const [lowM, lowC] = sortedMuscles[sortedMuscles.length - 1];
      insights.push({
        type: 'balance',
        title: 'Muscle Group Balance',
        text: `${topM} leads with ${topC} sets logged; ${lowM} has the fewest (${lowC} sets).`,
      });
    }

    if (typeof recoveryScore === 'number') {
      if (recoveryScore < 34) {
        insights.push({
          type: 'warning',
          title: 'AuraSync Recovery Alert',
          text: `Live recovery is ${recoveryScore}%. Favor lighter technique sets or mobility over max-effort PR attempts today.`,
        });
      } else if (recoveryScore >= 67) {
        insights.push({
          type: 'success',
          title: 'Primed for Heavy Session',
          text: `Live recovery is ${recoveryScore}%. Great day to push progressive overload on your primary compounds.`,
        });
      }
    }
  }

  return {
    exercises,
    logs,
    muscleDistribution: Object.entries(muscleCounts).map(([muscleGroup, sets]) => ({ muscleGroup, sets })),
    insights,
    totalLogs: logs.length,
    uniqueExercises: exercises.length,
    lastExtractedAt: store.lastExtractedAt,
    engine: store.lastEngine || 'Local NLP AI Engine',
  };
}

module.exports = {
  loadExerciseStore,
  saveExerciseStore,
  extractExercisesFromText,
  parseExercisesLocally,
  computeE1RM,
  buildExerciseAnalytics,
  classifyMuscleGroup,
  normalizeExerciseName,
};
