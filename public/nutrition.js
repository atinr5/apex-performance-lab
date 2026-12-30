/**
 * Apex Performance Lab — Nutrition & Indian Food Logging Lab
 * Features:
 *  - Free-text AI Meal Log Generator (Gemini AI + Local Indian Food NLP fallback)
 *  - Editable parsed preview before saving (or one-click Parse & Save)
 *  - Searchable Indian Food Reference Catalog (65+ everyday dishes w/ katori/roti/idli/bowl units)
 *  - Custom Indian Food / Homemade Recipe Creator (per-user persistent)
 *  - Daily Calorie, Protein, Carbs, Fat, Fiber & Hydration tracker
 *  - 7-Day Calorie & Protein Trend Chart (Chart.js)
 *  - Zero mock logs: starts cleanly empty until real meals are logged.
 */
(function () {
  const nState = {
    date: new Date().toISOString().slice(0, 10),
    mealType: 'Lunch',
    day: null,
    catalog: [],
    query: '',
    category: 'All',
    diet: 'all',
    region: 'All Regions',
    showLimit: 24,
    parsedPreview: null,
    parsedProvider: '',
    parsedSummary: '',
    parsedConfidence: '',
    isParsing: false,
    inputMode: 'text', // 'text' | 'scan'
    imageDataUrl: null,
    imageMime: 'image/jpeg',
    imageNote: '',
    cameraActive: false,
    cameraStream: null,
    showCustomForm: false,
    showGoalForm: false,
    notice: null,
    chart: null,
  };

  function stopCamera() {
    if (nState.cameraStream) {
      try { nState.cameraStream.getTracks().forEach((tr) => tr.stop()); } catch (_) {}
      nState.cameraStream = null;
    }
    nState.cameraActive = false;
  }

  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const fileMime = String(file.type || '').toLowerCase();
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.onload = () => {
        const rawDataUrl = String(reader.result || '');
        const img = new Image();
        img.onerror = () => {
          // Browsers like Chrome desktop cannot decode HEIC/HEIF natively; pass through to Gemini Vision if <= 8MB
          if ((fileMime === 'image/heic' || fileMime === 'image/heif') && file.size <= 8 * 1024 * 1024) {
            resolve({ dataUrl: rawDataUrl, mimeType: fileMime });
            return;
          }
          reject(new Error('Invalid image file. Try a JPEG, PNG, or WebP photo.'));
        };
        img.onload = () => {
          const maxDim = 1280;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const scale = maxDim / Math.max(width, height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          resolve({ dataUrl, mimeType: 'image/jpeg' });
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function pct(val, target) {
    if (!target || target <= 0) return 0;
    return Math.min(100, Math.round(((Number(val) || 0) / target) * 100));
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch (_) {
      if (res.status === 413) throw new Error('Image is too large for the server. Try a smaller photo.');
      throw new Error(`Unexpected server response (HTTP ${res.status}). Please try again.`);
    }
    if (!res.ok) throw new Error((json && json.error) || `Request failed (${res.status})`);
    return json;
  }

  async function loadAll() {
    const [dayRes, catRes] = await Promise.all([
      api(`/api/nutrition?date=${encodeURIComponent(nState.date)}`),
      api(`/api/nutrition/catalog?q=${encodeURIComponent(nState.query)}&category=${encodeURIComponent(nState.category)}&diet=${encodeURIComponent(nState.diet)}&region=${encodeURIComponent(nState.region)}`),
    ]);
    nState.day = dayRes;
    nState.catalog = Array.isArray(catRes.items) ? catRes.items : [];
  }

  async function refreshCatalogOnly() {
    try {
      const catRes = await api(`/api/nutrition/catalog?q=${encodeURIComponent(nState.query)}&category=${encodeURIComponent(nState.category)}&diet=${encodeURIComponent(nState.diet)}&region=${encodeURIComponent(nState.region)}`);
      nState.catalog = Array.isArray(catRes.items) ? catRes.items : [];
      renderCatalogGrid();
    } catch (_) {}
  }

  function dietDot(diet) {
    const d = String(diet || 'veg').toLowerCase();
    const col = d === 'non-veg' ? '#ff5d6c' : d === 'egg' ? '#ffb830' : '#00f5b8';
    const title = d === 'non-veg' ? 'Non-Veg' : d === 'egg' ? 'Egg' : 'Vegetarian';
    return `<span title="${title}" style="width:11px;height:11px;border-radius:3px;border:1.5px solid ${col};display:inline-grid;place-items:center;flex-shrink:0;margin-top:2px"><i style="width:5px;height:5px;border-radius:99px;background:${col};display:block"></i></span>`;
  }

  function renderCatalogGrid() {
    const grid = document.getElementById('nut-catalog-grid');
    if (!grid) return;
    if (!nState.catalog.length) {
      grid.innerHTML = `<div class="col-span-full py-8 text-center text-xs text-slate-400">No foods match your filters. Try clearing search or use <strong>Generate Meal Log with AI</strong> above.</div>`;
      return;
    }
    const visible = nState.catalog.slice(0, nState.showLimit);
    const remaining = Math.max(0, nState.catalog.length - visible.length);
    grid.innerHTML = visible.map((f) => {
      const giCls = f.gi === 'low' ? 'text-[#00f5b8] bg-[#00f5b8]/12' : f.gi === 'high' ? 'text-[#ff5d6c] bg-[#ff5d6c]/12' : 'text-[#ffb830] bg-[#ffb830]/12';
      return `
      <div class="rounded-2xl p-3.5 bg-[#0b0f17] border border-white/10 hover:border-[#ffb830]/45 transition flex flex-col justify-between gap-2.5">
        <div>
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-start gap-2 min-w-0">
              ${dietDot(f.diet)}
              <div class="text-xs font-bold text-white leading-snug">${esc(f.name)}</div>
            </div>
            <span class="px-1.5 py-0.5 rounded-md text-[9.5px] font-bold shrink-0 ${f.isCustom ? 'bg-[#a58bff]/20 text-[#a58bff]' : 'bg-white/10 text-slate-300'}">${f.isCustom ? 'Custom' : esc(f.region || f.category.split(' ')[0])}</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 mt-1">
            <span class="text-[10.5px] text-slate-400">${esc(f.servingLabel)}</span>
            ${f.gi ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${giCls}">${esc(f.gi)} GI</span>` : ''}
          </div>
        </div>
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-2 text-[10.5px] font-semibold">
            <span class="text-[#ffb830]">${f.calories} kcal</span>
            <span class="text-[#00f5b8]">P ${f.protein}g</span>
            <span class="text-[#38d9ff]">C ${f.carbs}g</span>
            <span class="text-[#a58bff]">F ${f.fat}g</span>
          </div>
          ${(f.fiber != null || f.sugar != null || f.sodiumMg != null) ? `
            <div class="flex flex-wrap items-center gap-2 text-[9.5px] text-slate-400">
              ${f.fiber ? `<span>Fib ${f.fiber}g</span>` : ''}
              ${f.sugar ? `<span>Sug ${f.sugar}g</span>` : ''}
              ${f.sodiumMg ? `<span>Na ${f.sodiumMg}mg</span>` : ''}
            </div>
          ` : ''}
        </div>
        <div class="flex items-center gap-1.5 pt-1">
          <select data-food-mult="${esc(f.id)}" class="px-2 py-1.5 rounded-lg text-[11px] font-bold bg-[#141a26] border border-white/10 text-white">
            <option value="0.5">0.5×</option>
            <option value="1" selected>1×</option>
            <option value="1.5">1.5×</option>
            <option value="2">2×</option>
            <option value="3">3×</option>
          </select>
          <button data-nut-add="${esc(f.id)}" class="flex-1 py-1.5 px-2.5 rounded-lg bg-[#00f5b8] text-[#081214] text-[11px] font-extrabold shadow-[0_2px_0_#00a37b] active:translate-y-0.5 active:shadow-none transition">
            + Add
          </button>
        </div>
      </div>
    `;
    }).join('') + (remaining > 0 ? `
      <div class="col-span-full flex justify-center pt-2">
        <button type="button" data-nut-action="show-more" class="apex-sec-btn text-xs">
          Show More Foods (${remaining} remaining of ${nState.catalog.length})
        </button>
      </div>
    ` : '');
  }

  function renderTrendChart() {
    const canvas = document.getElementById('nut-trend-chart');
    if (!canvas || !window.Chart || !nState.day || !Array.isArray(nState.day.trend7)) return;
    if (nState.chart) nState.chart.destroy();
    const trend = nState.day.trend7;
    nState.chart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: trend.map((t) => t.label),
        datasets: [
          {
            label: 'Calories (kcal)',
            data: trend.map((t) => t.calories),
            backgroundColor: 'rgba(255, 184, 48, 0.85)',
            borderRadius: 8,
            yAxisID: 'y',
          },
          {
            label: 'Protein (g)',
            type: 'line',
            data: trend.map((t) => t.protein),
            borderColor: '#00f5b8',
            backgroundColor: '#00f5b8',
            borderWidth: 3,
            tension: 0.35,
            pointRadius: 4,
            yAxisID: 'y1',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { color: '#c7d3e2', font: { size: 11 } } } },
        scales: {
          x: { ticks: { color: '#93a4b8', font: { size: 11 } }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: '#ffb830', font: { size: 10 } }, grid: { color: 'rgba(238,244,248,0.06)' } },
          y1: { position: 'right', beginAtZero: true, ticks: { color: '#00f5b8', font: { size: 10 } }, grid: { display: false } },
        },
      },
    });
  }

  function renderHtml() {
    const root = document.getElementById('nutrition-native-root');
    if (!root) return;
    const d = nState.day || { date: nState.date, goals: { calories: 2300, protein: 135, carbs: 260, fat: 72, waterLiters: 3, goalType: 'Performance / Maintenance' }, totals: { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }, waterMl: 0, logs: [], trend7: [], catalogCount: 0 };
    const t = d.totals;
    const g = d.goals;
    const calRem = Math.max(0, g.calories - t.calories);
    const meals = ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Pre/Post Workout'];
    const categories = ['All', 'Roti & Rice', 'Dal & Curry', 'South Indian', 'Protein', 'Snacks & Drinks', 'Street & Sweets', 'Fried & Fast Food', 'Global & Café', 'My Custom Foods'];
    const regions = ['All Regions', 'Pan-India', 'North India', 'South India', 'East / Bengal', 'West', 'Fitness & Gym', 'Global'];
    const auraCal = (typeof window.getApexLiveBurnCalories === 'function' ? window.getApexLiveBurnCalories() : null);

    root.innerHTML = `
      <!-- Top Date, Goal & Hydration Bar -->
      <div class="apex-neural-banner flex-wrap justify-between" style="border-color:rgba(255,184,48,0.28);background:radial-gradient(60% 120% at 0% 50%, rgba(255,184,48,0.14), transparent 58%), #10151f">
        <div class="flex flex-wrap items-center gap-3">
          <div class="apex-neural-icon" style="background:#ffb830;box-shadow:0 4px 0 #c28612">
            <i data-lucide="utensils" class="w-5 h-5"></i>
          </div>
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="apex-neural-title" style="color:#ffb830">Daily Fuel &amp; Indian Nutrition Log</span>
              <span class="apex-ai-provider">${esc(g.goalType)}</span>
              ${auraCal ? `<span class="apex-ai-provider" style="color:#00f5b8">Live Burn: ${auraCal.toLocaleString()} kcal</span>` : ''}
            </div>
            <div class="text-xs text-slate-300 mt-0.5">${d.catalogCount} Indian &amp; custom foods indexed · Type any meal naturally or quick-add below.</div>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input id="nut-date-input" type="date" value="${esc(nState.date)}" class="px-3 py-2 text-xs font-bold" />
          <button data-nut-action="water-250" class="apex-sec-btn flex items-center gap-1.5" style="background:#38d9ff;color:#081214;border:0;box-shadow:0 3px 0 #1e96b8">
            <i data-lucide="droplet" class="w-3.5 h-3.5"></i>
            <span>+250ml (${(d.waterMl / 1000).toFixed(2)}L)</span>
          </button>
          <button data-nut-action="toggle-goals" class="apex-sec-btn flex items-center gap-1.5">
            <i data-lucide="sliders" class="w-3.5 h-3.5 text-[#ffb830]"></i>
            <span>Targets</span>
          </button>
        </div>
      </div>

      ${nState.notice ? `
        <div class="rounded-2xl px-4 py-3 border text-xs font-semibold flex items-center justify-between gap-2 ${nState.notice.ok ? 'bg-[#00f5b8]/10 border-[#00f5b8]/35 text-[#8afbe0]' : 'bg-[#ff5d6c]/12 border-[#ff5d6c]/40 text-[#ffb3ba]'}">
          <span>${esc(nState.notice.msg)}</span>
          <button data-nut-action="dismiss-notice" class="underline opacity-80 hover:opacity-100">Dismiss</button>
        </div>
      ` : ''}

      ${nState.showGoalForm ? `
        <form id="nut-goals-form" class="apex-chart-card accent-amber space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-bold text-white">Customize Daily Nutrition Targets</h3>
            <button type="button" data-nut-action="toggle-goals" class="text-xs text-slate-400 hover:text-white">Close</button>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
            <select name="goalType" class="col-span-2 px-3 py-2">
              ${['Fat Loss', 'Performance / Maintenance', 'Muscle Gain', 'Race Fueling'].map((gt) => `<option ${g.goalType === gt ? 'selected' : ''}>${gt}</option>`).join('')}
            </select>
            <input name="calories" type="number" value="${g.calories}" placeholder="Calories" class="px-3 py-2" title="Daily kcal target" />
            <input name="protein" type="number" value="${g.protein}" placeholder="Protein g" class="px-3 py-2" title="Protein (g)" />
            <input name="carbs" type="number" value="${g.carbs}" placeholder="Carbs g" class="px-3 py-2" title="Carbs (g)" />
            <input name="fat" type="number" value="${g.fat}" placeholder="Fat g" class="px-3 py-2" title="Fat (g)" />
          </div>
          <div class="flex justify-end">
            <button type="submit" class="px-4 py-2 rounded-xl bg-[#00f5b8] text-[#081214] text-xs font-extrabold shadow-[0_3px_0_#00a37b]">Save Targets</button>
          </div>
        </form>
      ` : ''}

      <!-- 4 Bold Color-Top Macro KPI Cards -->
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="apex-kpi-card tone-amber">
          <div class="apex-kpi-top"><span class="apex-kpi-label">Calories</span><span class="apex-kpi-icon"><i data-lucide="flame" class="w-4 h-4"></i></span></div>
          <div class="flex items-baseline gap-2"><span class="apex-kpi-val">${t.calories.toLocaleString()}</span><span class="apex-kpi-unit">/ ${g.calories.toLocaleString()} kcal</span></div>
          <div class="apex-kpi-gauge"><i style="width:${pct(t.calories, g.calories)}%"></i></div>
          <div class="apex-kpi-sub">${calRem.toLocaleString()} kcal remaining · ${pct(t.calories, g.calories)}%</div>
        </div>
        <div class="apex-kpi-card tone-mint">
          <div class="apex-kpi-top"><span class="apex-kpi-label">Protein</span><span class="apex-kpi-icon"><i data-lucide="zap" class="w-4 h-4"></i></span></div>
          <div class="flex items-baseline gap-2"><span class="apex-kpi-val">${t.protein}</span><span class="apex-kpi-unit">/ ${g.protein} g</span></div>
          <div class="apex-kpi-gauge"><i style="width:${pct(t.protein, g.protein)}%"></i></div>
          <div class="apex-kpi-sub">${Math.max(0, Math.round(g.protein - t.protein))} g left · Muscle recovery</div>
        </div>
        <div class="apex-kpi-card tone-cyan">
          <div class="apex-kpi-top"><span class="apex-kpi-label">Carbs</span><span class="apex-kpi-icon"><i data-lucide="wheat" class="w-4 h-4"></i></span></div>
          <div class="flex items-baseline gap-2"><span class="apex-kpi-val">${t.carbs}</span><span class="apex-kpi-unit">/ ${g.carbs} g</span></div>
          <div class="apex-kpi-gauge"><i style="width:${pct(t.carbs, g.carbs)}%"></i></div>
          <div class="apex-kpi-sub">Fiber: ${t.fiber} g · Glycogen fuel</div>
        </div>
        <div class="apex-kpi-card tone-iris">
          <div class="apex-kpi-top"><span class="apex-kpi-label">Fat &amp; Hydration</span><span class="apex-kpi-icon"><i data-lucide="droplet" class="w-4 h-4"></i></span></div>
          <div class="flex items-baseline gap-2"><span class="apex-kpi-val">${t.fat}</span><span class="apex-kpi-unit">/ ${g.fat} g fat</span></div>
          <div class="apex-kpi-gauge"><i style="width:${pct(d.waterMl, g.waterLiters * 1000)}%"></i></div>
          <div class="apex-kpi-sub">Water: ${(d.waterMl / 1000).toFixed(2)}L / ${g.waterLiters}L</div>
        </div>
      </div>

      <!-- FREE-TEXT & IMAGE SCAN AI MEAL LOG GENERATOR -->
      <div class="apex-ai-brief">
        <div class="apex-ai-brief-head">
          <div class="flex flex-wrap items-center gap-2.5">
            <span class="apex-ai-icon"><i data-lucide="sparkles" class="w-4 h-4"></i></span>
            <span class="apex-ai-title">Generate Meal Log with AI</span>
            <span class="apex-ai-provider">${esc(nState.parsedProvider || 'Gemini Vision + Indian Food NLP')}</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <div class="inline-flex rounded-xl p-1 bg-[#080c12] border border-white/10 text-[11px] font-bold">
              <button type="button" data-nut-mode="text" class="px-3 py-1 rounded-lg transition ${nState.inputMode === 'text' ? 'bg-[#a58bff] text-[#081214] shadow-[0_2px_0_#6c4fd6]' : 'text-slate-300 hover:text-white'}">Type Meal</button>
              <button type="button" data-nut-mode="scan" class="px-3 py-1 rounded-lg transition flex items-center gap-1 ${nState.inputMode === 'scan' ? 'bg-[#00f5b8] text-[#081214] shadow-[0_2px_0_#00a37b]' : 'text-slate-300 hover:text-white'}">
                <i data-lucide="camera" class="w-3.5 h-3.5"></i> Scan Photo
              </button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              ${meals.map((m) => `
                <button type="button" data-nut-meal="${esc(m)}" class="px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${nState.mealType === m ? 'bg-[#ffb830] text-[#081214] shadow-[0_2px_0_#c28612]' : 'bg-white/5 text-slate-300 hover:bg-white/10'}">${esc(m)}</button>
              `).join('')}
            </div>
          </div>
        </div>

        ${nState.inputMode === 'text' ? `
          <textarea id="nut-free-text" rows="3" placeholder="Paste or type anything you ate — e.g. '2 wheat roti, 1 katori dal tadka, 100g paneer bhurji and 1 bowl curd for lunch' or '3 idli, sambar, 2 boiled eggs and 1 masala chai'" class="w-full px-4 py-3 text-sm"></textarea>
          <div class="flex flex-wrap items-center justify-between gap-2.5">
            <div class="flex flex-wrap gap-1.5">
              <button type="button" data-nut-example="2 roti, 1 katori dal tadka, 100g paneer bhurji, 1 katori curd" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300">North Indian Lunch</button>
              <button type="button" data-nut-example="3 idli, 1 katori sambar, 2 tbsp coconut chutney, 2 boiled eggs, 1 masala chai" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300">South Indian Breakfast</button>
              <button type="button" data-nut-example="1 plate chicken biryani, 1 katori raita, 1 glass chaas" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300">Biryani + Chaas</button>
              <button type="button" data-nut-example="1 bowl masala oats, 1 scoop whey protein, 1 banana, 10 almonds" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300">Post-Run Fuel</button>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" data-nut-action="parse-preview" ${nState.isParsing ? 'disabled' : ''} class="apex-ai-btn px-4 py-2 text-xs flex items-center gap-1.5">
                <i data-lucide="sparkles" class="w-3.5 h-3.5 ${nState.isParsing ? 'animate-spin' : ''}"></i>
                <span>${nState.isParsing ? 'Parsing meal...' : 'Generate Preview'}</span>
              </button>
              <button type="button" data-nut-action="parse-autosave" ${nState.isParsing ? 'disabled' : ''} class="px-4 py-2 rounded-xl bg-[#00f5b8] text-[#081214] text-xs font-extrabold shadow-[0_3px_0_#00a37b] hover:-translate-y-0.5 transition">
                Parse &amp; Log Immediately
              </button>
            </div>
          </div>
        ` : `
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
            <!-- Left: Live Camera / Upload Dropzone / Captured Preview -->
            <div id="nut-dropzone" class="nut-scan-wrap rounded-2xl border-2 border-dashed ${nState.imageDataUrl || nState.cameraActive ? 'border-[#00f5b8]/60 bg-[#070a10]' : 'border-white/15 bg-[#080c12] hover:border-[#00f5b8]/45'} min-h-[230px] flex flex-col items-center justify-center p-4 text-center gap-3 transition">
              ${nState.cameraActive ? `
                <video id="nut-camera-video" autoplay playsinline muted class="w-full max-h-[250px] object-cover rounded-xl"></video>
                <div class="flex gap-2">
                  <button type="button" data-nut-action="capture-frame" class="px-4 py-2 rounded-xl bg-[#00f5b8] text-[#081214] text-xs font-extrabold shadow-[0_3px_0_#00a37b] flex items-center gap-1.5">
                    <i data-lucide="aperture" class="w-4 h-4"></i> Capture Photo
                  </button>
                  <button type="button" data-nut-action="stop-camera" class="apex-sec-btn text-xs">Cancel</button>
                </div>
              ` : nState.imageDataUrl ? `
                ${nState.isParsing ? '<div class="nut-scan-beam"></div>' : ''}
                <img src="${nState.imageDataUrl}" alt="Captured meal" class="w-full max-h-[240px] object-contain rounded-xl" />
                <div class="flex flex-wrap justify-center gap-2">
                  <button type="button" data-nut-action="start-camera" class="apex-sec-btn py-1.5 px-3 text-[11px] flex items-center gap-1"><i data-lucide="camera" class="w-3.5 h-3.5"></i> Retake</button>
                  <label class="apex-sec-btn py-1.5 px-3 text-[11px] cursor-pointer flex items-center gap-1"><i data-lucide="upload" class="w-3.5 h-3.5"></i> Change Image<input id="nut-image-file" type="file" accept="image/*" class="hidden" /></label>
                  <button type="button" data-nut-action="clear-image" class="apex-sec-btn py-1.5 px-3 text-[11px] text-[#ff5d6c]">Remove</button>
                </div>
              ` : `
                <div class="apex-kpi-icon" style="width:52px;height:52px;border-radius:18px;--kpi-accent:#00f5b8;--kpi-lip:#00a37b">
                  <i data-lucide="scan-line" class="w-6 h-6"></i>
                </div>
                <div>
                  <div class="text-sm font-bold text-white">Capture or Drop a Food Photo</div>
                  <div class="text-xs text-slate-400 mt-0.5">Works with Indian thalis, bowls, rotis, biryanis, plates &amp; snacks.<br/>Processed in-memory with Gemini Vision — never stored on disk.</div>
                </div>
                <div class="flex flex-wrap justify-center gap-2 pt-1">
                  <button type="button" data-nut-action="start-camera" class="px-4 py-2 rounded-xl bg-[#00f5b8] text-[#081214] text-xs font-extrabold shadow-[0_3px_0_#00a37b] flex items-center gap-1.5">
                    <i data-lucide="camera" class="w-3.5 h-3.5"></i> Open Camera
                  </button>
                  <label class="apex-sec-btn text-xs cursor-pointer flex items-center gap-1.5">
                    <i data-lucide="upload" class="w-3.5 h-3.5 text-[#38d9ff]"></i> Upload Photo
                    <input id="nut-image-file" type="file" accept="image/*" class="hidden" />
                  </label>
                </div>
              `}
            </div>

            <!-- Right: Context Hint + Scan Actions -->
            <div class="rounded-2xl p-4 bg-[#080c12] border border-white/10 flex flex-col justify-between gap-3">
              <div class="space-y-2.5">
                <div class="text-xs font-extrabold uppercase tracking-wider text-[#00f5b8]">AI Vision Meal Scanner</div>
                <p class="text-xs text-slate-300 leading-relaxed">Snap your plate and AI identifies every dish, estimates Indian serving sizes (<code class="text-[#ffb830]">katori</code>, <code class="text-[#ffb830]">roti</code>, <code class="text-[#ffb830]">bowl</code>, <code class="text-[#ffb830]">grams</code>), and calculates calories, protein, carbs, fat &amp; fiber.</p>
                <div class="space-y-1">
                  <label for="nut-image-note" class="text-[11px] font-bold text-slate-300">Optional note for better accuracy</label>
                  <input id="nut-image-note" type="text" value="${esc(nState.imageNote)}" placeholder="e.g. 'Less ghee, 2 rotis stacked, homemade paneer'" class="w-full px-3 py-2 text-xs" />
                </div>
              </div>
              <div class="flex flex-wrap gap-2 pt-2">
                <button type="button" data-nut-action="scan-preview" ${(!nState.imageDataUrl || nState.isParsing) ? 'disabled' : ''} class="apex-ai-btn flex-1 px-4 py-2.5 text-xs flex items-center justify-center gap-1.5 disabled:opacity-45">
                  <i data-lucide="scan-line" class="w-3.5 h-3.5 ${nState.isParsing ? 'animate-spin' : ''}"></i>
                  <span>${nState.isParsing ? 'Scanning with AI...' : 'Scan & Preview'}</span>
                </button>
                <button type="button" data-nut-action="scan-autosave" ${(!nState.imageDataUrl || nState.isParsing) ? 'disabled' : ''} class="px-4 py-2.5 rounded-xl bg-[#00f5b8] text-[#081214] text-xs font-extrabold shadow-[0_3px_0_#00a37b] disabled:opacity-45 transition">
                  Scan &amp; Log Now
                </button>
              </div>
            </div>
          </div>
        `}

        ${Array.isArray(nState.parsedPreview) && nState.parsedPreview.length > 0 ? `
          <div class="rounded-2xl p-4 bg-[#080c12] border border-[#00f5b8]/30 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs font-extrabold uppercase tracking-wider text-[#00f5b8]">Review Extracted Items (${nState.parsedPreview.length}) · ${esc(nState.parsedProvider)}</span>
                ${nState.parsedConfidence ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${nState.parsedConfidence === 'high' ? 'bg-[#00f5b8]/20 text-[#00f5b8]' : 'bg-[#ffb830]/20 text-[#ffb830]'}">${esc(nState.parsedConfidence)} confidence</span>` : ''}
              </div>
              <div class="flex gap-2">
                <button type="button" data-nut-action="clear-preview" class="apex-sec-btn py-1.5 px-3 text-[11px]">Cancel</button>
                <button type="button" data-nut-action="commit-preview" class="px-3.5 py-1.5 rounded-xl bg-[#00f5b8] text-[#081214] text-xs font-extrabold shadow-[0_3px_0_#00a37b]">Log All Items →</button>
              </div>
            </div>
            ${nState.parsedSummary ? `<p class="text-xs text-slate-300 bg-white/5 rounded-xl px-3 py-2 border-l-2 border-[#00f5b8]">${esc(nState.parsedSummary)}</p>` : ''}
            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs border-collapse">
                <thead>
                  <tr class="text-[10px] uppercase text-slate-400 border-b border-white/10">
                    <th class="py-1.5 pr-3">Item</th>
                    <th class="py-1.5 px-2">Qty / Unit</th>
                    <th class="py-1.5 px-2 text-[#ffb830]">kcal</th>
                    <th class="py-1.5 px-2 text-[#00f5b8]">P (g)</th>
                    <th class="py-1.5 px-2 text-[#38d9ff]">C (g)</th>
                    <th class="py-1.5 px-2 text-[#a58bff]">F (g)</th>
                    <th class="py-1.5 pl-2 text-right"></th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-white/5">
                  ${nState.parsedPreview.map((it, idx) => `
                    <tr>
                      <td class="py-2 pr-3 font-bold text-white">${esc(it.name)}</td>
                      <td class="py-2 px-2 text-slate-300">${it.quantity} ${esc(it.unit)}</td>
                      <td class="py-2 px-2 font-mono text-[#ffb830]">${it.calories}</td>
                      <td class="py-2 px-2 font-mono text-[#00f5b8]">${it.protein}</td>
                      <td class="py-2 px-2 font-mono text-[#38d9ff]">${it.carbs}</td>
                      <td class="py-2 px-2 font-mono text-[#a58bff]">${it.fat}</td>
                      <td class="py-2 pl-2 text-right"><button type="button" data-nut-rm-preview="${idx}" class="text-slate-400 hover:text-[#ff5d6c] text-xs font-bold">✕</button></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        ` : ''}
      </div>

      <!-- Daily Logged Meals + 7-Day Trend Chart -->
      <div class="grid grid-cols-1 lg:grid-cols-5 gap-4">
        <div class="apex-chart-card accent-mint lg:col-span-3 space-y-3">
          <div class="flex items-center justify-between">
            <div>
              <h3 class="text-sm font-bold text-white">Today's Logged Meals (${esc(d.date)})</h3>
              <p class="text-xs text-slate-400">${d.logs.length} logged item${d.logs.length === 1 ? '' : 's'}</p>
            </div>
          </div>
          ${d.logs.length === 0 ? `
            <div class="py-10 text-center text-xs text-slate-400 bg-[#080c12]/60 rounded-2xl border border-dashed border-white/10">
              No meals logged yet for ${esc(d.date)}. Type your meal above or quick-add an Indian dish below.
            </div>
          ` : `
            <div class="space-y-3">
              ${meals.map((meal) => {
                const items = d.logs.filter((l) => l.mealType === meal);
                if (!items.length) return '';
                const mCal = items.reduce((a, b) => a + b.calories, 0);
                return `
                  <div class="rounded-2xl p-3 bg-[#0a0e15] border border-white/8 space-y-1.5">
                    <div class="flex items-center justify-between text-[11px] font-extrabold uppercase tracking-wider text-[#ffb830] pb-1 border-b border-white/5">
                      <span>${esc(meal)}</span>
                      <span>${mCal} kcal</span>
                    </div>
                    ${items.map((l) => `
                      <div class="flex items-center justify-between gap-2 text-xs py-1">
                        <div class="min-w-0">
                          <span class="font-bold text-white">${esc(l.name)}</span>
                          <span class="text-slate-400 ml-1">${l.quantity} ${esc(l.unit)}</span>
                        </div>
                        <div class="flex items-center gap-2.5 shrink-0 font-mono text-[11px]">
                          <span class="text-[#ffb830]">${l.calories}</span>
                          <span class="text-[#00f5b8]">P${l.protein}</span>
                          <span class="text-[#38d9ff] hidden sm:inline">C${l.carbs}</span>
                          <span class="text-[#a58bff] hidden sm:inline">F${l.fat}</span>
                          <button type="button" data-nut-del="${esc(l.id)}" class="text-slate-500 hover:text-[#ff5d6c] pl-1" title="Delete entry">✕</button>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        <div class="apex-chart-card accent-amber lg:col-span-2">
          <h3 class="text-sm font-bold text-white">7-Day Fuel Trend</h3>
          <p class="text-xs text-slate-400 mb-3">Logged calories vs. protein (g)</p>
          <div class="relative h-64"><canvas id="nut-trend-chart"></canvas></div>
        </div>
      </div>

      <!-- Indian Food Quick-Add Catalog + Custom Dish Creator -->
      <div class="apex-chart-card accent-cyan space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="text-sm font-bold text-white">Indian Food Catalog &amp; Quick Add</h3>
            <p class="text-xs text-slate-400">Search regional staples by dish or unit — or add your own homemade family recipes.</p>
          </div>
          <button type="button" data-nut-action="toggle-custom" class="apex-sec-btn flex items-center gap-1.5" style="background:#a58bff;color:#081214;border:0;box-shadow:0 3px 0 #6c4fd6">
            <i data-lucide="plus" class="w-3.5 h-3.5"></i>
            <span>Add Custom Indian Food</span>
          </button>
        </div>

        ${nState.showCustomForm ? `
          <form id="nut-custom-form" class="rounded-2xl p-4 bg-[#080c12] border border-[#a58bff]/35 space-y-3 text-xs">
            <div class="flex items-center justify-between">
              <span class="font-extrabold uppercase tracking-wider text-[#a58bff]">Create Custom Food / Recipe</span>
              <button type="button" data-nut-action="toggle-custom" class="text-slate-400 hover:text-white">Close</button>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input name="name" required placeholder="Dish name (e.g. Mom's Fish Jhol)" class="sm:col-span-2 px-3 py-2" />
              <select name="category" class="px-3 py-2">
                <option>Dal &amp; Curry</option><option>Roti &amp; Rice</option><option>South Indian</option><option>Protein</option><option>Snacks &amp; Drinks</option><option>My Custom Foods</option>
              </select>
              <input name="servingLabel" required placeholder="Serving (e.g. 1 katori 150g)" class="px-3 py-2" />
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <input name="calories" type="number" required min="0" placeholder="Calories (kcal)" class="px-3 py-2" />
              <input name="protein" type="number" step="0.1" min="0" placeholder="Protein (g)" class="px-3 py-2" />
              <input name="carbs" type="number" step="0.1" min="0" placeholder="Carbs (g)" class="px-3 py-2" />
              <input name="fat" type="number" step="0.1" min="0" placeholder="Fat (g)" class="px-3 py-2" />
              <input name="fiber" type="number" step="0.1" min="0" placeholder="Fiber (g)" class="px-3 py-2" />
            </div>
            <div class="flex justify-end">
              <button type="submit" class="px-4 py-2 rounded-xl bg-[#a58bff] text-[#081214] font-extrabold shadow-[0_3px_0_#6c4fd6]">Save to My Foods</button>
            </div>
          </form>
        ` : ''}

        <div class="flex flex-wrap items-center gap-2">
          <input id="nut-search-input" type="text" value="${esc(nState.query)}" placeholder="Search 250+ foods: roti, dal, samosa, pakora, fries, pizza, maggi, biryani..." class="flex-1 min-w-[200px] px-3.5 py-2 text-xs" />
          <select id="nut-region-select" class="px-3 py-2 text-xs font-semibold">
            ${regions.map((reg) => `<option value="${esc(reg)}" ${nState.region === reg ? 'selected' : ''}>${esc(reg)}</option>`).join('')}
          </select>
          <div class="inline-flex rounded-xl p-1 bg-[#080c12] border border-white/10 text-[11px] font-bold">
            ${[
              ['all', 'All'],
              ['veg', 'Veg'],
              ['egg', 'Egg'],
              ['non-veg', 'Non-Veg'],
            ].map(([val, lbl]) => `
              <button type="button" data-nut-diet="${val}" class="px-2.5 py-1 rounded-lg transition ${nState.diet === val ? 'bg-[#00f5b8] text-[#081214]' : 'text-slate-300 hover:text-white'}">${lbl}</button>
            `).join('')}
          </div>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${categories.map((cat) => `
            <button type="button" data-nut-cat="${esc(cat)}" class="px-3 py-1.5 rounded-xl text-[11px] font-bold transition ${nState.category === cat ? 'bg-[#38d9ff] text-[#081214] shadow-[0_2px_0_#1e96b8]' : 'bg-white/5 text-slate-300 hover:bg-white/10'}">${esc(cat)}</button>
          `).join('')}
        </div>

        <div id="nut-catalog-grid" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3"></div>
      </div>
    `;

    renderCatalogGrid();
    renderTrendChart();
    if (window.lucide) lucide.createIcons();
    bindDynamicEvents();
  }

  function bindDynamicEvents() {
    const imgInput = document.getElementById('nut-image-file');
    if (imgInput) {
      imgInput.addEventListener('change', async () => {
        const file = imgInput.files && imgInput.files[0];
        imgInput.value = '';
        if (!file) return;
        try {
          const { dataUrl, mimeType } = await compressImageFile(file);
          stopCamera();
          nState.imageDataUrl = dataUrl;
          nState.imageMime = mimeType;
          nState.notice = null;
          renderHtml();
        } catch (err) {
          nState.notice = { ok: false, msg: err.message };
          renderHtml();
        }
      });
    }
    const imgNote = document.getElementById('nut-image-note');
    if (imgNote) {
      imgNote.addEventListener('input', () => { nState.imageNote = imgNote.value; });
    }
    const dropzone = document.getElementById('nut-dropzone');
    if (dropzone) {
      dropzone.addEventListener('dragover', (ev) => { ev.preventDefault(); dropzone.classList.add('border-[#00f5b8]'); });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('border-[#00f5b8]'));
      dropzone.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        dropzone.classList.remove('border-[#00f5b8]');
        const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (!file) return;
        try {
          const { dataUrl, mimeType } = await compressImageFile(file);
          stopCamera();
          nState.imageDataUrl = dataUrl;
          nState.imageMime = mimeType;
          renderHtml();
        } catch (err) {
          nState.notice = { ok: false, msg: err.message };
          renderHtml();
        }
      });
    }
    if (nState.cameraActive && nState.cameraStream) {
      const video = document.getElementById('nut-camera-video');
      if (video) {
        if (video.srcObject !== nState.cameraStream) {
          video.srcObject = nState.cameraStream;
        }
        const playPromise = video.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {});
        }
      }
    }
    const dateInput = document.getElementById('nut-date-input');
    if (dateInput) {
      dateInput.addEventListener('change', async () => {
        nState.date = dateInput.value || nState.date;
        await loadAll();
        renderHtml();
      });
    }
    const regionSel = document.getElementById('nut-region-select');
    if (regionSel) {
      regionSel.addEventListener('change', async () => {
        nState.region = regionSel.value || 'All Regions';
        nState.showLimit = 24;
        await refreshCatalogOnly();
      });
    }
    const searchInput = document.getElementById('nut-search-input');
    if (searchInput) {
      let timer = null;
      searchInput.addEventListener('input', () => {
        nState.query = searchInput.value;
        clearTimeout(timer);
        timer = setTimeout(refreshCatalogOnly, 120);
      });
    }
    const customForm = document.getElementById('nut-custom-form');
    if (customForm) {
      customForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(customForm);
        try {
          await api('/api/nutrition/custom-food', {
            method: 'POST',
            body: JSON.stringify(Object.fromEntries(fd.entries())),
          });
          nState.showCustomForm = false;
          nState.category = 'My Custom Foods';
          nState.notice = { ok: true, msg: `Added "${fd.get('name')}" to your custom Indian foods catalog.` };
          await loadAll();
          renderHtml();
        } catch (err) {
          nState.notice = { ok: false, msg: err.message };
          renderHtml();
        }
      });
    }
    const goalsForm = document.getElementById('nut-goals-form');
    if (goalsForm) {
      goalsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(goalsForm);
        try {
          await api('/api/nutrition/goals', {
            method: 'POST',
            body: JSON.stringify(Object.fromEntries(fd.entries())),
          });
          nState.showGoalForm = false;
          nState.notice = { ok: true, msg: 'Updated daily nutrition targets.' };
          await loadAll();
          renderHtml();
        } catch (err) {
          nState.notice = { ok: false, msg: err.message };
          renderHtml();
        }
      });
    }
  }

  async function runParse(autoSave) {
    const txtEl = document.getElementById('nut-free-text');
    const text = txtEl ? txtEl.value.trim() : '';
    if (!text) {
      nState.notice = { ok: false, msg: 'Type or paste what you ate first (e.g. "2 roti, 1 katori dal, 100g paneer").' };
      renderHtml();
      return;
    }
    nState.isParsing = true;
    renderHtml();
    try {
      const res = await api('/api/nutrition/parse', {
        method: 'POST',
        body: JSON.stringify({ text, mealType: nState.mealType, date: nState.date, autoSave }),
      });
      nState.parsedProvider = res.provider || '';
      if (autoSave) {
        nState.parsedPreview = null;
        nState.day = res.day || nState.day;
        nState.notice = { ok: true, msg: `Logged ${res.items.length} item${res.items.length === 1 ? '' : 's'} (${res.totals.calories} kcal, ${res.totals.protein}g protein) via ${res.provider}.` };
        await loadAll();
      } else {
        nState.parsedPreview = res.items;
        nState.notice = { ok: true, msg: `Parsed ${res.items.length} items (${res.totals.calories} kcal) via ${res.provider}. Review & click "Log All Items".` };
      }
    } catch (err) {
      nState.notice = { ok: false, msg: err.message };
    } finally {
      nState.isParsing = false;
      renderHtml();
    }
  }

  async function runImageScan(autoSave) {
    if (!nState.imageDataUrl) {
      nState.notice = { ok: false, msg: 'Capture or upload a food image first.' };
      renderHtml();
      return;
    }
    const noteEl = document.getElementById('nut-image-note');
    if (noteEl) nState.imageNote = noteEl.value.trim();
    nState.isParsing = true;
    renderHtml();
    try {
      const res = await api('/api/nutrition/scan-image', {
        method: 'POST',
        body: JSON.stringify({
          imageBase64: nState.imageDataUrl,
          mimeType: nState.imageMime,
          note: nState.imageNote,
          mealType: nState.mealType,
          date: nState.date,
          autoSave,
        }),
      });
      nState.parsedProvider = res.provider || '';
      nState.parsedSummary = res.summary || '';
      nState.parsedConfidence = res.confidence || '';
      if (autoSave) {
        nState.parsedPreview = null;
        nState.imageDataUrl = null;
        nState.imageNote = '';
        nState.day = res.day || nState.day;
        nState.notice = { ok: true, msg: `Scanned & logged ${res.items.length} item${res.items.length === 1 ? '' : 's'} (${res.totals.calories} kcal, ${res.totals.protein}g protein) via ${res.provider}.` };
        await loadAll();
      } else {
        nState.parsedPreview = res.items;
        nState.notice = { ok: true, msg: `Scanned ${res.items.length} items (${res.totals.calories} kcal) via ${res.provider}. Review & click "Log All Items".` };
      }
    } catch (err) {
      nState.notice = { ok: false, msg: err.message };
    } finally {
      nState.isParsing = false;
      renderHtml();
    }
  }

  async function startCamera() {
    if (!window.isSecureContext) {
      nState.notice = { ok: false, msg: 'Live camera requires HTTPS (or localhost). Use "Upload Photo" instead.' };
      renderHtml();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      nState.notice = { ok: false, msg: 'Live camera API unavailable in this browser. Use "Upload Photo" instead.' };
      renderHtml();
      return;
    }
    try {
      stopCamera();
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (constraintErr) {
        if (constraintErr && (constraintErr.name === 'OverconstrainedError' || constraintErr.name === 'TypeError')) {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } else {
          throw constraintErr;
        }
      }
      nState.cameraStream = stream;
      nState.cameraActive = true;
      nState.notice = null;
      renderHtml();
    } catch (err) {
      const name = (err && err.name) || '';
      let msg = 'Could not open camera. Use "Upload Photo" instead.';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        msg = 'Camera permission denied. Allow camera access in your browser address bar, or use "Upload Photo".';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        msg = 'No camera detected on this device. Use "Upload Photo" instead.';
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        msg = 'Camera is currently in use by another app or tab. Close it and retry, or use "Upload Photo".';
      }
      nState.notice = { ok: false, msg };
      renderHtml();
    }
  }

  function captureCameraFrame() {
    const video = document.getElementById('nut-camera-video');
    if (!video || video.readyState < 2 || !video.videoWidth) {
      nState.notice = { ok: false, msg: 'Camera feed is still warming up. Wait a moment and click Capture Photo again.' };
      renderHtml();
      return;
    }
    const maxDim = 1280;
    let w = video.videoWidth;
    let h = video.videoHeight;
    if (w > maxDim || h > maxDim) {
      const sc = maxDim / Math.max(w, h);
      w = Math.round(w * sc);
      h = Math.round(h * sc);
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    nState.imageDataUrl = canvas.toDataURL('image/jpeg', 0.82);
    nState.imageMime = 'image/jpeg';
    stopCamera();
    renderHtml();
  }

  window.addEventListener('pagehide', stopCamera);

  document.addEventListener('click', async (e) => {
    const root = document.getElementById('nutrition-native-root');
    if (!root || !root.contains(e.target)) return;

    const modeBtn = e.target.closest('[data-nut-mode]');
    if (modeBtn) {
      const nextMode = modeBtn.dataset.nutMode;
      if (nextMode !== 'scan') stopCamera();
      nState.inputMode = nextMode;
      renderHtml();
      return;
    }

    const exBtn = e.target.closest('[data-nut-example]');
    if (exBtn) {
      const box = document.getElementById('nut-free-text');
      if (box) { box.value = exBtn.dataset.nutExample; box.focus(); }
      return;
    }
    const mealBtn = e.target.closest('[data-nut-meal]');
    if (mealBtn) {
      nState.mealType = mealBtn.dataset.nutMeal;
      const keepText = document.getElementById('nut-free-text')?.value || '';
      renderHtml();
      const box = document.getElementById('nut-free-text');
      if (box && keepText) box.value = keepText;
      return;
    }
    const dietBtn = e.target.closest('[data-nut-diet]');
    if (dietBtn) {
      nState.diet = dietBtn.dataset.nutDiet;
      nState.showLimit = 24;
      await refreshCatalogOnly();
      root.querySelectorAll('[data-nut-diet]').forEach((b) => {
        const active = b.dataset.nutDiet === nState.diet;
        b.className = `px-2.5 py-1 rounded-lg transition ${active ? 'bg-[#00f5b8] text-[#081214]' : 'text-slate-300 hover:text-white'}`;
      });
      return;
    }
    const catBtn = e.target.closest('[data-nut-cat]');
    if (catBtn) {
      nState.category = catBtn.dataset.nutCat;
      nState.showLimit = 24;
      await refreshCatalogOnly();
      root.querySelectorAll('[data-nut-cat]').forEach((b) => {
        const active = b.dataset.nutCat === nState.category;
        b.className = `px-3 py-1.5 rounded-xl text-[11px] font-bold transition ${active ? 'bg-[#38d9ff] text-[#081214] shadow-[0_2px_0_#1e96b8]' : 'bg-white/5 text-slate-300 hover:bg-white/10'}`;
      });
      return;
    }
    const rmPrev = e.target.closest('[data-nut-rm-preview]');
    if (rmPrev && Array.isArray(nState.parsedPreview)) {
      nState.parsedPreview.splice(Number(rmPrev.dataset.nutRmPreview), 1);
      renderHtml();
      return;
    }
    const addBtn = e.target.closest('[data-nut-add]');
    if (addBtn) {
      const id = addBtn.dataset.nutAdd;
      const food = nState.catalog.find((f) => f.id === id);
      if (!food) return;
      const multEl = root.querySelector(`[data-food-mult="${CSS.escape(id)}"]`);
      const mult = Number(multEl ? multEl.value : 1) || 1;
      try {
        const res = await api('/api/nutrition/log', {
          method: 'POST',
          body: JSON.stringify({
            date: nState.date,
            mealType: nState.mealType,
            source: food.isCustom ? 'custom' : 'indian-catalog',
            items: [{
              name: food.name,
              quantity: mult,
              unit: food.unit || 'serving',
              calories: Math.round(food.calories * mult),
              protein: Math.round(food.protein * mult * 10) / 10,
              carbs: Math.round(food.carbs * mult * 10) / 10,
              fat: Math.round(food.fat * mult * 10) / 10,
              fiber: Math.round(food.fiber * mult * 10) / 10,
            }],
          }),
        });
        nState.day = res.day;
        nState.notice = { ok: true, msg: `Logged ${mult}× ${food.name} to ${nState.mealType}.` };
        renderHtml();
      } catch (err) {
        nState.notice = { ok: false, msg: err.message };
        renderHtml();
      }
      return;
    }
    const delBtn = e.target.closest('[data-nut-del]');
    if (delBtn) {
      try {
        await api(`/api/nutrition/log/${encodeURIComponent(delBtn.dataset.nutDel)}`, { method: 'DELETE' });
        await loadAll();
        renderHtml();
      } catch (_) {}
      return;
    }
    const act = e.target.closest('[data-nut-action]');
    if (!act) return;
    const action = act.dataset.nutAction;
    if (action === 'dismiss-notice') { nState.notice = null; renderHtml(); }
    if (action === 'show-more') { nState.showLimit += 36; renderCatalogGrid(); }
    if (action === 'toggle-custom') { nState.showCustomForm = !nState.showCustomForm; renderHtml(); }
    if (action === 'toggle-goals') { nState.showGoalForm = !nState.showGoalForm; renderHtml(); }
    if (action === 'parse-preview') runParse(false);
    if (action === 'parse-autosave') runParse(true);
    if (action === 'scan-preview') runImageScan(false);
    if (action === 'scan-autosave') runImageScan(true);
    if (action === 'start-camera') startCamera();
    if (action === 'stop-camera') { stopCamera(); renderHtml(); }
    if (action === 'capture-frame') captureCameraFrame();
    if (action === 'clear-image') { nState.imageDataUrl = null; nState.imageNote = ''; renderHtml(); }
    if (action === 'clear-preview') { nState.parsedPreview = null; nState.parsedSummary = ''; nState.parsedConfidence = ''; renderHtml(); }
    if (action === 'commit-preview' && Array.isArray(nState.parsedPreview) && nState.parsedPreview.length) {
      try {
        const res = await api('/api/nutrition/log', {
          method: 'POST',
          body: JSON.stringify({
            date: nState.date,
            mealType: nState.mealType,
            source: 'ai-parsed',
            items: nState.parsedPreview,
          }),
        });
        const count = nState.parsedPreview.length;
        nState.parsedPreview = null;
        nState.day = res.day;
        nState.notice = { ok: true, msg: `Saved ${count} meal item${count === 1 ? '' : 's'} to ${nState.mealType}.` };
        await loadAll();
        renderHtml();
      } catch (err) {
        nState.notice = { ok: false, msg: err.message };
        renderHtml();
      }
    }
    if (action === 'water-250') {
      try {
        const res = await api('/api/nutrition/water', {
          method: 'POST',
          body: JSON.stringify({ date: nState.date, addMl: 250 }),
        });
        if (nState.day) nState.day.waterMl = res.waterMl;
        renderHtml();
      } catch (_) {}
    }
  });

  async function renderView() {
    const root = document.getElementById('nutrition-native-root');
    if (!root) return;
    if (!nState.day) {
      root.innerHTML = `<div class="apex-chart-card accent-amber text-center text-xs text-slate-400 py-10">Loading Nutrition &amp; Indian Food Lab...</div>`;
    }
    try {
      await loadAll();
      renderHtml();
    } catch (err) {
      root.innerHTML = `<div class="apex-chart-card accent-coral text-center text-xs text-[#ffb3ba] py-8">${esc(err.message)}</div>`;
    }
  }

  window.NutritionModule = { renderView };
})();
