const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { getDataDir } = require('./dataDir');

const DATA_DIR = getDataDir();
const STORE_FILE = path.join(DATA_DIR, 'nutrition_store.json');

const { INDIAN_FOODS } = require('./indianFoodsDb');

const DEFAULT_GOALS = {
  goalType: 'Performance / Maintenance',
  calories: 2300,
  protein: 135,
  carbs: 260,
  fat: 72,
  waterLiters: 3.0,
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function loadStore() {
  try {
    if (!fs.existsSync(STORE_FILE)) return { users: {} };
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
    return parsed && typeof parsed === 'object' && parsed.users ? parsed : { users: {} };
  } catch (err) {
    console.error('nutritionStore read error:', err.message);
    return { users: {} };
  }
}

function saveStore(store) {
  ensureDir();
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

function getUserBucket(store, userId) {
  const key = userId || 'default';
  if (!store.users[key]) {
    store.users[key] = { logs: [], customFoods: [], goals: { ...DEFAULT_GOALS }, waterByDate: {} };
  }
  const b = store.users[key];
  if (!Array.isArray(b.logs)) b.logs = [];
  if (!Array.isArray(b.customFoods)) b.customFoods = [];
  if (!b.goals || typeof b.goals !== 'object') b.goals = { ...DEFAULT_GOALS };
  if (!b.waterByDate || typeof b.waterByDate !== 'object') b.waterByDate = {};
  return b;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function getCatalog(userId, query = '', category = '', diet = '', region = '') {
  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  const all = [
    ...bucket.customFoods.map((f) => ({ ...f, isCustom: true })),
    ...INDIAN_FOODS.map((f) => ({ ...f, isCustom: false })),
  ];
  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || '').trim();
  const dt = String(diet || '').trim().toLowerCase();
  const reg = String(region || '').trim();
  return all.filter((item) => {
    if (cat && cat !== 'All') {
      if (cat === 'My Custom Foods') {
        if (!item.isCustom) return false;
      } else if (item.category !== cat) {
        return false;
      }
    }
    if (dt && dt !== 'all' && String(item.diet || 'veg').toLowerCase() !== dt) {
      return false;
    }
    if (reg && reg !== 'All Regions' && item.region && item.region !== reg) {
      return false;
    }
    if (!q) return true;
    const hay = [item.name, item.category, item.region || '', item.diet || '', item.servingLabel, ...(item.aliases || [])].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

function addCustomFood(userId, input = {}) {
  const name = String(input.name || '').trim();
  if (!name) return { ok: false, error: 'Food name is required.' };
  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  const food = {
    id: `custom_${crypto.randomBytes(6).toString('hex')}`,
    name,
    category: String(input.category || 'My Custom Foods').trim(),
    servingLabel: String(input.servingLabel || '1 serving').trim(),
    unit: String(input.unit || 'serving').trim(),
    aliases: [name.toLowerCase()],
    calories: Math.max(0, Math.round(Number(input.calories) || 0)),
    protein: Math.max(0, round1(input.protein)),
    carbs: Math.max(0, round1(input.carbs)),
    fat: Math.max(0, round1(input.fat)),
    fiber: Math.max(0, round1(input.fiber)),
    isCustom: true,
    createdAt: new Date().toISOString(),
  };
  bucket.customFoods.unshift(food);
  saveStore(store);
  return { ok: true, food };
}

function sumMacros(items) {
  return items.reduce(
    (acc, it) => {
      acc.calories += Number(it.calories) || 0;
      acc.protein += Number(it.protein) || 0;
      acc.carbs += Number(it.carbs) || 0;
      acc.fat += Number(it.fat) || 0;
      acc.fiber += Number(it.fiber) || 0;
      return acc;
    },
    { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
  );
}

function getNutritionDay(userId, dateStr) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '')) ? String(dateStr) : todayIso();
  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  const dayLogs = bucket.logs.filter((l) => l.date === date);
  const rawTotals = sumMacros(dayLogs);
  const totals = {
    calories: Math.round(rawTotals.calories),
    protein: round1(rawTotals.protein),
    carbs: round1(rawTotals.carbs),
    fat: round1(rawTotals.fat),
    fiber: round1(rawTotals.fiber),
  };

  // Build 7-day trend ending at `date`
  const baseDate = new Date(`${date}T12:00:00Z`);
  const trend7 = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(baseDate.getTime() - i * 86400000).toISOString().slice(0, 10);
    const logs = bucket.logs.filter((l) => l.date === d);
    const t = sumMacros(logs);
    trend7.push({
      date: d,
      label: d.slice(5),
      calories: Math.round(t.calories),
      protein: round1(t.protein),
      carbs: round1(t.carbs),
      fat: round1(t.fat),
    });
  }

  return {
    date,
    goals: bucket.goals,
    totals,
    waterMl: Number(bucket.waterByDate[date]) || 0,
    logs: dayLogs,
    trend7,
    customFoodCount: bucket.customFoods.length,
    catalogCount: INDIAN_FOODS.length + bucket.customFoods.length,
  };
}

function logFoodItems(userId, { items, date, mealType, source }) {
  const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : todayIso();
  const meal = ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'].includes(mealType) ? mealType : 'Lunch';
  const arr = Array.isArray(items) ? items : [items];
  const valid = arr.filter((i) => i && String(i.name || '').trim());
  if (valid.length === 0) return { ok: false, error: 'No valid food items provided.' };

  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  const now = new Date().toISOString();
  const saved = valid.map((it) => {
    const entry = {
      id: `meal_${crypto.randomBytes(6).toString('hex')}`,
      date: targetDate,
      mealType: ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'].includes(it.mealType) ? it.mealType : meal,
      name: String(it.name).trim(),
      quantity: round1(it.quantity > 0 ? it.quantity : 1),
      unit: String(it.unit || it.servingLabel || 'serving').trim(),
      calories: Math.max(0, Math.round(Number(it.calories) || 0)),
      protein: Math.max(0, round1(it.protein)),
      carbs: Math.max(0, round1(it.carbs)),
      fat: Math.max(0, round1(it.fat)),
      fiber: Math.max(0, round1(it.fiber)),
      source: String(source || it.source || 'catalog'),
      createdAt: now,
    };
    bucket.logs.unshift(entry);
    return entry;
  });
  saveStore(store);
  return { ok: true, added: saved, day: getNutritionDay(userId, targetDate) };
}

function deleteFoodLog(userId, logId) {
  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  const before = bucket.logs.length;
  bucket.logs = bucket.logs.filter((l) => l.id !== logId);
  if (bucket.logs.length === before) return { ok: false, error: 'Log entry not found.' };
  saveStore(store);
  return { ok: true };
}

function updateGoals(userId, input = {}) {
  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  bucket.goals = {
    goalType: String(input.goalType || bucket.goals.goalType || DEFAULT_GOALS.goalType).trim(),
    calories: Math.max(1000, Math.min(6000, Math.round(Number(input.calories) || bucket.goals.calories))),
    protein: Math.max(40, Math.min(350, Math.round(Number(input.protein) || bucket.goals.protein))),
    carbs: Math.max(20, Math.min(800, Math.round(Number(input.carbs) || bucket.goals.carbs))),
    fat: Math.max(20, Math.min(250, Math.round(Number(input.fat) || bucket.goals.fat))),
    waterLiters: Math.max(1, Math.min(8, round1(Number(input.waterLiters) || bucket.goals.waterLiters))),
  };
  saveStore(store);
  return { ok: true, goals: bucket.goals };
}

function updateWater(userId, { date, addMl, setMl }) {
  const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : todayIso();
  const store = loadStore();
  const bucket = getUserBucket(store, userId);
  const cur = Number(bucket.waterByDate[targetDate]) || 0;
  const next = setMl !== undefined ? Math.max(0, Math.round(Number(setMl) || 0)) : Math.max(0, cur + Math.round(Number(addMl) || 0));
  bucket.waterByDate[targetDate] = next;
  saveStore(store);
  return { ok: true, date: targetDate, waterMl: next };
}

// Local Indian Food NLP Parser Fallback (works with zero API cost/quota)
function parseMealLocally(text, userId, fallbackMealType) {
  const catalog = getCatalog(userId);
  const cleaned = String(text || '')
    .replace(/\b(had|ate|for breakfast|for lunch|for dinner|for snack|morning|evening|night|with|and|plus|along with)\b/gi, ',')
    .replace(/\+/g, ',')
    .replace(/\n+/g, ',');
  const clauses = cleaned.split(/[,;]+/).map((c) => c.trim()).filter((c) => c.length >= 2);
  const items = [];

  for (const clause of clauses) {
    const low = clause.toLowerCase();
    // Parse quantity modifier: "2", "1.5", "half", "100g", "200 ml"
    let qty = 1;
    let gramMode = null;
    const gMatch = low.match(/(\d+(?:\.\d+)?)\s*(g|gm|gms|gram|grams|ml)\b/);
    if (gMatch) {
      gramMode = { amount: Number(gMatch[1]), unit: gMatch[2] };
    } else if (/\bhalf\b/.test(low)) {
      qty = 0.5;
    } else if (/\bquarter\b/.test(low)) {
      qty = 0.25;
    } else {
      const nMatch = low.match(/(?:^|\s)(\d+(?:\.\d+)?)\b/);
      if (nMatch) qty = Math.max(0.25, Math.min(20, Number(nMatch[1])));
    }

    // Score best catalog match by longest alias/name substring
    let best = null;
    let bestLen = 0;
    for (const food of catalog) {
      const candidates = [food.name.toLowerCase(), ...(food.aliases || []).map((a) => a.toLowerCase())];
      for (const alias of candidates) {
        if (alias.length >= 3 && low.includes(alias) && alias.length > bestLen) {
          best = food;
          bestLen = alias.length;
        }
      }
    }

    if (best) {
      let mult = qty;
      let unit = best.unit || 'serving';
      if (gramMode) {
        const refG = best.servingLabel.match(/(\d+)\s*(?:g|ml)/i);
        const baseAmt = refG ? Number(refG[1]) : 100;
        mult = gramMode.amount / baseAmt;
        qty = gramMode.amount;
        unit = gramMode.unit;
      }
      items.push({
        name: best.name,
        quantity: round1(qty),
        unit,
        calories: Math.round(best.calories * mult),
        protein: round1(best.protein * mult),
        carbs: round1(best.carbs * mult),
        fat: round1(best.fat * mult),
        fiber: round1(best.fiber * mult),
        mealType: fallbackMealType || 'Lunch',
        source: 'local-nlp',
      });
    }
  }
  return items;
}

function guessMealType(text, explicit) {
  if (['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'].includes(explicit)) return explicit;
  const low = String(text || '').toLowerCase();
  if (/breakfast|morning|poha|upma|idli|dosa|paratha|chai/.test(low)) return 'Breakfast';
  if (/post workout|pre workout|whey|protein shake/.test(low)) return 'Pre/Post Workout';
  if (/dinner|night/.test(low)) return 'Dinner';
  if (/snack|evening|makhana|samosa|chaas/.test(low)) return 'Snack';
  return 'Lunch';
}

async function parseFreeTextMeal(text, userId, apiConfig = {}, explicitMealType = '') {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { ok: false, error: 'Please describe your meal (e.g. "2 roti, 1 katori dal tadka, 100g paneer bhurji").' };
  const mealType = guessMealType(cleanText, explicitMealType);

  const geminiKey = (apiConfig.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  const openaiKey = (apiConfig.openaiApiKey || process.env.OPENAI_API_KEY || '').trim();

  const prompt = `You are a sports nutritionist specialized in Indian home-cooked & restaurant foods.
Parse the user's meal description into individual food items with realistic nutrition estimates (calories, protein g, carbs g, fat g, fiber g).
Account carefully for Indian portion sizes (katori ≈ 150g, small/large bowl, medium roti ≈ 35g, cooked rice, oil/ghee, grams/ml).
Respond with STRICT JSON ONLY (no markdown, no explanation):
{
  "mealType": "${mealType}",
  "items": [
    { "name": "Wheat Roti", "quantity": 2, "unit": "roti", "calories": 208, "protein": 6.2, "carbs": 37, "fat": 2.8, "fiber": 5.0 }
  ]
}
Meal description: "${cleanText.replace(/"/g, "'")}"`;

  // 1. Try Gemini AI (matches repo's working model & x-goog-api-key header)
  if (geminiKey) {
    for (const model of ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest']) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': geminiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
          }),
        });
        if (!res.ok) continue;
        const json = await res.json();
        const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
          const items = parsed.items.map((it) => ({
            name: String(it.name || 'Food item').trim(),
            quantity: round1(Number(it.quantity) || 1),
            unit: String(it.unit || 'serving').trim(),
            calories: Math.max(0, Math.round(Number(it.calories) || 0)),
            protein: Math.max(0, round1(it.protein)),
            carbs: Math.max(0, round1(it.carbs)),
            fat: Math.max(0, round1(it.fat)),
            fiber: Math.max(0, round1(it.fiber)),
            mealType: ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'].includes(parsed.mealType) ? parsed.mealType : mealType,
            source: 'gemini-ai',
          }));
          const rawT = sumMacros(items);
          return {
            ok: true,
            provider: `Gemini AI (${model})`,
            mealType: items[0].mealType,
            items,
            totals: {
              calories: Math.round(rawT.calories),
              protein: round1(rawT.protein),
              carbs: round1(rawT.carbs),
              fat: round1(rawT.fat),
              fiber: round1(rawT.fiber),
            },
          };
        }
      } catch (_) {
        // try next model or fallback
      }
    }
  }

  // 2. Try OpenAI fallback
  if (openaiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const parsed = JSON.parse(json?.choices?.[0]?.message?.content || '{}');
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          const items = parsed.items.map((it) => ({
            name: String(it.name || 'Food item').trim(),
            quantity: round1(Number(it.quantity) || 1),
            unit: String(it.unit || 'serving').trim(),
            calories: Math.max(0, Math.round(Number(it.calories) || 0)),
            protein: Math.max(0, round1(it.protein)),
            carbs: Math.max(0, round1(it.carbs)),
            fat: Math.max(0, round1(it.fat)),
            fiber: Math.max(0, round1(it.fiber)),
            mealType,
            source: 'openai',
          }));
          const rawT = sumMacros(items);
          return {
            ok: true,
            provider: 'OpenAI (gpt-4o-mini)',
            mealType,
            items,
            totals: {
              calories: Math.round(rawT.calories),
              protein: round1(rawT.protein),
              carbs: round1(rawT.carbs),
              fat: round1(rawT.fat),
              fiber: round1(rawT.fiber),
            },
          };
        }
      }
    } catch (_) {}
  }

  // 3. Local Indian Food NLP Engine fallback
  const localItems = parseMealLocally(cleanText, userId, mealType);
  if (localItems.length === 0) {
    return {
      ok: false,
      error: 'Could not recognize those items locally. Try naming dishes like "2 roti, 1 katori dal tadka, 100g paneer bhurji" or add a custom Indian food below.',
    };
  }
  const rawT = sumMacros(localItems);
  return {
    ok: true,
    provider: 'Local Indian Food NLP',
    mealType,
    items: localItems,
    totals: {
      calories: Math.round(rawT.calories),
      protein: round1(rawT.protein),
      carbs: round1(rawT.carbs),
      fat: round1(rawT.fat),
      fiber: round1(rawT.fiber),
    },
  };
}

async function parseMealImage({ imageBase64, mimeType, note, apiConfig = {}, explicitMealType = '' }) {
  const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
  let raw = String(imageBase64 || '').trim();
  let mime = String(mimeType || '').trim().toLowerCase();

  // Support full data URL ("data:image/jpeg;base64,...")
  const dataUrlMatch = raw.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    mime = dataUrlMatch[1].toLowerCase();
    raw = dataUrlMatch[2];
  }
  raw = raw.replace(/\s+/g, '');
  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (!mime) mime = 'image/jpeg';

  if (!allowedMimes.has(mime)) {
    return { ok: false, error: 'Unsupported image format. Please use JPEG, PNG, or WebP.' };
  }
  if (!raw || raw.length < 100) {
    return { ok: false, error: 'Please capture or upload a valid food image.' };
  }
  if (raw.length > 11 * 1024 * 1024) {
    return { ok: false, error: 'Image is too large (max ~8 MB after encoding). Try a smaller photo.' };
  }

  const hint = String(note || '').trim();
  const mealType = guessMealType(hint, explicitMealType);
  const geminiKey = (apiConfig.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  const openaiKey = (apiConfig.openaiApiKey || process.env.OPENAI_API_KEY || '').trim();

  const prompt = `You are a sports nutritionist specialized in Indian home-cooked, South Indian, North Indian, and restaurant foods.
Analyze this food photo carefully. Identify every visible dish/item, estimate realistic portion sizes (using Indian units like roti, katori, bowl, plate, idli, dosa, piece, cup, glass, tbsp, or grams), and compute accurate calories, protein (g), carbs (g), fat (g), and fiber (g).
${hint ? `User note for extra accuracy: "${hint.replace(/"/g, "'")}"` : ''}
If the image does NOT appear to show food or drinks, return {"items": [], "summary": "No food detected in this image."}.
Respond with STRICT JSON ONLY (no markdown, no explanation):
{
  "mealType": "${mealType}",
  "confidence": "high",
  "summary": "Brief one-sentence description of the plate",
  "items": [
    { "name": "Wheat Roti", "quantity": 2, "unit": "roti", "calories": 208, "protein": 6.2, "carbs": 37, "fat": 2.8, "fiber": 5.0 }
  ]
}`;

  const normalizeItems = (arr, fallbackMeal, src) =>
    arr.map((it) => ({
      name: String(it.name || 'Food item').trim(),
      quantity: round1(Number(it.quantity) || 1),
      unit: String(it.unit || 'serving').trim(),
      calories: Math.max(0, Math.round(Number(it.calories) || 0)),
      protein: Math.max(0, round1(it.protein)),
      carbs: Math.max(0, round1(it.carbs)),
      fat: Math.max(0, round1(it.fat)),
      fiber: Math.max(0, round1(it.fiber)),
      mealType: fallbackMeal,
      source: src,
    }));

  // 1. Gemini Vision
  let lastAiError = '';
  if (geminiKey) {
    for (const model of ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest']) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          signal: AbortSignal.timeout(25000),
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': geminiKey,
          },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: prompt },
                { inlineData: { mimeType: mime, data: raw } },
              ],
            }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
          }),
        });
        if (!res.ok) {
          console.warn(`Gemini Vision (${model}) HTTP ${res.status}`);
          lastAiError = `Gemini Vision (${model}) returned HTTP ${res.status}`;
          continue;
        }
        const json = await res.json();
        const textOut = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const cleaned = textOut.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) {
          return { ok: false, error: parsed?.summary || 'No recognizable food items were detected in this image. Try a clearer, well-lit photo.' };
        }
        const resolvedMeal = ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'].includes(parsed.mealType) ? parsed.mealType : mealType;
        const items = normalizeItems(parsed.items, resolvedMeal, 'gemini-vision');
        const rawT = sumMacros(items);
        return {
          ok: true,
          provider: `Gemini Vision (${model})`,
          mealType: resolvedMeal,
          confidence: String(parsed.confidence || 'medium').toLowerCase(),
          summary: String(parsed.summary || '').trim(),
          items,
          totals: {
            calories: Math.round(rawT.calories),
            protein: round1(rawT.protein),
            carbs: round1(rawT.carbs),
            fat: round1(rawT.fat),
            fiber: round1(rawT.fiber),
          },
        };
      } catch (err) {
        console.warn(`Gemini Vision (${model}) error:`, err.message);
        lastAiError = err.message;
      }
    }
  }

  // 2. OpenAI Vision fallback
  if (openaiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(25000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:${mime};base64,${raw}` } },
            ],
          }],
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const parsed = JSON.parse(json?.choices?.[0]?.message?.content || '{}');
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          const resolvedMeal = ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'].includes(parsed.mealType) ? parsed.mealType : mealType;
          const items = normalizeItems(parsed.items, resolvedMeal, 'openai-vision');
          const rawT = sumMacros(items);
          return {
            ok: true,
            provider: 'OpenAI Vision (gpt-4o-mini)',
            mealType: resolvedMeal,
            confidence: String(parsed.confidence || 'medium').toLowerCase(),
            summary: String(parsed.summary || '').trim(),
            items,
            totals: {
              calories: Math.round(rawT.calories),
              protein: round1(rawT.protein),
              carbs: round1(rawT.carbs),
              fat: round1(rawT.fat),
              fiber: round1(rawT.fiber),
            },
          };
        }
        return { ok: false, error: parsed?.summary || 'No food items detected in this image.' };
      }
      } catch (err) {
        console.warn('OpenAI Vision error:', err.message);
        lastAiError = err.message;
      }
  }

  return {
    ok: false,
    error: lastAiError
      ? `AI Vision failed (${lastAiError}). Please retry or use text/catalog logging.`
      : 'AI Vision is not available. Check your Gemini or OpenAI API key in settings, or use text/catalog logging.',
  };
}

module.exports = {
  INDIAN_FOODS,
  getCatalog,
  addCustomFood,
  getNutritionDay,
  logFoodItems,
  deleteFoodLog,
  updateGoals,
  updateWater,
  parseFreeTextMeal,
  parseMealImage,
};
